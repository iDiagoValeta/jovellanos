/** The conversation routes of the HTTP adapter over the real use cases and the offline demo. */
import { describe, expect, it } from "vitest";
import { Converse } from "../../../application/converse.js";
import type { ConversationPort, ProgressEvent, TurnEvent } from "../../../application/ports/index.js";
import { VerifyClaim } from "../../../application/verify-claim.js";
import type { Dictamen } from "../../../domain/dictamen.js";
import {
  FixedClock,
  MemoryDictamenRepository,
  MemoryThreadRepository,
  OfflineDemoLedger,
  OfflineDemoModel,
  OfflineDemoToolboxFactory,
  SequentialIdGenerator,
} from "../../driven/memory/index.js";
import { createHttpApp, type HttpAppOptions } from "./app.js";

const ROOMY = {
  dailyLimit: { perClient: 1000, perPrefix: 1000 },
  concurrency: { perClient: 1000, perPrefix: 1000 },
} as const;

function setup(extra: Partial<HttpAppOptions> = {}, delayMs = 0) {
  const model = new OfflineDemoModel(delayMs);
  const verify = new VerifyClaim({
    model,
    toolboxes: new OfflineDemoToolboxFactory(delayMs),
    ledger: new OfflineDemoLedger(),
    repository: new MemoryDictamenRepository(),
    clock: new FixedClock(),
    ids: new SequentialIdGenerator(),
    maxSteps: 10,
  });
  const converse = new Converse({
    model,
    verify,
    threads: new MemoryThreadRepository(),
    clock: new FixedClock(),
    ids: new SequentialIdGenerator("t"),
  });
  const app = createHttpApp({ ...ROOMY, verify, converse, ...extra });
  return { app, verify, converse };
}

const json = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});

const parse = <E>(text: string): E[] => {
  expect(text).not.toMatch(/^event:/m);
  return text
    .split("\n")
    .filter((l) => l.startsWith("data: "))
    .map((l) => JSON.parse(l.slice(6)) as E);
};

type App = ReturnType<typeof setup>["app"];

/** A published dictamen. */
async function published(app: App, headers: Record<string, string> = {}): Promise<string> {
  const res = await app.request(
    "/api/dictamenes",
    json({ claim: "El paro ha bajado del 10 % este año" }, headers),
  );
  const { id } = (await res.json()) as { id: string };
  const evs = parse<ProgressEvent>(await (await app.request(`/api/dictamenes/${id}/events`)).text());
  expect(evs.at(-1)?.type).toBe("final");
  return id;
}

async function open(app: App, dictamenId: string, headers: Record<string, string> = {}) {
  return app.request("/api/threads", json({ dictamenId }, headers));
}

/** A thread continuing a fresh published dictamen. */
async function verified(app: App, headers: Record<string, string> = {}): Promise<string> {
  const res = await open(app, await published(app, headers), headers);
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

async function say(app: App, thread: string, text: string, headers: Record<string, string> = {}) {
  return app.request(`/api/threads/${thread}/messages`, json({ text }, headers));
}

async function turnEvents(app: App, thread: string, turnId: string): Promise<TurnEvent[]> {
  return parse<TurnEvent>(await (await app.request(`/api/threads/${thread}/turns/${turnId}/events`)).text());
}

describe("POST /api/threads/:id/messages", () => {
  it("answers a discuss follow-up over the thread's figures, streamed and replayed", async () => {
    const { app } = setup();
    const thread = await verified(app);
    const res = await say(app, thread, "¿Eso significa que se vive mejor?");
    expect(res.status).toBe(202);
    const { turnId } = (await res.json()) as { turnId: string };
    const evs = await turnEvents(app, thread, turnId);
    expect(evs.map((e) => e.type)).toEqual(["started", "classified", "checking", "final"]);
    const final = evs.at(-1);
    expect(final?.type === "final" && final.turn).toMatchObject({
      intent: "discuss",
      threadId: thread,
      seq: 1,
    });
    expect(final?.type === "final" && final.turn.reply).toContain(
      "10,18 % en el tercer trimestre de 2026 [c1]",
    );
    // Every connection replays the turn from the start.
    expect(await turnEvents(app, thread, turnId)).toEqual(evs);

    const view = (await (await app.request(`/api/threads/${thread}`)).json()) as {
      id: string;
      dictamenId: string;
      root: Dictamen;
      turns: { intent: string }[];
      pending: unknown;
    };
    expect(view.id).toBe(thread);
    expect(view.root.id).toBe(view.dictamenId);
    expect(view.dictamenId).not.toBe(thread);
    expect(view.turns.map((t) => t.intent)).toEqual(["discuss"]);
    expect(view.pending).toBeNull();
  });

  it("settles a follow-up that needs new data with a new dictamen in the same thread", async () => {
    const { app } = setup();
    const thread = await verified(app);
    const { turnId } = (await (await say(app, thread, "¿Y en Andalucía?")).json()) as { turnId: string };
    const final = (await turnEvents(app, thread, turnId)).at(-1);
    const dictamenId = final?.type === "final" ? final.turn.dictamenId : undefined;
    expect(final?.type === "final" && final.turn.claim).toBe(
      "El paro en Andalucía ha bajado del 10 % este año",
    );
    expect(dictamenId).toBeTruthy();
    // While it runs, the thread takes no other message.
    expect((await say(app, thread, "¿Por qué?")).status).toBe(409);
    const evs = parse<ProgressEvent>(
      await (await app.request(`/api/dictamenes/${dictamenId}/events`)).text(),
    );
    expect(evs.at(-1)?.type).toBe("final");
    const view = (await (await app.request(`/api/threads/${thread}`)).json()) as {
      turns: { dictamenState?: string; dictamen?: Dictamen }[];
    };
    expect(view.turns[0]?.dictamenState).toBe("done");
    expect(view.turns[0]?.dictamen?.claim).toBe("El paro en Andalucía ha bajado del 10 % este año");
    // The thread goes on after it.
    expect((await say(app, thread, "¿Por qué?")).status).toBe(202);
  });

  it("validates the request like a claim", async () => {
    const { app } = setup();
    const thread = await verified(app);
    for (const text of ["¿y", "x".repeat(501), 42, undefined]) {
      const res = await say(app, thread, text as string);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe(
        "El mensaje debe tener entre 3 y 500 caracteres.",
      );
    }
    expect(
      (await app.request(`/api/threads/${thread}/messages`, { method: "POST", body: "{}" })).status,
    ).toBe(415);
    const notJson = await app.request(`/api/threads/${thread}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "nope",
    });
    expect(notJson.status).toBe(400);
    expect((await say(app, thread, "a".repeat(10_000))).status).toBe(413);
  });

  it("answers 404 for a thread that does not exist, counted against the guessing limit", async () => {
    const { app } = setup({ missLimit: { max: 2, windowMs: 60_000 }, clientIp: () => "x" });
    expect((await say(app, "nope", "¿Por qué?")).status).toBe(404);
    expect((await say(app, "a.b", "¿Por qué?")).status).toBe(404);
    expect((await say(app, "nope2", "¿Por qué?")).status).toBe(429);
  });

  it("never posts into the dictamen itself: its id is not a thread", async () => {
    const { app } = setup();
    const dictamenId = await published(app);
    expect((await say(app, dictamenId, "Spam de un desconocido")).status).toBe(404);
  });

  it("keeps two readers of the same dictamen in threads of their own", async () => {
    const { app } = setup();
    const dictamenId = await published(app);
    const mine = ((await (await open(app, dictamenId)).json()) as { id: string }).id;
    const theirs = ((await (await open(app, dictamenId)).json()) as { id: string }).id;
    expect(mine).not.toBe(theirs);
    const { turnId } = (await (await say(app, theirs, "Dame una receta de paella")).json()) as {
      turnId: string;
    };
    await turnEvents(app, theirs, turnId);
    const view = (await (await app.request(`/api/threads/${mine}`)).json()) as { turns: unknown[] };
    expect(view.turns).toEqual([]);
  });

  it("caps messages per client per day, so a loop cannot drain the spend", async () => {
    const { app } = setup({ messagesPerDay: 2, clientIp: () => "loop" });
    const thread = await verified(app); // opening the thread is one of them
    const { turnId } = (await (await say(app, thread, "¿Se vive mejor?")).json()) as { turnId: string };
    await turnEvents(app, thread, turnId);
    const refused = await say(app, thread, "¿Se vive peor?");
    expect(refused.status).toBe(429);
    expect(((await refused.json()) as { error: string }).error).toMatch(/máximo de mensajes diarios/);
  });

  it("counts a turn as the client's running work, and a verify turn until its dictamen ends", async () => {
    // A slow demo, so the verification is still running when the turn ends.
    const { app } = setup({ concurrency: { perClient: 1, perPrefix: 10 }, clientIp: () => "1.2.3.4" }, 10);
    const thread = await verified(app);
    const { turnId } = (await (await say(app, thread, "¿Y en Andalucía?")).json()) as { turnId: string };
    // Running: no new verification and no message of another thread from this client.
    expect((await app.request("/api/dictamenes", json({ claim: "El IPC sube este año" }))).status).toBe(429);
    const final = (await turnEvents(app, thread, turnId)).at(-1);
    expect((await app.request("/api/dictamenes", json({ claim: "El IPC sube este año" }))).status).toBe(429);
    const dictamenId = final?.type === "final" ? final.turn.dictamenId : "";
    await (await app.request(`/api/dictamenes/${dictamenId}/events`)).text();
    expect((await app.request("/api/dictamenes", json({ claim: "El IPC sube este año" }))).status).toBe(202);
  });

  it("limits messages per client, and a refused message spends nothing", async () => {
    let t = 0;
    const { app } = setup({ messageLimit: { max: 2, windowMs: 60_000 }, now: () => t, clientIp: () => "a" });
    const thread = await verified(app);
    for (let i = 0; i < 2; i++) {
      const { turnId } = (await (await say(app, thread, "¿Se vive mejor?")).json()) as { turnId: string };
      await turnEvents(app, thread, turnId);
    }
    const refused = await say(app, thread, "¿Se vive mejor?");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("60");
    t = 60_000;
    expect((await say(app, thread, "¿Se vive mejor?")).status).toBe(202);
  });

  it("charges a verify turn to the client's daily verifications, and refuses past them", async () => {
    const { app } = setup({ dailyLimit: { perClient: 1, perPrefix: 1000 }, clientIp: () => "9.9.9.9" });
    const thread = await verified(app);
    const { turnId } = (await (await say(app, thread, "¿Y en Andalucía?")).json()) as { turnId: string };
    expect((await turnEvents(app, thread, turnId)).at(-1)).toMatchObject({
      type: "error",
      message:
        "Has llegado al máximo de verificaciones diarias desde tu conexión. Vuelve a intentarlo más tarde.",
    });
    // A discuss turn is not a verification.
    const discuss = (await (await say(app, thread, "¿Se vive mejor?")).json()) as { turnId: string };
    expect((await turnEvents(app, thread, discuss.turnId)).at(-1)?.type).toBe("final");
  });

  it("maps the use case's refusals", async () => {
    const refusing = (error: Error): ConversationPort => ({
      open: async () => ({ threadId: "x" }),
      post: async () => {
        throw error;
      },
      subscribe: () => () => {},
      threadOf: () => undefined,
      thread: async () => null,
    });
    const { verify } = setup();
    const { BudgetExhaustedError } = await import("../../../application/daily-budget.js");
    const { ThreadFullError, InvalidMessageError } = await import("../../../application/converse.js");
    const { TooManyRunsError } = await import("../../../application/verify-claim.js");
    const cases: [Error, number][] = [
      [new ThreadFullError("x"), 409],
      [new InvalidMessageError("x"), 400],
      [new BudgetExhaustedError("spend", 120), 429],
      [new TooManyRunsError("x"), 503],
      [new Error("secret"), 500],
    ];
    for (const [error, status] of cases) {
      const app = createHttpApp({ ...ROOMY, verify, converse: refusing(error), log: () => {} });
      const res = await say(app, "d1", "¿Por qué?");
      expect(res.status).toBe(status);
      expect(JSON.stringify(await res.json())).not.toContain("secret");
    }
  });
});

describe("POST /api/threads", () => {
  it("opens a thread for a published dictamen and refuses one still running, unknown or malformed", async () => {
    const { app } = setup({ missLimit: { max: 2, windowMs: 60_000 }, clientIp: () => "y" });
    const res = await app.request("/api/dictamenes", json({ claim: "El paro ha bajado del 10 % este año" }));
    const { id } = (await res.json()) as { id: string };
    const busy = await open(app, id);
    expect(busy.status).toBe(409);
    expect(((await busy.json()) as { error: string }).error).toMatch(/aún no ha terminado/);
    await (await app.request(`/api/dictamenes/${id}/events`)).text();
    expect((await open(app, id)).status).toBe(201);
    expect((await open(app, "a.b")).status).toBe(400);
    expect((await app.request("/api/threads", { method: "POST", body: "{}" })).status).toBe(415);
    const notJson = await app.request("/api/threads", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "nope",
    });
    expect(notJson.status).toBe(400);
    expect((await open(app, "nope1")).status).toBe(404);
    expect((await open(app, "nope2")).status).toBe(404);
    expect((await open(app, "nope3")).status).toBe(429);
  });
});

describe("GET /api/threads/:id", () => {
  it("is 404 for an unknown or malformed id", async () => {
    const { app } = setup();
    expect((await app.request("/api/threads/nope")).status).toBe(404);
    expect((await app.request("/api/threads/a.b")).status).toBe(404);
  });

  it("counts unknown thread ids against the same guessing limit", async () => {
    const { app } = setup({ missLimit: { max: 2, windowMs: 60_000 }, clientIp: () => "x" });
    expect((await app.request("/api/threads/a1")).status).toBe(404);
    expect((await app.request("/api/threads/a2")).status).toBe(404);
    expect((await app.request("/api/threads/a3")).status).toBe(429);
  });
});

describe("GET /api/threads/:id/turns/:turnId/events", () => {
  it("refuses a turn of another thread and answers an unknown turn with one error event", async () => {
    const { app } = setup();
    const thread = await verified(app);
    const { turnId } = (await (await say(app, thread, "¿Se vive mejor?")).json()) as { turnId: string };
    await turnEvents(app, thread, turnId);
    expect((await app.request(`/api/threads/other/turns/${turnId}/events`)).status).toBe(404);
    expect(await turnEvents(app, thread, "nope")).toEqual([
      expect.objectContaining({ type: "error", id: "nope" }),
    ]);
  });

  it("is not served without the conversation use case", async () => {
    const { verify } = setup();
    const app = createHttpApp({ ...ROOMY, verify });
    expect((await app.request("/api/threads/d1")).status).toBe(404);
    expect((await say(app, "d1", "¿Por qué?")).status).toBe(404);
  });
});
