/**
 * Driving adapter: the REST + Server-Sent Events API of docs/architecture.md on Hono, plus the
 * built web app. Validation lives here (zod at the edge); the core never sees raw requests.
 */

import type { Context } from "hono";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import {
  DictamenNotFoundError,
  InvalidMessageError,
  MAX_MESSAGE_LENGTH,
  MIN_MESSAGE_LENGTH,
  ThreadBusyError,
  ThreadFullError,
  ThreadNotFoundError,
} from "../../../application/converse.js";
import { BudgetExhaustedError } from "../../../application/daily-budget.js";
import type { ConversationPort, VerifyClaimPort } from "../../../application/ports/index.js";
import {
  InvalidClaimError,
  MAX_CLAIM_LENGTH,
  MIN_CLAIM_LENGTH,
  TooManyRunsError,
} from "../../../application/verify-claim.js";
import { prefixKey } from "./client-ip.js";
import { RateLimiter } from "./rate-limiter.js";
import { resolveStatic } from "./static-files.js";

export interface HttpAppOptions {
  readonly verify: VerifyClaimPort;
  /** Follow-ups of a thread. Omit to serve no `/api/threads` routes. */
  readonly converse?: ConversationPort;
  /** Messages (and new threads) per window per client. Default 20 per 10 minutes. */
  readonly messageLimit?: { readonly max: number; readonly windowMs: number };
  /** Messages (and new threads) per rolling 24 hours per client. Default 300. */
  readonly messagesPerDay?: number;
  /**
   * Who the reader's text goes to, for the notice page: a kind and, for another provider, its host
   * name (never a key or a full URL). Omit and `/api/provider` answers `{ "kind": "unknown" }`.
   */
  readonly provider?: { readonly kind: string; readonly host?: string };
  /** Directory with the built web app (`web/dist`). Omit to serve only the API. */
  readonly webRoot?: string;
  /** Address used to rate-limit a request. Default: the socket address, or "unknown". */
  readonly clientIp?: (c: Context) => string;
  /** Verifications per window per client. Default 10 per 10 minutes. */
  readonly rateLimit?: { readonly max: number; readonly windowMs: number };
  /**
   * Verifications per rolling 24 hours per client (an IPv4 address or IPv6 /64) and per network
   * prefix (IPv4 /24 or IPv6 /48), so no one network can spend the global daily budget, which the
   * use case enforces. In memory (one process; a restart resets it). Required: there is no
   * unlimited default.
   */
  readonly dailyLimit: { readonly perClient: number; readonly perPrefix: number };
  /** Verifications running at once per client and per prefix. Default 1 and 2. */
  readonly concurrency?: { readonly perClient: number; readonly perPrefix: number };
  /** `GET /api/dictamenes/:id` answers for unknown ids per window per client. Default 30 per 10 minutes. */
  readonly missLimit?: { readonly max: number; readonly windowMs: number };
  readonly now?: () => number;
  /** SSE comment sent this often (ms) so proxies keep the stream open. Default 15 s. */
  readonly heartbeatMs?: number;
  /** Open event streams allowed per client and in total. Default 4 and 200. */
  readonly sse?: { readonly perIp: number; readonly global: number };
  readonly maxBodyBytes?: number;
  readonly log?: (message: string) => void;
}

const CLAIM_RANGE = `La afirmación debe tener entre ${MIN_CLAIM_LENGTH} y ${MAX_CLAIM_LENGTH} caracteres.`;
const body = z.object({
  claim: z
    .string({ error: CLAIM_RANGE })
    .trim()
    .min(MIN_CLAIM_LENGTH, CLAIM_RANGE)
    .max(MAX_CLAIM_LENGTH, CLAIM_RANGE),
});

const DAY_MS = 24 * 3600_000;
const DAILY_PER_CLIENT =
  "Has llegado al máximo de verificaciones diarias desde tu conexión. Vuelve a intentarlo más tarde.";
const DAILY_PER_PREFIX =
  "Se ha llegado al máximo de verificaciones diarias desde tu red. Vuelve a intentarlo más tarde.";
const BUDGET = {
  runs: "Jovellanos ha llegado a su límite diario de verificaciones. Vuelve a intentarlo más tarde.",
  spend: "Jovellanos ha llegado a su límite diario de gasto. Vuelve a intentarlo más tarde.",
};
const RUNNING_PER_CLIENT = "Ya tienes una verificación en curso. Espera a que termine para empezar otra.";
const RUNNING_PER_PREFIX =
  "Hay demasiadas verificaciones en curso desde tu red. Espera a que termine alguna.";
/** A run always ends within its 5-minute deadline; this only guards against a lost final event. */
const RUNNING_SLOT_MAX_MS = 10 * 60_000;

const MESSAGE_RANGE = `El mensaje debe tener entre ${MIN_MESSAGE_LENGTH} y ${MAX_MESSAGE_LENGTH} caracteres.`;
const message = z.object({
  text: z
    .string({ error: MESSAGE_RANGE })
    .trim()
    .min(MIN_MESSAGE_LENGTH, MESSAGE_RANGE)
    .max(MAX_MESSAGE_LENGTH, MESSAGE_RANGE),
});
/** Dictamen (and so thread) ids: 32 random hex characters, older ones 12. */
const ID = /^[A-Za-z0-9]{1,64}$/;
const THREAD_MISSING = "No existe esa conversación.";
const opening = z.object({ dictamenId: z.string().regex(ID) });
const MESSAGES_PER_DAY =
  "Has llegado al máximo de mensajes diarios desde tu conexión. Vuelve a intentarlo más tarde.";
const BUSY: Record<ThreadBusyError["reason"], string> = {
  root: "La verificación de este tema aún no ha terminado. Espera a que termine para seguir.",
  turn: "Todavía estoy respondiendo a tu mensaje anterior. Espera a que termine.",
  verification: "Hay una verificación en curso en esta conversación. Espera a que termine.",
};

export function createHttpApp(options: HttpAppOptions): Hono {
  const { verify } = options;
  const limiter = new RateLimiter(
    options.rateLimit?.max ?? 10,
    options.rateLimit?.windowMs ?? 10 * 60_000,
    options.now,
  );
  const daily = {
    perClient: new RateLimiter(options.dailyLimit.perClient, DAY_MS, options.now),
    perPrefix: new RateLimiter(options.dailyLimit.perPrefix, DAY_MS, options.now),
  };
  const messages = new RateLimiter(
    options.messageLimit?.max ?? 20,
    options.messageLimit?.windowMs ?? 10 * 60_000,
    options.now,
  );
  const messagesDaily = new RateLimiter(options.messagesPerDay ?? 300, DAY_MS, options.now);
  const concurrency = options.concurrency ?? { perClient: 1, perPrefix: 2 };
  const running = new Map<string, number>();
  const misses = new RateLimiter(
    options.missLimit?.max ?? 30,
    options.missLimit?.windowMs ?? 10 * 60_000,
    options.now,
  );
  /**
   * Counts running work against its client and prefix until `watch` calls `release` (it returns
   * how to stop watching). A verification is watched until its last event; a conversation turn
   * until it ends, and then, if it started a verification, until that one ends.
   */
  const holdSlots = (
    slots: readonly string[],
    watch: (release: () => void) => () => void,
    maxMs = RUNNING_SLOT_MAX_MS,
  ): void => {
    for (const slot of slots) running.set(slot, (running.get(slot) ?? 0) + 1);
    let unwatch: (() => void) | undefined;
    let ended = false;
    const release = once(() => {
      ended = true;
      clearTimeout(timer);
      unwatch?.();
      for (const slot of slots) {
        const left = (running.get(slot) ?? 1) - 1;
        if (left <= 0) running.delete(slot);
        else running.set(slot, left);
      }
    });
    const timer = setTimeout(release, maxMs);
    timer.unref?.();
    unwatch = watch(release);
    if (ended) unwatch();
  };
  const untilVerificationEnds =
    (id: string) =>
    (release: () => void): (() => void) =>
      verify.subscribe(id, (event) => {
        if (event.type === "final" || event.type === "error") release();
      });
  const holdRunningSlots = (id: string, slots: readonly string[]): void =>
    holdSlots(slots, untilVerificationEnds(id));
  /** Checks the client's and network's running slots; a refusal here spends no other limit. */
  const runningRefusal = (c: Context, slots: { client: string; prefix: string }) => {
    for (const [slot, max, error] of [
      [slots.client, concurrency.perClient, RUNNING_PER_CLIENT],
      [slots.prefix, concurrency.perPrefix, RUNNING_PER_PREFIX],
    ] as const) {
      if ((running.get(slot) ?? 0) >= max) {
        c.header("Retry-After", "15");
        return c.json({ error, retryAfterSeconds: 15 }, 429);
      }
    }
    return null;
  };
  /**
   * Charges one hit to every limit, or to none: when one refuses, the hits already taken are given
   * back. Returns the refund on success.
   */
  const chargeAll = (
    limits: readonly (readonly [RateLimiter, string, string])[],
  ): { ok: true; refund: () => void } | { ok: false; error: string; retryAfterSeconds: number } => {
    const charged: (() => void)[] = [];
    const refund = () => {
      for (const undo of charged.splice(0)) undo();
    };
    for (const [counter, key, error] of limits) {
      const allowed = counter.hit(key);
      if (!allowed.ok) {
        refund();
        return { ok: false, error, retryAfterSeconds: allowed.retryAfterSeconds };
      }
      charged.push(() => counter.refund(key));
    }
    return { ok: true, refund };
  };
  const verificationLimits = (ip: string, prefix: string) =>
    [
      [limiter, ip, "Demasiadas verificaciones seguidas. Inténtalo más tarde."],
      [daily.perClient, ip, DAILY_PER_CLIENT],
      [daily.perPrefix, prefix, DAILY_PER_PREFIX],
    ] as const;
  const heartbeatMs = options.heartbeatMs ?? 15_000;
  const log = options.log ?? ((m: string) => console.error(m));
  const clientIp = options.clientIp ?? defaultClientIp;
  const caps = options.sse ?? { perIp: 4, global: 200 };
  const streams = { total: 0, byIp: new Map<string, number>() };
  const app = new Hono();

  // The built web app loads only its own scripts, styles and fonts; no inline code.
  app.use(
    "*",
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        fontSrc: ["'self'"],
        imgSrc: ["'self'", "data:"],
        connectSrc: ["'self'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
      },
      xFrameOptions: "DENY",
      // No HSTS: the app runs on localhost, and pinning localhost to HTTPS would break other local servers.
      strictTransportSecurity: false,
      // No device or payment API is used; the copy-link button needs the clipboard on this origin.
      permissionsPolicy: {
        accelerometer: [],
        camera: [],
        displayCapture: [],
        geolocation: [],
        gyroscope: [],
        magnetometer: [],
        microphone: [],
        payment: [],
        usb: [],
        clipboardWrite: ["self"],
      },
    }),
  );

  app.get("/api/health", (c) => c.json({ status: "ok" }));
  app.get("/api/provider", (c) => c.json(options.provider ?? { kind: "unknown" }));

  app.post(
    "/api/dictamenes",
    bodyLimit({
      maxSize: options.maxBodyBytes ?? 4096,
      onError: (c) => c.json({ error: "La petición es demasiado grande." }, 413),
    }),
    async (c) => {
      if (!/^application\/json\s*(;|$)/i.test(c.req.header("content-type") ?? "")) {
        return c.json({ error: "El tipo de contenido debe ser application/json." }, 415);
      }
      let payload: unknown;
      try {
        payload = await c.req.json();
      } catch {
        return c.json({ error: "El cuerpo debe ser JSON con el campo «claim»." }, 400);
      }
      const parsed = body.safeParse(payload);
      if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? CLAIM_RANGE }, 400);

      const ip = clientIp(c);
      const prefix = prefixKey(ip);
      const clientSlot = `client:${ip}`;
      const prefixSlot = `prefix:${prefix}`;
      // Running verifications first: a refusal here must not spend any daily slot.
      const busy = runningRefusal(c, { client: clientSlot, prefix: prefixSlot });
      if (busy) return busy;
      // A request is charged to a limit only if every limit admits it, so a refusal costs nothing.
      const charge = chargeAll(verificationLimits(ip, prefix));
      if (!charge.ok) {
        c.header("Retry-After", String(charge.retryAfterSeconds));
        return c.json({ error: charge.error, retryAfterSeconds: charge.retryAfterSeconds }, 429);
      }
      const refund = charge.refund;
      try {
        const { id } = await verify.start(parsed.data.claim);
        holdRunningSlots(id, [clientSlot, prefixSlot]);
        return c.json({ id }, 202);
      } catch (e) {
        if (e instanceof InvalidClaimError) return c.json({ error: CLAIM_RANGE }, 400);
        if (e instanceof BudgetExhaustedError) {
          // The daily budget of the whole service is spent: this client's slots stay unspent.
          refund();
          c.header("Retry-After", String(e.retryAfterSeconds));
          return c.json({ error: BUDGET[e.reason], retryAfterSeconds: e.retryAfterSeconds }, 429);
        }
        if (e instanceof TooManyRunsError) {
          // The server was full: no verification ran, so the client keeps its slots.
          refund();
          c.header("Retry-After", "30");
          return c.json({ error: "Hay muchas verificaciones en curso. Inténtalo en un momento." }, 503);
        }
        throw e;
      }
    },
  );

  app.get("/api/dictamenes/:id/events", (c) => {
    const id = c.req.param("id");
    return eventStream(c, (listener) => verify.subscribe(id, listener));
  });

  /**
   * An SSE stream of a run's events (a verification's or a conversation turn's), under the shared
   * caps: default `message` events, one JSON event per `data:` line, past events replayed first,
   * `: ping` comments, and the stream ends after `final` or `error`.
   */
  function eventStream<E extends { readonly type: string }>(
    c: Context,
    subscribe: (listener: (event: E) => void) => () => void,
  ) {
    const ip = clientIp(c);
    if (streams.total >= caps.global) {
      c.header("Retry-After", "30");
      return c.json({ error: "Hay demasiadas conexiones abiertas. Inténtalo en un momento." }, 503);
    }
    if ((streams.byIp.get(ip) ?? 0) >= caps.perIp) {
      c.header("Retry-After", "30");
      return c.json({ error: "Demasiadas conexiones abiertas desde tu dirección." }, 429);
    }
    streams.total += 1;
    streams.byIp.set(ip, (streams.byIp.get(ip) ?? 0) + 1);
    const release = once(() => {
      streams.total -= 1;
      const left = (streams.byIp.get(ip) ?? 1) - 1;
      if (left <= 0) streams.byIp.delete(ip);
      else streams.byIp.set(ip, left);
    });

    c.header("X-Accel-Buffering", "no");
    return streamSSE(c, async (stream) => {
      try {
        await new Promise<void>((resolve) => {
          let chain: Promise<unknown> = Promise.resolve();
          let finished = false;
          let unsubscribe: (() => void) | undefined;
          const finish = () => {
            if (finished) return;
            finished = true;
            clearInterval(timer);
            unsubscribe?.();
            resolve();
          };
          // A failed write means the client is gone: stop instead of queueing into a dead stream.
          const send = (write: () => Promise<unknown>) => {
            chain = chain.then(write).catch(finish);
          };
          const timer = setInterval(() => send(() => stream.write(": ping\n\n")), heartbeatMs);
          stream.onAbort(finish);
          // Default `message` events, one JSON event per `data:` line. Past events are replayed first.
          unsubscribe = subscribe((event) => {
            if (finished) return;
            send(() => stream.writeSSE({ data: JSON.stringify(event) }));
            if (event.type === "final" || event.type === "error") chain.then(finish);
          });
          if (finished) unsubscribe();
        });
      } finally {
        release();
      }
    });
  }

  /** Unknown ids are counted per client, which slows down guessing other readers' ids. */
  const tooManyMisses = (c: Context, ip: string) => {
    const allowed = misses.hit(ip);
    if (allowed.ok) return null;
    c.header("Retry-After", String(allowed.retryAfterSeconds));
    return c.json(
      {
        error: "Demasiadas consultas de verificaciones que no existen. Inténtalo más tarde.",
        retryAfterSeconds: allowed.retryAfterSeconds,
      },
      429,
    );
  };

  app.get("/api/dictamenes/:id", async (c) => {
    const ip = clientIp(c);
    const refused = tooManyMisses(c, ip);
    if (refused) return refused;
    const status = await verify.status(c.req.param("id"));
    if (status !== null) misses.refund(ip);
    if (status === null) return c.json({ error: "No existe esa verificación." }, 404);
    if (status.state === "running") return c.json({ status: "running" }, 202);
    // It ended without a dictamen: say so, rather than that it never existed.
    if (status.state === "failed")
      return c.json({ status: "failed", claim: status.claim, error: status.message }, 410);
    return c.json(status.dictamen);
  });

  const { converse } = options;
  if (converse) {
    // A reader continues a dictamen in a thread of their own: the dictamen itself never changes.
    app.post(
      "/api/threads",
      bodyLimit({
        maxSize: options.maxBodyBytes ?? 4096,
        onError: (c) => c.json({ error: "La petición es demasiado grande." }, 413),
      }),
      async (c) => {
        if (!/^application\/json\s*(;|$)/i.test(c.req.header("content-type") ?? "")) {
          return c.json({ error: "El tipo de contenido debe ser application/json." }, 415);
        }
        let payload: unknown;
        try {
          payload = await c.req.json();
        } catch {
          return c.json({ error: "El cuerpo debe ser JSON con el campo «dictamenId»." }, 400);
        }
        const parsed = opening.safeParse(payload);
        if (!parsed.success) return c.json({ error: "Falta el dictamen que quieres continuar." }, 400);
        const ip = clientIp(c);
        const refused = tooManyMisses(c, ip);
        if (refused) return refused;
        const charge = chargeAll([
          [messages, ip, "Demasiados mensajes seguidos. Inténtalo más tarde."],
          [messagesDaily, ip, MESSAGES_PER_DAY],
        ]);
        if (!charge.ok) {
          misses.refund(ip);
          c.header("Retry-After", String(charge.retryAfterSeconds));
          return c.json({ error: charge.error, retryAfterSeconds: charge.retryAfterSeconds }, 429);
        }
        try {
          const { threadId } = await converse.open(parsed.data.dictamenId);
          misses.refund(ip);
          return c.json({ id: threadId }, 201);
        } catch (e) {
          charge.refund();
          if (e instanceof DictamenNotFoundError)
            return c.json({ error: "No existe esa verificación." }, 404);
          misses.refund(ip);
          if (e instanceof ThreadBusyError) return c.json({ error: BUSY[e.reason] }, 409);
          throw e;
        }
      },
    );

    app.post(
      "/api/threads/:id/messages",
      bodyLimit({
        maxSize: options.maxBodyBytes ?? 4096,
        onError: (c) => c.json({ error: "La petición es demasiado grande." }, 413),
      }),
      async (c) => {
        const threadId = c.req.param("id");
        if (!/^application\/json\s*(;|$)/i.test(c.req.header("content-type") ?? "")) {
          return c.json({ error: "El tipo de contenido debe ser application/json." }, 415);
        }
        let payload: unknown;
        try {
          payload = await c.req.json();
        } catch {
          return c.json({ error: "El cuerpo debe ser JSON con el campo «text»." }, 400);
        }
        const parsed = message.safeParse(payload);
        if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? MESSAGE_RANGE }, 400);

        const ip = clientIp(c);
        // An unknown thread counts against the same guessing limit as an unknown dictamen.
        const guessing = tooManyMisses(c, ip);
        if (guessing) return guessing;
        if (!ID.test(threadId)) return c.json({ error: THREAD_MISSING }, 404);
        const prefix = prefixKey(ip);
        const slots = { client: `client:${ip}`, prefix: `prefix:${prefix}` };
        // A turn counts as running work of the client, like a verification: one at a time.
        const busy = runningRefusal(c, slots);
        if (busy) {
          misses.refund(ip);
          return busy;
        }
        // Per client: a burst limit and a daily cap, so a loop cannot drain the daily spend.
        const charge = chargeAll([
          [messages, ip, "Demasiados mensajes seguidos. Inténtalo más tarde."],
          [messagesDaily, ip, MESSAGES_PER_DAY],
        ]);
        if (!charge.ok) {
          misses.refund(ip);
          c.header("Retry-After", String(charge.retryAfterSeconds));
          return c.json({ error: charge.error, retryAfterSeconds: charge.retryAfterSeconds }, 429);
        }
        // A verify turn starts a verification: it spends this client's verification limits then.
        const admit = () => {
          const verification = chargeAll(verificationLimits(ip, prefix));
          return verification.ok
            ? ({ ok: true, refund: verification.refund } as const)
            : ({ ok: false, message: verification.error } as const);
        };
        try {
          const { turnId } = await converse.post(threadId, parsed.data.text, { admit });
          misses.refund(ip);
          holdSlots([slots.client, slots.prefix], (release) => {
            let unwatchVerification: (() => void) | undefined;
            const unwatchTurn = converse.subscribe(turnId, (event) => {
              if (event.type === "error") release();
              else if (event.type === "final") {
                if (event.turn.dictamenId)
                  unwatchVerification = untilVerificationEnds(event.turn.dictamenId)(release);
                else release();
              }
            });
            return () => {
              unwatchTurn();
              unwatchVerification?.();
            };
          });
          return c.json({ turnId }, 202);
        } catch (e) {
          charge.refund();
          if (e instanceof ThreadNotFoundError) return c.json({ error: THREAD_MISSING }, 404);
          misses.refund(ip);
          if (e instanceof InvalidMessageError) return c.json({ error: MESSAGE_RANGE }, 400);
          if (e instanceof ThreadBusyError) return c.json({ error: BUSY[e.reason] }, 409);
          if (e instanceof ThreadFullError)
            return c.json(
              {
                error:
                  "Esta conversación ha llegado a su máximo de mensajes. Empieza una verificación nueva.",
              },
              409,
            );
          if (e instanceof BudgetExhaustedError) {
            c.header("Retry-After", String(e.retryAfterSeconds));
            return c.json({ error: BUDGET[e.reason], retryAfterSeconds: e.retryAfterSeconds }, 429);
          }
          if (e instanceof TooManyRunsError) {
            c.header("Retry-After", "30");
            return c.json({ error: "Hay demasiadas respuestas en curso. Inténtalo en un momento." }, 503);
          }
          throw e;
        }
      },
    );

    app.get("/api/threads/:id/turns/:turnId/events", (c) => {
      const threadId = c.req.param("id");
      const turnId = c.req.param("turnId");
      const owner = converse.threadOf(turnId);
      // A turn that is still in memory must belong to this thread; an unknown one gets an `error` event.
      if (owner !== undefined && owner !== threadId) return c.json({ error: "No encontrado." }, 404);
      return eventStream(c, (listener) => converse.subscribe(turnId, listener));
    });

    app.get("/api/threads/:id", async (c) => {
      const ip = clientIp(c);
      const refused = tooManyMisses(c, ip);
      if (refused) return refused;
      const threadId = c.req.param("id");
      const found = ID.test(threadId) ? await converse.thread(threadId) : null;
      if (found !== null) misses.refund(ip);
      if (found === null) return c.json({ error: THREAD_MISSING }, 404);
      return c.json(found);
    });
  }

  app.all("/api/*", (c) => c.json({ error: "No encontrado." }, 404));

  if (options.webRoot) {
    const root = options.webRoot;
    app.get("*", async (c) => {
      const file = await resolveStatic(root, c.req.path);
      if (!file) return c.text("No encontrado", 404);
      return c.body(file.body as Uint8Array<ArrayBuffer>, 200, {
        "Content-Type": file.type,
        "Cache-Control": file.cache,
      });
    });
  }

  // Never leak internals to the client; the detail goes to the server log.
  app.onError((e, c) => {
    log(`http error: ${e instanceof Error ? e.message : String(e)}`);
    return c.json({ error: "Error interno." }, 500);
  });

  return app;
}

function once(fn: () => void): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    fn();
  };
}

function defaultClientIp(): string {
  return "unknown";
}
