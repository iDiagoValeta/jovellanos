import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BudgetExhaustedError } from "../../../application/daily-budget.js";
import type { ProgressEvent, VerifyClaimPort } from "../../../application/ports/index.js";
import { TooManyRunsError, VerifyClaim } from "../../../application/verify-claim.js";
import type { Dictamen } from "../../../domain/dictamen.js";
import {
  FixedClock,
  MemoryDictamenRepository,
  OfflineDemoLedger,
  OfflineDemoModel,
  OfflineDemoToolboxFactory,
  SequentialIdGenerator,
} from "../../driven/memory/index.js";
import { createHttpApp } from "./app.js";
import { clientKey, prefixKey, resolveClientIp } from "./client-ip.js";
import { RateLimiter } from "./rate-limiter.js";

const post = (app: ReturnType<typeof createHttpApp>, claim: unknown, headers: Record<string, string> = {}) =>
  app.request("/api/dictamenes", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ claim }),
  });

/** Limits high enough to stay out of the way of tests about something else. */
const ROOMY = {
  dailyLimit: { perClient: 1000, perPrefix: 1000 },
  concurrency: { perClient: 1000, perPrefix: 1000 },
} as const;

const realApp = (extra: Partial<Parameters<typeof createHttpApp>[0]> = {}) => {
  const verify = new VerifyClaim({
    model: new OfflineDemoModel(),
    toolboxes: new OfflineDemoToolboxFactory(),
    ledger: new OfflineDemoLedger(),
    repository: new MemoryDictamenRepository(),
    clock: new FixedClock(),
    ids: new SequentialIdGenerator(),
    maxSteps: 10,
  });
  return createHttpApp({
    ...ROOMY,
    verify,
    ...extra,
  });
};

/** Parses an SSE body into the JSON events it carries (and asserts they are default `message` events). */
const events = (text: string): ProgressEvent[] => {
  expect(text).not.toMatch(/^event:/m);
  return text
    .split("\n")
    .filter((l) => l.startsWith("data: "))
    .map((l) => JSON.parse(l.slice(6)) as ProgressEvent);
};

const fakePort = (over: Partial<VerifyClaimPort> = {}): VerifyClaimPort => ({
  start: async () => ({ id: "x1" }),
  subscribe: () => () => {},
  status: async () => null,
  ...over,
});

describe("POST /api/dictamenes", () => {
  it("accepts a claim with 202 and an id", async () => {
    const res = await post(realApp(), "  El paro en España supera el 10 %  ");
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ id: "d1" });
  });

  it("rejects bad claims with 400 and a Spanish message", async () => {
    const app = realApp();
    for (const claim of ["hi", "x".repeat(501), 42, undefined, "     "]) {
      const res = await post(app, claim);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe(
        "La afirmación debe tener entre 5 y 500 caracteres.",
      );
    }
  });

  it("rejects a body that is not JSON", async () => {
    const res = await realApp().request("/api/dictamenes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "nope",
    });
    expect(res.status).toBe(400);
  });

  it("requires application/json", async () => {
    const app = realApp();
    const send = (contentType?: string) =>
      app.request("/api/dictamenes", {
        method: "POST",
        ...(contentType ? { headers: { "content-type": contentType } } : {}),
        body: JSON.stringify({ claim: "El paro baja siempre" }),
      });
    expect((await send()).status).toBe(415);
    expect((await send("text/plain")).status).toBe(415);
    expect((await send("application/x-www-form-urlencoded")).status).toBe(415);
    expect((await send("application/jsonx")).status).toBe(415);
    expect((await send("application/json; charset=utf-8")).status).toBe(202);
    expect((await send("Application/JSON")).status).toBe(202);
  });

  it("rejects an oversized body with 413", async () => {
    const res = await post(realApp(), "a".repeat(10_000));
    expect(res.status).toBe(413);
  });

  it("rate limits per client", async () => {
    let t = 0;
    const app = realApp({
      rateLimit: { max: 2, windowMs: 60_000 },
      now: () => t,
      clientIp: (c) => c.req.header("x-ip") ?? "?",
    });
    expect((await post(app, "El paro baja siempre", { "x-ip": "a" })).status).toBe(202);
    expect((await post(app, "El paro baja siempre", { "x-ip": "a" })).status).toBe(202);
    const limited = await post(app, "El paro baja siempre", { "x-ip": "a" });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await post(app, "El paro baja siempre", { "x-ip": "b" })).status).toBe(202);
    t = 61_000;
    expect((await post(app, "El paro baja siempre", { "x-ip": "a" })).status).toBe(202);
  });

  it("caps verifications per client per rolling day, apart from the short-term limit", async () => {
    let t = 0;
    const app = realApp({
      rateLimit: { max: 2, windowMs: 60_000 },
      dailyLimit: { perClient: 3, perPrefix: 100 },
      now: () => t,
      clientIp: (c) => c.req.header("x-ip") ?? "?",
    });
    const send = () => post(app, "El paro baja siempre", { "x-ip": "a" });
    expect((await send()).status).toBe(202);
    expect((await send()).status).toBe(202);
    t = 61_000;
    expect((await send()).status).toBe(202);
    t = 122_000;
    const capped = await send();
    expect(capped.status).toBe(429);
    // Until the first verification of the day is 24 hours old.
    expect(Number(capped.headers.get("retry-after"))).toBe(24 * 3600 - 122);
    expect(await capped.json()).toEqual({
      error:
        "Has llegado al máximo de verificaciones diarias desde tu conexión. Vuelve a intentarlo más tarde.",
      retryAfterSeconds: 24 * 3600 - 122,
    });
    // Another client is unaffected, and the day rolls over.
    expect((await post(app, "El paro baja siempre", { "x-ip": "b" })).status).toBe(202);
    t = 24 * 3600_000;
    expect((await send()).status).toBe(202);
  });

  it("caps verifications per network prefix per rolling day: IPv4 /24 and IPv6 /48", async () => {
    let t = 0;
    const app = realApp({
      dailyLimit: { perClient: 10, perPrefix: 2 },
      now: () => t,
      clientIp: (c) => c.req.header("x-ip") ?? "?",
    });
    const send = (ip: string) => post(app, "El paro baja siempre", { "x-ip": ip });
    // Two addresses of one /24 spend it; the third address of that /24 is refused.
    expect((await send("203.0.113.1")).status).toBe(202);
    t = 1000;
    expect((await send("203.0.113.2")).status).toBe(202);
    const capped = await send("203.0.113.3");
    expect(capped.status).toBe(429);
    expect(Number(capped.headers.get("retry-after"))).toBe(24 * 3600 - 1);
    expect(((await capped.json()) as { error: string }).error).toBe(
      "Se ha llegado al máximo de verificaciones diarias desde tu red. Vuelve a intentarlo más tarde.",
    );
    expect((await send("198.51.100.1")).status).toBe(202);
    // Rotating /64s inside one /48 (what a free tunnel hands out) does not escape it either.
    expect((await send("2001:db8:1:1::/64")).status).toBe(202);
    expect((await send("2001:db8:1:2::/64")).status).toBe(202);
    expect((await send("2001:db8:1:3::/64")).status).toBe(429);
    expect((await send("2001:db8:2:1::/64")).status).toBe(202);
    t = 24 * 3600_000;
    expect((await send("203.0.113.3")).status).toBe(202);
  });

  it("answers 429 with the use case's Retry-After when the daily budget is spent, and refunds the client", async () => {
    let budgetLeft = false;
    const app = createHttpApp({
      ...ROOMY,
      dailyLimit: { perClient: 1, perPrefix: 1 },
      verify: fakePort({
        start: async () => {
          if (!budgetLeft) throw new BudgetExhaustedError("spend", 4321);
          return { id: "ok" };
        },
      }),
      clientIp: () => "203.0.113.9",
    });
    const refused = await post(app, "El paro baja siempre");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("4321");
    expect(await refused.json()).toEqual({
      error: "Jovellanos ha llegado a su límite diario de gasto. Vuelve a intentarlo más tarde.",
      retryAfterSeconds: 4321,
    });
    // The client's own daily slot (only one) was not spent by the refusal.
    budgetLeft = true;
    expect((await post(app, "El paro baja siempre")).status).toBe(202);
  });

  it("spends no daily slot on a request that another limit refused", async () => {
    let calls = 0;
    const app = createHttpApp({
      ...ROOMY,
      verify: fakePort({
        start: async () => {
          calls += 1;
          if (calls === 1) throw new TooManyRunsError("busy");
          return { id: `ok${calls}` };
        },
      }),
      rateLimit: { max: 1, windowMs: 60_000 },
      dailyLimit: { perClient: 5, perPrefix: 2 },
      clientIp: (c) => c.req.header("x-ip") ?? "?",
    });
    const send = (ip: string) => post(app, "El paro baja siempre", { "x-ip": ip });
    expect((await send("203.0.113.1")).status).toBe(503); // server full: everything refunded
    expect((await send("203.0.113.1")).status).toBe(202);
    expect((await send("203.0.113.1")).status).toBe(429); // short-term limit: the prefix is untouched
    expect((await send("203.0.113.2")).status).toBe(202); // so a second address gets the second slot
    expect((await send("203.0.113.3")).status).toBe(429);
  });

  it("lets one client run one verification at a time, and one network two", async () => {
    const listeners = new Map<string, (event: ProgressEvent) => void>();
    let n = 0;
    const app = createHttpApp({
      ...ROOMY,
      concurrency: { perClient: 1, perPrefix: 2 },
      verify: fakePort({
        start: async () => ({ id: `r${++n}` }),
        subscribe: (id, listener) => {
          listeners.set(id, listener);
          return () => listeners.delete(id);
        },
      }),
      clientIp: (c) => c.req.header("x-ip") ?? "?",
    });
    const send = (ip: string) => post(app, "El paro baja siempre", { "x-ip": ip });
    expect((await send("203.0.113.1")).status).toBe(202);
    const busy = await send("203.0.113.1");
    expect(busy.status).toBe(429);
    expect(busy.headers.get("retry-after")).toBe("15");
    expect(((await busy.json()) as { error: string }).error).toBe(
      "Ya tienes una verificación en curso. Espera a que termine para empezar otra.",
    );
    expect((await send("203.0.113.2")).status).toBe(202);
    const network = await send("203.0.113.3");
    expect(network.status).toBe(429);
    expect(((await network.json()) as { error: string }).error).toBe(
      "Hay demasiadas verificaciones en curso desde tu red. Espera a que termine alguna.",
    );
    expect((await send("198.51.100.7")).status).toBe(202);
    // The first run ends: its client and its network get the slot back.
    listeners.get("r1")?.({ type: "error", id: "r1", message: "x", at: "" });
    expect(listeners.has("r1")).toBe(false);
    expect((await send("203.0.113.1")).status).toBe(202);
  });

  it("does not spend a rate-limit slot on a 503", async () => {
    let calls = 0;
    const app = createHttpApp({
      ...ROOMY,
      verify: fakePort({
        start: async () => {
          calls += 1;
          if (calls <= 3) throw new TooManyRunsError("busy");
          return { id: "ok" };
        },
      }),
      rateLimit: { max: 2, windowMs: 60_000 },
      clientIp: () => "a",
    });
    for (let i = 0; i < 3; i++) expect((await post(app, "El paro baja siempre")).status).toBe(503);
    expect((await post(app, "El paro baja siempre")).status).toBe(202);
    expect((await post(app, "El paro baja siempre")).status).toBe(202);
    expect((await post(app, "El paro baja siempre")).status).toBe(429);
  });

  it("answers 503 when too many verifications are running", async () => {
    const app = createHttpApp({
      ...ROOMY,
      verify: fakePort({
        start: async () => {
          throw new TooManyRunsError("busy");
        },
      }),
    });
    const res = await post(app, "El paro baja siempre");
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBeTruthy();
  });

  it("never leaks internals on an unexpected failure", async () => {
    const logged: string[] = [];
    const app = createHttpApp({
      ...ROOMY,
      verify: fakePort({
        start: async () => {
          throw new Error("secret detail at /home/x/file.ts:12");
        },
      }),
      log: (m) => logged.push(m),
    });
    const res = await post(app, "El paro baja siempre");
    expect(res.status).toBe(500);
    expect(await res.text()).toBe('{"error":"Error interno."}');
    expect(logged.join()).toContain("secret detail");
  });
});

describe("GET /api/dictamenes/:id/events", () => {
  it("streams the whole run as default message events, ending with final", async () => {
    const app = realApp();
    const { id } = (await (await post(app, "El paro en España supera el 10 %")).json()) as { id: string };
    const res = await app.request(`/api/dictamenes/${id}/events`);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    // A buffering proxy (nginx, Caddy) would hold the steps back until the run ends.
    expect(res.headers.get("x-accel-buffering")).toBe("no");
    expect(res.headers.get("cache-control")).toContain("no-cache");
    const evs = events(await res.text());
    expect(evs[0]?.type).toBe("started");
    expect(evs.at(-1)?.type).toBe("final");
    expect(evs.filter((e) => e.type === "notary")).toHaveLength(2);
  });

  it("replays every past event on a later connection", async () => {
    const app = realApp();
    const { id } = (await (await post(app, "El paro en España supera el 10 %")).json()) as { id: string };
    const first = events(await (await app.request(`/api/dictamenes/${id}/events`)).text());
    const again = events(await (await app.request(`/api/dictamenes/${id}/events`)).text());
    expect(again).toEqual(first);
  });

  it("answers an unknown id with a single error event", async () => {
    const evs = events(await (await realApp().request("/api/dictamenes/nope/events")).text());
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ type: "error", id: "nope" });
  });

  it("sends heartbeats and unsubscribes when the client leaves", async () => {
    let unsubscribed = false;
    const app = createHttpApp({
      ...ROOMY,
      verify: fakePort({
        subscribe: (_id, listener) => {
          listener({ type: "started", id: "x", claim: "c", at: "t" });
          return () => {
            unsubscribed = true;
          };
        },
      }),
      heartbeatMs: 10,
    });
    const res = await app.request("/api/dictamenes/x/events");
    const reader = res.body?.getReader();
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes(": ping")) {
      const chunk = await reader?.read();
      // A stream that ends before its heartbeat fails here, with what it sent, not by a timeout.
      if (!chunk || chunk.done) throw new Error(`stream ended without a heartbeat: ${text}`);
      text += decoder.decode(chunk.value);
    }
    expect(text).toContain('data: {"type":"started"');
    await reader?.cancel();
    await vi.waitFor(() => expect(unsubscribed).toBe(true));
  });
});

describe("event stream limits", () => {
  const idle = (): VerifyClaimPort =>
    fakePort({
      subscribe: (_id, listener) => {
        listener({ type: "started", id: "x", claim: "c", at: "t" });
        return () => {};
      },
    });
  const open = (app: ReturnType<typeof createHttpApp>, ip: string) =>
    app.request("/api/dictamenes/x/events", { headers: { "x-ip": ip } });
  const byHeader = (c: Context) => c.req.header("x-ip") ?? "?";

  it("caps open streams per client and frees the slot when the client leaves", async () => {
    const app = createHttpApp({
      ...ROOMY,
      verify: idle(),
      sse: { perIp: 2, global: 100 },
      clientIp: byHeader,
      heartbeatMs: 1000,
    });
    const a = await open(app, "a");
    const b = await open(app, "a");
    expect([a.status, b.status]).toEqual([200, 200]);
    const refused = await open(app, "a");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBeTruthy();
    expect((await open(app, "b")).status).toBe(200);
    await a.body?.cancel();
    await vi.waitFor(async () => {
      const again = await open(app, "a");
      await again.body?.cancel();
      expect(again.status).toBe(200);
    });
    await b.body?.cancel();
  });

  it("caps open streams globally with 503", async () => {
    const app = createHttpApp({
      ...ROOMY,
      verify: idle(),
      sse: { perIp: 10, global: 2 },
      clientIp: byHeader,
    });
    const a = await open(app, "a");
    const b = await open(app, "b");
    const refused = await open(app, "c");
    expect(refused.status).toBe(503);
    await a.body?.cancel();
    await b.body?.cancel();
  });

  it("frees the slot when a run ends the stream", async () => {
    const app = realApp({ sse: { perIp: 1, global: 10 }, clientIp: byHeader });
    const { id } = (await (await post(app, "El paro en España supera el 10 %")).json()) as { id: string };
    await (await app.request(`/api/dictamenes/${id}/events`, { headers: { "x-ip": "a" } })).text();
    expect((await app.request(`/api/dictamenes/${id}/events`, { headers: { "x-ip": "a" } })).status).toBe(
      200,
    );
  });
});

describe("resolveClientIp", () => {
  const ip = (forwardedFor: string | undefined, hops: number, remote: string | null = "10.0.0.1") =>
    resolveClientIp({ remoteAddress: remote ?? undefined, forwardedFor, trustedProxyHops: hops });

  it("ignores X-Forwarded-For with no trusted proxy", () => expect(ip("1.2.3.4", 0)).toBe("10.0.0.1"));
  it("takes the entry the single trusted proxy appended", () => {
    expect(ip("9.9.9.9, 1.2.3.4", 1)).toBe("1.2.3.4");
  });
  it("counts hops from the right, so a spoofed left entry is useless", () => {
    expect(ip("6.6.6.6, 1.2.3.4, 172.16.0.1", 2)).toBe("1.2.3.4");
  });
  it("falls back to the socket when the header is missing or shorter than the hops", () => {
    expect(ip(undefined, 1)).toBe("10.0.0.1");
    expect(ip("1.2.3.4", 2)).toBe("10.0.0.1");
    expect(ip(undefined, 1, null)).toBe("unknown");
  });
});

describe("prefixKey", () => {
  it("maps an IPv4 address to its /24 and an IPv6 /64 to its /48", () => {
    expect(prefixKey("203.0.113.7")).toBe("203.0.113.0/24");
    expect(prefixKey("2001:db8:aa:bb::/64")).toBe("2001:db8:aa::/48");
    expect(prefixKey(clientKey("2001:db8:aa:bb::1"))).toBe(prefixKey(clientKey("2001:db8:aa:ff::2")));
    expect(prefixKey("unknown")).toBe("unknown");
  });
});

describe("clientKey", () => {
  it("keeps IPv4 addresses, also when the socket reports them IPv4-mapped", () => {
    expect(clientKey("203.0.113.7")).toBe("203.0.113.7");
    expect(clientKey("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(clientKey("::FFFF:203.0.113.7")).toBe("203.0.113.7");
  });

  it("groups IPv6 addresses by /64, the block one customer usually gets", () => {
    const key = "2001:db8:aa:bb::/64";
    expect(clientKey("2001:db8:aa:bb::1")).toBe(key);
    expect(clientKey("2001:0db8:00aa:00bb:ffff:1:2:3")).toBe(key);
    expect(clientKey("2001:DB8:AA:BB:0:0:0:9")).toBe(key);
    expect(clientKey("[2001:db8:aa:bb::5]")).toBe(key);
    expect(clientKey("2001:db8:aa:bb::5%eth0")).toBe(key);
    expect(clientKey("2001:db8:aa:bc::1")).not.toBe(key);
    expect(clientKey("::1")).toBe("0:0:0:0::/64");
    expect(clientKey("2001:db8::")).toBe("2001:db8:0:0::/64");
    expect(clientKey("64:ff9b::192.0.2.1")).toBe("64:ff9b:0:0::/64");
  });

  it("passes through what is not an address", () => {
    expect(clientKey("unknown")).toBe("unknown");
    expect(clientKey("not:an:ip")).toBe("not:an:ip");
  });
});

describe("GET /api/dictamenes", () => {
  const dictamen = { id: "d9", verdict: "justified" } as Dictamen;

  it("returns 202 while running, the dictamen when done, 404 otherwise", async () => {
    const states = new Map<string, Awaited<ReturnType<VerifyClaimPort["status"]>>>([
      ["r", { state: "running" }],
      ["d", { state: "done", dictamen }],
    ]);
    const app = createHttpApp({
      ...ROOMY,
      verify: fakePort({ status: async (id) => states.get(id) ?? null }),
    });
    const running = await app.request("/api/dictamenes/r");
    expect([running.status, await running.json()]).toEqual([202, { status: "running" }]);
    const done = await app.request("/api/dictamenes/d");
    expect([done.status, await done.json()]).toEqual([200, dictamen]);
    expect((await app.request("/api/dictamenes/zzz")).status).toBe(404);
  });

  it("slows down guessing ids: unknown ids are limited per client, known ones are not counted", async () => {
    const dictamenOk = { id: "known", verdict: "justified" } as Dictamen;
    const app = createHttpApp({
      ...ROOMY,
      missLimit: { max: 2, windowMs: 60_000 },
      verify: fakePort({
        status: async (id) => (id === "known" ? { state: "done", dictamen: dictamenOk } : null),
      }),
      clientIp: (c) => c.req.header("x-ip") ?? "?",
    });
    const get = (id: string, ip = "a") => app.request(`/api/dictamenes/${id}`, { headers: { "x-ip": ip } });
    expect((await get("known")).status).toBe(200);
    expect((await get("nope1")).status).toBe(404);
    expect((await get("known")).status).toBe(200);
    expect((await get("nope2")).status).toBe(404);
    const limited = await get("nope3");
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await get("known")).status).toBe(429);
    expect((await get("nope4", "b")).status).toBe(404);
  });

  it("does not list other readers' dictámenes", async () => {
    const app = realApp();
    expect((await post(app, "El paro en España supera el 10 %")).status).toBe(202);
    for (const path of ["/api/dictamenes", "/api/dictamenes?limit=20", "/api/dictamenes/"]) {
      const res = await app.request(path);
      expect([path, res.status]).toEqual([path, 404]);
    }
  });
});

describe("health and unknown API routes", () => {
  it("serves health and a JSON 404 under /api", async () => {
    const app = realApp();
    expect(await (await app.request("/api/health")).json()).toEqual({ status: "ok" });
    const missing = await app.request("/api/nope");
    expect([missing.status, await missing.json()]).toEqual([404, { error: "No encontrado." }]);
  });

  it("says who reads the reader's text, for the notice page", async () => {
    expect(await (await realApp().request("/api/provider")).json()).toEqual({ kind: "unknown" });
    const app = realApp({ provider: { kind: "other", host: "api.example.com" } });
    expect(await (await app.request("/api/provider")).json()).toEqual({
      kind: "other",
      host: "api.example.com",
    });
  });

  it("sets security headers and a strict CSP", async () => {
    const res = await realApp().request("/api/health");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    // A localhost app sends no HSTS: it would pin localhost, every port, to HTTPS.
    expect(res.headers.get("strict-transport-security")).toBeNull();
    // The reader uses no device API; only the copy-link button writes to the clipboard.
    const permissions = (res.headers.get("permissions-policy") ?? "").split(",").map((d) => d.trim());
    expect(permissions).toEqual(
      expect.arrayContaining([
        "camera=()",
        "microphone=()",
        "geolocation=()",
        "payment=()",
        "clipboard-write=(self)",
      ]),
    );
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp.split(";").map((d) => d.trim())).toEqual(
      expect.arrayContaining([
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "font-src 'self'",
        "img-src 'self' data:",
        "connect-src 'self'",
        "frame-ancestors 'none'",
        "object-src 'none'",
        "base-uri 'self'",
      ]),
    );
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");
  });

  it("the web page needs no inline code, so the CSP does not break it", () => {
    const html = readFileSync(new URL("../../../../web/index.html", import.meta.url), "utf8");
    const inlineScripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter(
      ([, attrs, body]) => !/\bsrc=/.test(attrs ?? "") || (body ?? "").trim() !== "",
    );
    expect(inlineScripts).toEqual([]);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/<style\b|\sstyle\s*=/i);
    // It loads nothing from another origin: fonts are self-hosted, so the policy can stay 'self'.
    const origins = new Set([...html.matchAll(/https:\/\/[a-z.]+/g)].map((m) => m[0]));
    expect([...origins]).toEqual([]);
  });
});

describe("static web app", () => {
  const root = mkdtempSync(join(tmpdir(), "jovellanos-web-"));
  mkdirSync(join(root, "assets"));
  writeFileSync(join(root, "index.html"), "<!doctype html><title>J</title>");
  writeFileSync(join(root, "assets", "app-abc.js"), "console.log(1)");
  writeFileSync(join(root, "favicon.svg"), "<svg/>");
  const app = realApp({ webRoot: root });

  it("serves index.html for / and for SPA routes", async () => {
    // An address with a malformed escape is still an SPA route: the page itself says it does not exist.
    for (const path of ["/", "/d/abc123", "/d/%E0%A4%A"]) {
      const res = await app.request(path);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      expect(await res.text()).toContain("<title>J</title>");
      // The page itself is never cached for long: after an update it must load the new assets.
      expect(res.headers.get("cache-control")).toBe("no-cache");
    }
  });

  it("revalidates files whose names carry no hash", async () => {
    const res = await app.request("/favicon.svg");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-cache");
  });

  it("serves hashed assets as immutable and 404s unknown files", async () => {
    const res = await app.request("/assets/app-abc.js");
    expect(res.headers.get("content-type")).toContain("javascript");
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect((await app.request("/assets/missing.js")).status).toBe(404);
  });

  it("blocks path traversal", async () => {
    expect((await app.request("/..%2f..%2f..%2fetc%2fpasswd")).status).toBe(404);
  });

  it("keeps the API reachable", async () => {
    expect((await app.request("/api/health")).status).toBe(200);
  });
});

describe("RateLimiter", () => {
  it("does not count rejected hits and frees the window", () => {
    let t = 0;
    const l = new RateLimiter(1, 1000, () => t);
    expect(l.hit("a")).toEqual({ ok: true });
    expect(l.hit("a")).toEqual({ ok: false, retryAfterSeconds: 1 });
    t = 1001;
    expect(l.hit("a")).toEqual({ ok: true });
  });

  it("refunds the latest slot, not the oldest one", () => {
    let t = 0;
    const l = new RateLimiter(2, 1000, () => t);
    l.hit("a");
    t = 500;
    l.hit("a"); // this request did no work: its slot is given back
    l.refund("a");
    t = 600;
    expect(l.hit("a")).toEqual({ ok: true });
    // The hit at t=0 leaves the window at t=1000; the refunded one (t=500) would still hold it.
    t = 1001;
    expect(l.hit("a")).toEqual({ ok: true });
    l.refund("nobody"); // an unknown key is a no-op
  });

  it("forgets clients whose window has passed once it tracks more than 10 000", () => {
    let t = 0;
    const l = new RateLimiter(1, 1000, () => t);
    l.hit("old");
    t = 2000;
    for (let i = 0; i < 10_001; i++) l.hit(`k${i}`);
    // "old" was pruned: a fresh window, not a stale entry kept in memory.
    expect((l as unknown as { hits: Map<string, number[]> }).hits.has("old")).toBe(false);
    expect(l.hit("old")).toEqual({ ok: true });
  });
});

describe("the running-slot safety valve", () => {
  afterEach(() => vi.useRealTimers());

  it("frees a client's slot after 10 minutes if its run never reports an end", async () => {
    vi.useFakeTimers();
    let n = 0;
    const app = createHttpApp({
      ...ROOMY,
      concurrency: { perClient: 1, perPrefix: 10 },
      // A run whose final event is lost: subscribe never reports an end.
      verify: fakePort({ start: async () => ({ id: `r${++n}` }), subscribe: () => () => {} }),
      clientIp: () => "203.0.113.5",
    });
    expect((await post(app, "El paro baja siempre")).status).toBe(202);
    expect((await post(app, "El paro baja siempre")).status).toBe(429);
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect((await post(app, "El paro baja siempre")).status).toBe(429);
    await vi.advanceTimersByTimeAsync(60_001);
    expect((await post(app, "El paro baja siempre")).status).toBe(202);
  });
});
