/**
 * End to end over a real socket: the real composition (offline wiring, SQLite file) behind the
 * real HTTP adapter on a random port, driven by a real HTTP client. Asserts what a reader gets,
 * not the shape of the JSON.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ProgressEvent } from "../src/application/ports/index.js";
import { loadConfig } from "../src/composition/config.js";
import { createServer } from "../src/composition/server.js";
import type { Dictamen } from "../src/domain/dictamen.js";
import { mcpObservations } from "./support/ine-fixtures.js";

const { t3, t2 } = mcpObservations(); // what INE really published, recorded from the real MCP server

interface Running {
  readonly url: string;
  /** Verifications the daily budget has counted so far. */
  readonly started: () => number;
  readonly close: () => Promise<void>;
}

const workdir = mkdtempSync(join(tmpdir(), "jovellanos-e2e-"));
const webRoot = join(workdir, "web");
mkdirSync(join(webRoot, "assets"), { recursive: true });
writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>Jovellanos</title><main id=app></main>");
writeFileSync(join(webRoot, "assets", "app.js"), "console.log(1)");

/**
 * createServer, exactly as main() wires it from the environment, on a random port without main()'s
 * process hooks. Limits come from `env`, so dropping their wiring fails these tests.
 */
async function start(
  databasePath: string,
  env: Record<string, string> = {},
  rateLimit?: { max: number; windowMs: number },
): Promise<Running> {
  const config = loadConfig({ JOVELLANOS_OFFLINE: "1", DATABASE_PATH: databasePath, ...env });
  const running = await createServer(config, { webRoot, log: () => {}, ...(rateLimit ? { rateLimit } : {}) });
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const s = serve({ fetch: running.app.fetch, port: 0, hostname: "127.0.0.1" }, () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    started: () => running.budget.totals().runs,
    close: async () => {
      await running.verify.shutdown(2000);
      if ("closeAllConnections" in server) server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      running.closeStores();
    },
  };
}

const postClaim = (base: string, body: string, headers: Record<string, string> = {}) =>
  fetch(`${base}/api/dictamenes`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });

/** Reads the SSE stream with a real client until the server ends it; returns every event in order. */
async function readStream(base: string, id: string): Promise<ProgressEvent[]> {
  const res = await fetch(`${base}/api/dictamenes/${id}/events`);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/event-stream");
  const out: ProgressEvent[] = [];
  const decoder = new TextDecoder();
  let buffer = "";
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let end = buffer.indexOf("\n\n");
    while (end !== -1) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      for (const line of frame.split("\n")) {
        if (line.startsWith("data: ")) out.push(JSON.parse(line.slice(6)) as ProgressEvent);
      }
      end = buffer.indexOf("\n\n");
    }
  }
  return out;
}

const db = join(workdir, "data", "e2e.db");
let app: Running;
let id: string;
let events: ProgressEvent[];
let dictamen: Dictamen;

beforeAll(async () => {
  app = await start(db);
  const res = await postClaim(
    app.url,
    JSON.stringify({ claim: "La tasa de paro en España es superior al 10 %" }),
  );
  expect(res.status).toBe(202);
  id = ((await res.json()) as { id: string }).id;
  events = await readStream(app.url, id);
  const final = events.at(-1);
  if (final?.type !== "final") throw new Error(`stream ended with ${final?.type}`);
  dictamen = final.dictamen;
}, 30_000);

afterAll(async () => {
  await app.close();
  rmSync(workdir, { recursive: true, force: true });
});

describe("one verification over HTTP", () => {
  it("streams the investigation in order and ends with the dictamen", () => {
    const types = events.map((e) => e.type);
    expect(types[0]).toBe("started");
    expect(types.at(-1)).toBe("final");
    expect(events.filter((e) => e.type === "final" || e.type === "error")).toHaveLength(1);
    // The reader watches: tools are consulted, then drafted, then every figure is notarised.
    const firstTool = types.indexOf("trail");
    const drafted = types.indexOf("drafted");
    const firstNotary = types.indexOf("notary");
    expect(firstTool).toBeGreaterThan(0);
    expect(drafted).toBeGreaterThan(firstTool);
    expect(firstNotary).toBeGreaterThan(drafted);
    expect(types.lastIndexOf("notary")).toBeLessThan(types.length - 1);
    const trail = events.flatMap((e) => (e.type === "trail" ? [e.step] : []));
    expect(trail.filter((s) => s.kind === "tool_call").length).toBeGreaterThanOrEqual(5);
    expect(trail.some((s) => s.kind === "tool_result" && s.tool === "ine_select_multiple_table_data")).toBe(
      true,
    );
    for (const e of events) expect(e.id).toBe(id);
  });

  it("has the notary confirm each citation against the raw API figure INE published", () => {
    const notary = events.flatMap((e) => (e.type === "notary" ? [e] : []));
    expect(notary.map((n) => [n.ref, n.ok])).toEqual([
      ["c1", true],
      ["c2", true],
    ]);
    expect(notary[0]?.summary).toBe(`EPA452434, 2026T3 = 10,18 ✓`);
    expect(notary[1]?.summary).toBe(`EPA452434, 2026T2 = 9,87 ✓`);
  });

  it("publishes citations whose values are the ones INE recorded, with the series for the chart", () => {
    expect(dictamen.verdict).toBe("justified");
    expect(dictamen.objections).toEqual([]);
    expect(dictamen.claim).toBe("La tasa de paro en España es superior al 10 %");
    const [c1, c2] = dictamen.citations;
    expect(c1?.observation).toMatchObject({ seriesCode: t3.seriesCode, period: t3.period, value: t3.value });
    expect(c2?.observation).toMatchObject({ seriesCode: t2.seriesCode, period: t2.period, value: t2.value });
    expect(c1?.apiUrl).toContain("DATOS_SERIE/EPA452434");
    expect(c1?.ineUrl).toBe("https://www.ine.es/jaxiT3/Tabla.htm?t=65334");
    expect(c1?.series).toHaveLength(16);
    expect(c1?.series?.at(-1)).toMatchObject({ period: t3.period, value: t3.value });
    expect(dictamen.computations.map((k) => [k.ref, k.kind, k.result])).toEqual([["k1", "difference", 0.31]]);
  });

  it("serves the same dictamen afterwards as a permalink, but never in a list of everyone's", async () => {
    const got = await fetch(`${app.url}/api/dictamenes/${id}`);
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual(JSON.parse(JSON.stringify(dictamen)));

    expect((await fetch(`${app.url}/api/dictamenes?limit=5`)).status).toBe(404);

    const page = await fetch(`${app.url}/d/${id}`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(await page.text()).toContain("<main id=app>");
  });

  it("replays the whole run to a late subscriber", async () => {
    const again = await readStream(app.url, id);
    expect(again.map((e) => e.type)).toEqual(events.map((e) => e.type));
    expect(again.at(-1)).toMatchObject({ type: "final", dictamen: { id } });
  });

  it("still answers after a restart, from the SQLite file", async () => {
    const second = await start(db);
    try {
      const got = await fetch(`${second.url}/api/dictamenes/${id}`);
      expect(got.status).toBe(200);
      expect(((await got.json()) as Dictamen).headline).toBe(dictamen.headline);
      const replay = await readStream(second.url, id);
      expect(replay).toHaveLength(1);
      expect(replay[0]).toMatchObject({ type: "final", dictamen: { id } });
    } finally {
      await second.close();
    }
  });

  it("sets a strict CSP and no framing", async () => {
    const res = await fetch(`${app.url}/api/health`);
    expect(await res.json()).toEqual({ status: "ok" });
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain("unsafe-inline");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });
});

describe("what the server refuses", () => {
  it("404 for an unknown dictamen, an unknown API route and a missing asset", async () => {
    expect((await fetch(`${app.url}/api/dictamenes/nope`)).status).toBe(404);
    expect((await fetch(`${app.url}/api/nada`)).status).toBe(404);
    expect((await fetch(`${app.url}/assets/missing.js`)).status).toBe(404);
    expect((await fetch(`${app.url}/assets/app.js`)).status).toBe(200);
  });

  it("answers the stream of an unknown id with a single error event", async () => {
    const stream = await readStream(app.url, "nope");
    expect(stream).toHaveLength(1);
    expect(stream[0]).toMatchObject({
      type: "error",
      message: "No existe ninguna verificación con ese identificador.",
    });
  });

  it("415 for a body that is not JSON", async () => {
    const res = await fetch(`${app.url}/api/dictamenes`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ claim: "El paro es alto en España" }),
    });
    expect(res.status).toBe(415);
  });

  it("413 for a body over 4 KiB, without starting anything", async () => {
    const before = app.started();
    const res = await postClaim(app.url, JSON.stringify({ claim: "x".repeat(5000) }));
    expect(res.status).toBe(413);
    expect(app.started()).toBe(before);
  });

  it("400 for a claim that is too short or not JSON", async () => {
    expect((await postClaim(app.url, JSON.stringify({ claim: "hi" }))).status).toBe(400);
    expect((await postClaim(app.url, "{not json")).status).toBe(400);
  });

  it("429 with Retry-After once a client spends its verifications", async () => {
    const limited = await start(join(workdir, "limited.db"), {}, { max: 2, windowMs: 60_000 });
    try {
      const claim = JSON.stringify({ claim: "El paro en España supera el 10 %" });
      // One verification at a time per client: wait for each to end before the next.
      for (let i = 0; i < 2; i++) {
        const res = await postClaim(limited.url, claim);
        expect(res.status).toBe(202);
        await readStream(limited.url, ((await res.json()) as { id: string }).id);
      }
      const third = await postClaim(limited.url, claim);
      expect(third.status).toBe(429);
      expect(Number(third.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(await third.json()).toMatchObject({ error: expect.stringContaining("Demasiadas") });
    } finally {
      await limited.close();
    }
  }, 30_000);

  it("behind one trusted proxy, counts the daily quota by the address the proxy saw, not a spoofed one", async () => {
    const behindProxy = await start(join(workdir, "proxied.db"), {
      TRUSTED_PROXY_HOPS: "1",
      MAX_RUNS_PER_IP_PER_DAY: "1",
    });
    try {
      const claim = JSON.stringify({ claim: "El paro en España supera el 10 %" });
      // The proxy appends the address it saw; whatever the client sent sits to its left.
      const via = (forwardedFor: string) =>
        postClaim(behindProxy.url, claim, { "x-forwarded-for": forwardedFor });
      const settle = async (res: Response) =>
        readStream(behindProxy.url, ((await res.json()) as { id: string }).id);
      const first = await via("6.6.6.6, 198.51.100.7");
      expect(first.status).toBe(202);
      await settle(first);
      const spoofed = await via("7.7.7.7, 198.51.100.7");
      expect(spoofed.status).toBe(429);
      expect(Number(spoofed.headers.get("retry-after"))).toBeGreaterThan(23 * 3600);
      expect(await spoofed.json()).toMatchObject({ error: expect.stringContaining("diarias") });
      expect((await via("198.51.100.8")).status).toBe(202);
      // Rotating addresses inside one IPv6 /64 does not buy more verifications.
      const v6 = await via("2001:db8:1:2::1");
      expect(v6.status).toBe(202);
      await settle(v6);
      expect((await via("2001:db8:1:2::2")).status).toBe(429);
    } finally {
      await behindProxy.close();
    }
  }, 30_000);

  it("answers only on loopback host names and refuses cross-site writes (DNS rebinding, CSRF)", async () => {
    const config = loadConfig({ JOVELLANOS_OFFLINE: "1", ALLOWED_HOSTS: "jovellanos.lan" });
    const { app, verify, closeStores } = await createServer(config, { webRoot, log: () => {} });
    const claim = JSON.stringify({ claim: "El paro en España supera el 10 %" });
    const post = (headers: Record<string, string>) =>
      app.request("/api/dictamenes", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: claim,
      });
    try {
      // A rebound name reaches the socket but not the app, for reads and writes alike.
      expect((await app.request("/api/health", { headers: { host: "evil.example:8787" } })).status).toBe(421);
      expect((await post({ host: "evil.example:8787", origin: "http://evil.example:8787" })).status).toBe(
        421,
      );
      expect((await app.request("/", { headers: { host: "localhost:9000" } })).status).toBe(200);
      expect((await app.request("/api/health", { headers: { host: "[::1]:8787" } })).status).toBe(200);
      expect((await app.request("/api/health", { headers: { host: "jovellanos.lan" } })).status).toBe(200);
      // A page on another origin cannot start a verification, even with a JSON body.
      expect((await post({ host: "localhost:8787", origin: "https://evil.example" })).status).toBe(403);
      expect((await post({ host: "localhost:8787", "sec-fetch-site": "cross-site" })).status).toBe(403);
      expect((await post({ host: "localhost:8787", "sec-fetch-site": "same-site" })).status).toBe(403);
      // The app's own page, and clients that are not browsers, can.
      const own = await post({
        host: "localhost:8787",
        origin: "http://localhost:8787",
        "sec-fetch-site": "same-origin",
      });
      expect(own.status).toBe(202);
      // The conversation routes are guarded the same way: no thread opened or message posted from
      // another site, and no thread read under a rebound name.
      const write = (path: string, body: unknown, headers: Record<string, string>) =>
        app.request(path, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify(body),
        });
      const evil = { host: "localhost:8787", origin: "https://evil.example" };
      expect((await write("/api/threads", { dictamenId: "x" }, evil)).status).toBe(403);
      expect((await write("/api/threads/x/messages", { text: "¿Por qué?" }, evil)).status).toBe(403);
      expect(
        (
          await write(
            "/api/threads/x/messages",
            { text: "¿Por qué?" },
            { host: "localhost:8787", "sec-fetch-site": "cross-site" },
          )
        ).status,
      ).toBe(403);
      expect((await app.request("/api/threads/x", { headers: { host: "evil.example:8787" } })).status).toBe(
        421,
      );
      await verify.shutdown(2000);
    } finally {
      closeStores();
    }
  });

  it("caps one network prefix at its share of the day: /24 for IPv4, /48 for IPv6", async () => {
    const server = await start(join(workdir, "prefix.db"), {
      TRUSTED_PROXY_HOPS: "1",
      MAX_RUNS_PER_PREFIX_PER_DAY: "2", // opt-in: a shared server sets it
    });
    try {
      const claim = JSON.stringify({ claim: "El paro en España supera el 10 %" });
      const via = (ip: string) => postClaim(server.url, claim, { "x-forwarded-for": ip });
      expect((await via("203.0.113.1")).status).toBe(202);
      expect((await via("203.0.113.2")).status).toBe(202);
      const v4 = await via("203.0.113.3");
      expect(v4.status).toBe(429);
      expect(await v4.json()).toMatchObject({ error: expect.stringContaining("desde tu red") });
      expect((await via("2001:db8:7:1::1")).status).toBe(202);
      expect((await via("2001:db8:7:2::1")).status).toBe(202);
      expect((await via("2001:db8:7:3::1")).status).toBe(429);
    } finally {
      await server.close();
    }
  }, 30_000);

  it("keeps the global daily count across a restart, from the SQLite file", async () => {
    const path = join(workdir, "budget.db");
    const env = { TRUSTED_PROXY_HOPS: "1", MAX_RUNS_PER_DAY: "1" };
    const claim = JSON.stringify({ claim: "El paro en España supera el 10 %" });
    const first = await start(path, env);
    try {
      expect((await postClaim(first.url, claim, { "x-forwarded-for": "198.51.100.1" })).status).toBe(202);
    } finally {
      await first.close();
    }
    const second = await start(path, env);
    try {
      const refused = await postClaim(second.url, claim, { "x-forwarded-for": "192.0.2.1" });
      expect(refused.status).toBe(429);
      expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(22 * 3600);
      expect(await refused.json()).toMatchObject({
        error: "Jovellanos ha llegado a su límite diario de verificaciones. Vuelve a intentarlo más tarde.",
      });
    } finally {
      await second.close();
    }
  });

  it("stops a verification at its token cap and says so", async () => {
    // The offline demo reports 4 150 tokens per model request; the cap allows two requests.
    const capped = await start(join(workdir, "tokens.db"), { MAX_TOKENS_PER_RUN: "9000" });
    try {
      const res = await postClaim(capped.url, JSON.stringify({ claim: "El paro en España supera el 10 %" }));
      const { id } = (await res.json()) as { id: string };
      const events = await readStream(capped.url, id);
      const message =
        "Esta verificación ha llegado al límite de uso del modelo y se ha detenido sin veredicto. Vuelve a intentarlo: cada investigación sigue su propio camino. Si se repite, escribe la afirmación de forma más concreta, con un periodo o un indicador.";
      expect(events.at(-1)).toMatchObject({ type: "error", message });
      // Reopening its link says it did not finish and why, not that it never existed.
      const reread = await fetch(`${capped.url}/api/dictamenes/${id}`);
      expect(reread.status).toBe(410);
      expect(await reread.json()).toEqual({
        status: "failed",
        claim: "El paro en España supera el 10 %",
        error: message,
      });
    } finally {
      await capped.close();
    }
  }, 30_000);
});
