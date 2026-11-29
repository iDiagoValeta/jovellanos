import type { Dictamen, ProgressEvent, ThreadView, TurnEvent } from "./types";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Seconds from the server's Retry-After, when it sent one. */
    readonly retryAfter: number | null = null,
  ) {
    super(message);
  }
}

/** The server's own Spanish message (`{ "error" }`) and Retry-After, or a fallback. */
async function failure(res: Response, fallback: string): Promise<ApiError> {
  let message = fallback;
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body.error === "string" && body.error.trim()) message = body.error.trim();
  } catch {
    /* not JSON: keep the fallback */
  }
  const raw = Number(res.headers.get("retry-after"));
  return new ApiError(message, res.status, Number.isFinite(raw) && raw > 0 ? Math.ceil(raw) : null);
}

async function request(path: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(path, init);
  } catch {
    throw new ApiError("No hay conexión con el servidor.", 0);
  }
}

export async function submitClaim(claim: string): Promise<string> {
  const res = await request("/api/dictamenes", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ claim }),
  });
  if (!res.ok) throw await failure(res, "El servidor no ha aceptado la afirmación.");
  const body = (await res.json()) as { id: string };
  return body.id;
}

/** Who reads the reader's text, as the server says: shown on the notice page. */
export type Provider =
  | { kind: "deepseek" | "local" | "offline" | "unknown" }
  | { kind: "other"; host: string };

export async function getProvider(): Promise<Provider> {
  const res = await request("/api/provider");
  if (!res.ok) return { kind: "unknown" };
  const body = (await res.json()) as { kind?: unknown; host?: unknown };
  if (body.kind === "other" && typeof body.host === "string") return { kind: "other", host: body.host };
  return body.kind === "deepseek" || body.kind === "local" || body.kind === "offline"
    ? { kind: body.kind }
    : { kind: "unknown" };
}

export type DictamenState =
  | { state: "done"; dictamen: Dictamen }
  | { state: "running" }
  | { state: "failed"; claim: string; message: string }
  | { state: "missing" };

export async function getDictamen(id: string): Promise<DictamenState> {
  const res = await request(`/api/dictamenes/${encodeURIComponent(id)}`);
  if (res.status === 404) return { state: "missing" };
  if (res.status === 202) return { state: "running" };
  if (res.status === 410) {
    // The run ended without a dictamen (the server keeps that while it runs, not across restarts).
    const body = (await res.json().catch(() => ({}))) as { claim?: unknown; error?: unknown };
    return {
      state: "failed",
      claim: typeof body.claim === "string" ? body.claim : "",
      message: typeof body.error === "string" ? body.error : "La verificación no llegó a terminar.",
    };
  }
  if (!res.ok) throw new ApiError("No se pudo leer el dictamen.", res.status);
  return { state: "done", dictamen: (await res.json()) as Dictamen };
}

export type ThreadState = { state: "done"; thread: ThreadView } | { state: "missing" };

/** A conversation: the dictamen it continues and its follow-ups. */
export async function getThread(id: string): Promise<ThreadState> {
  const res = await request(`/api/threads/${encodeURIComponent(id)}`);
  if (res.status === 404) return { state: "missing" };
  if (!res.ok) throw new ApiError("No se pudo leer la conversación.", res.status);
  return { state: "done", thread: (await res.json()) as ThreadView };
}

/** Starts a conversation of this reader's own that continues a dictamen; returns its id. */
export async function openThread(dictamenId: string): Promise<string> {
  const res = await request("/api/threads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ dictamenId }),
  });
  if (!res.ok) throw await failure(res, "No se ha podido empezar la conversación.");
  return ((await res.json()) as { id: string }).id;
}

/** Sends a follow-up of the conversation; returns the id of the turn that answers it. */
export async function postMessage(threadId: string, text: string): Promise<string> {
  const res = await request(`/api/threads/${encodeURIComponent(threadId)}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) throw await failure(res, "El servidor no ha aceptado el mensaje.");
  return ((await res.json()) as { turnId: string }).turnId;
}

export interface StreamHandlers<E = ProgressEvent> {
  event(event: E): void;
  /** The connection (re)opened: the server replays past events, so the caller must reset on a reopen. */
  open(first: boolean): void;
  /** The stream is gone for good (not just reconnecting). */
  lost(): void;
}

/** Subscribes to a dictamen's SSE stream. Returns a function that closes it. */
export function openStream(id: string, handlers: StreamHandlers): () => void {
  return openEvents(`/api/dictamenes/${encodeURIComponent(id)}/events`, handlers);
}

/** Subscribes to the SSE stream of one turn of a conversation. */
export function openTurnStream(
  threadId: string,
  turnId: string,
  handlers: StreamHandlers<TurnEvent>,
): () => void {
  return openEvents(
    `/api/threads/${encodeURIComponent(threadId)}/turns/${encodeURIComponent(turnId)}/events`,
    handlers,
  );
}

function openEvents<E extends { type: string }>(url: string, handlers: StreamHandlers<E>): () => void {
  const source = new EventSource(url);
  let opened = false;
  let done = false;
  source.onopen = () => {
    handlers.open(!opened);
    opened = true;
  };
  source.onmessage = (message) => {
    let event: E;
    try {
      event = JSON.parse(message.data as string) as E;
    } catch {
      return;
    }
    if (event.type === "final" || event.type === "error") {
      done = true;
      source.close();
    }
    handlers.event(event);
  };
  source.onerror = () => {
    if (!done && source.readyState === EventSource.CLOSED) handlers.lost();
  };
  return () => source.close();
}
