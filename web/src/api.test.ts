import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, getDictamen, getProvider, openStream, submitClaim } from "./api";
import { waitText } from "./format";

afterEach(() => vi.unstubAllGlobals());

describe("submitting a claim", () => {
  it("passes on the server's own message and Retry-After when it is rate limited", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "Has llegado al límite diario de comprobaciones." }), {
            status: 429,
            headers: { "content-type": "application/json", "retry-after": "5400" },
          }),
      ),
    );
    const err = await submitClaim("El paro ha bajado").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 429,
      retryAfter: 5400,
      message: "Has llegado al límite diario de comprobaciones.",
    });
  });

  it("falls back to a generic message when the body is not the server's JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>", { status: 502 })),
    );
    const err = await submitClaim("El paro ha bajado").catch((e: unknown) => e);
    expect(err).toMatchObject({
      status: 502,
      retryAfter: null,
      message: "El servidor no ha aceptado la afirmación.",
    });
  });
});

describe("Retry-After", () => {
  const refuse = (retryAfter: string) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 429, headers: { "retry-after": retryAfter } })),
    );
  it("rounds a fraction of a second up, so the reader never retries too early", async () => {
    refuse("0.4");
    expect(await submitClaim("El paro ha bajado").catch((e: unknown) => e)).toMatchObject({ retryAfter: 1 });
  });
  it("ignores a value that is not a positive number", async () => {
    for (const raw of ["abc", "0", "-3"]) {
      refuse(raw);
      expect(await submitClaim("El paro ha bajado").catch((e: unknown) => e)).toMatchObject({
        retryAfter: null,
      });
    }
  });
});

describe("reading a dictamen", () => {
  const answer = (status: number, body = "{}") =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body, { status })),
    );
  it("tells a finished, a running and a missing dictamen apart", async () => {
    answer(200, JSON.stringify({ id: "abc", claim: "x" }));
    expect(await getDictamen("abc")).toMatchObject({ state: "done", dictamen: { id: "abc" } });
    answer(202);
    expect(await getDictamen("abc")).toEqual({ state: "running" });
    answer(404);
    expect(await getDictamen("abc")).toEqual({ state: "missing" });
  });
  it("tells a run that ended without a dictamen from a missing one, with the server's reason", async () => {
    answer(410, JSON.stringify({ status: "failed", claim: "El paro baja", error: "Se ha detenido." }));
    expect(await getDictamen("abc")).toEqual({
      state: "failed",
      claim: "El paro baja",
      message: "Se ha detenido.",
    });
    answer(410, "not json");
    expect(await getDictamen("abc")).toEqual({
      state: "failed",
      claim: "",
      message: "La verificación no llegó a terminar.",
    });
  });
  it("fails with a reason on another error, and with status 0 when the server is unreachable", async () => {
    answer(500);
    expect(await getDictamen("abc").catch((e: unknown) => e)).toMatchObject({
      status: 500,
      message: "No se pudo leer el dictamen.",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("network");
      }),
    );
    const err = await getDictamen("abc").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 0, message: "No hay conexión con el servidor." });
  });
  it("asks for the id it was given, encoded", async () => {
    const fetch = vi.fn(async () => new Response("{}", { status: 404 }));
    vi.stubGlobal("fetch", fetch);
    await getDictamen("a/b c");
    expect(fetch).toHaveBeenCalledWith("/api/dictamenes/a%2Fb%20c", undefined);
  });
});

/** EventSource as the browser exposes it, driven by hand. */
class FakeSource {
  static readonly CLOSED = 2;
  static last: FakeSource | null = null;
  readyState = 1;
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeSource.last = this;
  }
  close() {
    this.closed = true;
    this.readyState = FakeSource.CLOSED;
  }
}

describe("the live stream", () => {
  const open = () => {
    vi.stubGlobal("EventSource", FakeSource);
    const seen = { events: [] as string[], opens: [] as boolean[], lost: 0 };
    const close = openStream("a b", {
      event: (e) => seen.events.push(e.type),
      open: (first) => seen.opens.push(first),
      lost: () => {
        seen.lost += 1;
      },
    });
    return { source: FakeSource.last as FakeSource, seen, close };
  };

  it("subscribes to the dictamen's events and says which opening is a reconnect", () => {
    const { source, seen } = open();
    expect(source.url).toBe("/api/dictamenes/a%20b/events");
    source.onopen?.();
    source.onopen?.();
    // The server replays everything on a reconnect, so the caller must know to start over.
    expect(seen.opens).toEqual([true, false]);
  });

  it("passes events on, skips malformed ones, and closes after the final one", () => {
    const { source, seen } = open();
    source.onmessage?.({ data: JSON.stringify({ type: "started" }) });
    source.onmessage?.({ data: "not json" });
    source.onmessage?.({ data: JSON.stringify({ type: "final" }) });
    expect(seen.events).toEqual(["started", "final"]);
    expect(source.closed).toBe(true);
    // An error after the final event is the closed connection, not a lost run.
    source.onerror?.();
    expect(seen.lost).toBe(0);
  });

  it("reports a lost stream only when the browser has given up, not while it reconnects", () => {
    const { source, seen } = open();
    source.readyState = 0; // CONNECTING: the browser retries by itself
    source.onerror?.();
    expect(seen.lost).toBe(0);
    source.readyState = FakeSource.CLOSED;
    source.onerror?.();
    expect(seen.lost).toBe(1);
  });

  it("closes the connection when the caller is done", () => {
    const { source, close } = open();
    close();
    expect(source.closed).toBe(true);
  });
});

describe("the model provider", () => {
  const answer = (status: number, body: unknown) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(body), { status })),
    );
  it("reads the kinds the server sends, and another provider's host", async () => {
    for (const kind of ["deepseek", "local", "offline"]) {
      answer(200, { kind });
      expect(await getProvider()).toEqual({ kind });
    }
    answer(200, { kind: "other", host: "api.example.com" });
    expect(await getProvider()).toEqual({ kind: "other", host: "api.example.com" });
  });
  it("says it does not know for anything else", async () => {
    answer(200, { kind: "other" });
    expect(await getProvider()).toEqual({ kind: "unknown" });
    answer(200, { kind: "mystery" });
    expect(await getProvider()).toEqual({ kind: "unknown" });
    answer(500, {});
    expect(await getProvider()).toEqual({ kind: "unknown" });
  });
});

describe("waiting time", () => {
  it("reads a Retry-After in words", () => {
    expect(waitText(20)).toBe("unos segundos");
    expect(waitText(60)).toBe("1 minuto");
    expect(waitText(540)).toBe("9 minutos");
    expect(waitText(3600)).toBe("1 hora");
    expect(waitText(5400)).toBe("2 horas");
  });
});
