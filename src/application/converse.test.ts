import { describe, expect, it, vi } from "vitest";
import { mcpObservations } from "../../test/support/ine-fixtures.js";
import {
  FixedClock,
  MemoryLogger,
  MemoryThreadRepository,
  MemoryUsageStore,
  ScriptedReasoningModel,
  type ScriptedTurn,
  SequentialIdGenerator,
} from "../adapters/driven/memory/index.js";
import type { Citation, Dictamen, Observation } from "../domain/dictamen.js";
import { type Turn, threadFigures } from "../domain/thread.js";
import {
  Converse,
  DictamenNotFoundError,
  digest,
  InvalidMessageError,
  MAX_KEPT_TURNS,
  MAX_TURNS,
  plainReply,
  spanish,
  ThreadFullError,
  ThreadNotFoundError,
} from "./converse.js";
import { BudgetExhaustedError, DailyBudget } from "./daily-budget.js";
import type { ProgressEvent, TurnEvent, VerificationAdmission, VerifyClaimPort } from "./ports/index.js";
import {
  CLASSIFY_PROMPT,
  DISCUSS_FIGURE_FREE_PROMPT,
  DISCUSS_PROMPT,
  NO_RULING_REPLY,
  noRulingNotice,
  OUT_OF_SCOPE_REPLY,
  UNGROUNDED_REPLY,
} from "./prompts.js";
import { InvalidClaimError, TooManyRunsError } from "./verify-claim.js";

const { t3, t2 } = mcpObservations(); // EPA452434: 10.18 (2026T3), 9.87 (2026T2)

const cite = (ref: string, observation: Observation): Citation => ({
  ref,
  observation,
  apiUrl: `https://servicios.ine.es/x/${ref}`,
  ineUrl: "https://www.ine.es/t",
  note: "",
});

const dictamen = (id: string, over: Partial<Dictamen> = {}): Dictamen => ({
  id,
  claim: "El paro ha bajado del 10 % este año",
  verdict: "unjustified",
  headline: "El paro está en el 10,18 %",
  reasoning: "La tasa fue 10,18 [c1].",
  citations: [cite("c1", t3), cite("c2", t2)],
  computations: [
    { ref: "k1", kind: "difference", inputs: ["c2", "c1"], result: 0.31, label: "Variación trimestral" },
  ],
  caveats: ["Dato provisional."],
  trail: [],
  objections: [],
  model: "m",
  createdAt: "2026-11-28T10:00:00.000Z",
  durationMs: 1,
  ...over,
});

/** A VerifyClaimPort over a map of dictámenes; `start` registers a running one. */
class FakeVerify implements VerifyClaimPort {
  readonly started: string[] = [];
  readonly saved = new Map<string, Dictamen | "running">();
  failStart: Error | undefined;
  private n = 0;

  constructor(...dictamenes: Dictamen[]) {
    for (const d of dictamenes) this.saved.set(d.id, d);
  }

  async start(claim: string) {
    if (this.failStart) throw this.failStart;
    this.started.push(claim);
    const id = `v${++this.n}`;
    this.saved.set(id, "running");
    return { id };
  }

  finish(d: Dictamen) {
    this.saved.set(d.id, d);
  }

  subscribe(_id: string, _listener: (event: ProgressEvent) => void) {
    return () => {};
  }

  async status(id: string) {
    const s = this.saved.get(id);
    if (s === undefined) return null;
    return s === "running" ? ({ state: "running" } as const) : ({ state: "done", dictamen: s } as const);
  }
}

const classify = (intent: string, claim = "", multiple = false) => ({
  content: JSON.stringify({ intent, claim, multiple }),
});

const GROUNDED =
  "La tasa de paro fue del 10,18 % [c1], frente al 9,87 % [c2]: 0,31 puntos más [k1].\n\nEso no basta para saber si se vive mejor: faltan los salarios reales y los precios. El INE no mide directamente «vivir mejor».";

function setup(
  script: ScriptedTurn[],
  opts: {
    verify?: FakeVerify;
    threads?: MemoryThreadRepository;
    timeoutMs?: number;
    maxConcurrent?: number;
    maxTokensPerTurn?: number;
    budget?: DailyBudget;
  } = {},
) {
  const model = new ScriptedReasoningModel(script);
  const verify = opts.verify ?? new FakeVerify(dictamen("d1"));
  const threads = opts.threads ?? new MemoryThreadRepository();
  // The memory double stores synchronously: thread "th" continues dictamen d1 from the start.
  if (!opts.threads)
    void threads.create({ id: "th", dictamenId: "d1", createdAt: "2026-11-28T10:00:00.000Z" });
  const logger = new MemoryLogger();
  const app = new Converse({
    model,
    verify,
    threads,
    clock: new FixedClock(),
    ids: new SequentialIdGenerator("t"),
    logger,
    ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    ...(opts.maxConcurrent ? { maxConcurrent: opts.maxConcurrent } : {}),
    ...(opts.maxTokensPerTurn ? { maxTokensPerTurn: opts.maxTokensPerTurn } : {}),
    ...(opts.budget ? { budget: opts.budget } : {}),
  });
  return { app, model, verify, threads, logger };
}

function collect(app: Converse, id: string): Promise<TurnEvent[]> {
  return new Promise((resolve) => {
    const events: TurnEvent[] = [];
    app.subscribe(id, (e) => {
      events.push(e);
      if (e.type === "final" || e.type === "error") resolve(events);
    });
  });
}

async function ask(app: Converse, text: string, admit?: VerificationAdmission, thread = "th") {
  const { turnId } = await app.post(thread, text, admit ? { admit } : {});
  const events = await collect(app, turnId);
  const last = events.at(-1);
  return { turnId, events, turn: last?.type === "final" ? last.turn : undefined, last };
}

describe("Converse: discuss", () => {
  it("answers over the thread's verified figures, with no tools, and stores the turn", async () => {
    const { app, model, threads } = setup([classify("discuss"), { content: GROUNDED }]);
    const { events, turn } = await ask(app, "  ¿Eso significa que se vive mejor?  ");
    expect(events.map((e) => e.type)).toEqual(["started", "classified", "checking", "final"]);
    expect(events[2]).toMatchObject({ ok: true });
    expect(turn).toMatchObject({
      threadId: "th",
      seq: 1,
      question: "¿Eso significa que se vive mejor?",
      intent: "discuss",
      reply: GROUNDED,
      model: "scripted-model",
    });
    expect(turn?.sources?.map((s) => [s.ref, s.observation.value])).toEqual([
      ["c1", 10.18],
      ["c2", 9.87],
    ]);
    expect(turn?.calculations?.map((k) => k.ref)).toEqual(["k1"]);
    expect(turn?.notices).toBeUndefined();
    expect((await threads.get("th"))?.turns).toEqual([turn]);

    const [classifyRequest, discussRequest] = model.requests;
    expect(classifyRequest?.json).toBe(true);
    expect(classifyRequest?.messages[0]).toEqual({ role: "system", content: CLASSIFY_PROMPT });
    expect(discussRequest?.tools).toBeUndefined();
    expect(discussRequest?.json).toBeUndefined();
    expect(discussRequest?.messages[0]).toEqual({ role: "system", content: DISCUSS_PROMPT });
    const context = discussRequest?.messages[1]?.content ?? "";
    expect(context).toContain(
      "[c1] Tasa de paro de la población. Ambos sexos. Total Nacional. Total. (EPA452434), 2026T3: 10,18",
    );
    expect(context).toContain("[k1] Variación trimestral (difference of c2, c1) = 0,31");
    expect(context).toContain("Verdict: No justificada.");
    expect(context).toContain("Caveat: Dato provisional.");
    expect(context).toMatch(/Reader's message: ¿Eso significa que se vive mejor\?$/);
  });

  it("asks for one repair when the reply has a figure the thread has not verified", async () => {
    const { app, model } = setup([
      classify("discuss"),
      { content: "El paro fue del 10,18 % [c1] y los salarios subieron un 4,5 %." },
      { content: GROUNDED },
    ]);
    const { events, turn } = await ask(app, "¿Se vive mejor?");
    expect(
      events.filter((e) => e.type === "checking").map((e) => (e.type === "checking" ? e.ok : null)),
    ).toEqual([false, true]);
    expect(turn?.reply).toBe(GROUNDED);
    const repair = model.requests[2]?.messages.at(-1)?.content ?? "";
    expect(repair).toContain('"4,5" has no reference right after it');
    expect(repair).not.toContain('"10,18"');
  });

  it("refuses the whole reply when a figure still fails after the repair, never a part of it", async () => {
    // Removing the failing sentence would leave «se vive peor» without its basis.
    const bad =
      "El paro bajó al 10,18 % [c1]. Pero los salarios cayeron un 7 %. Por eso, la mejora del empleo no compensa la pérdida.\n\nEn resumen, se vive peor.";
    // The figure-free try still states a figure: refused too.
    const { app } = setup([
      classify("discuss"),
      { content: bad },
      { content: bad },
      { content: "Los salarios cayeron un 7 % [c1], así que se vive peor." },
    ]);
    const { turn, events } = await ask(app, "¿Se vive mejor?");
    expect(turn?.reply).toBe(UNGROUNDED_REPLY);
    expect(turn?.reply).not.toContain("se vive peor");
    expect(turn?.sources).toBeUndefined();
    expect(events.filter((e) => e.type === "checking").map((e) => e.type === "checking" && e.ok)).toEqual([
      false,
      false,
      false,
    ]);
  });

  it("refuses with a fixed text when nothing grounded is left", async () => {
    const { app } = setup([
      classify("discuss"),
      { content: "El IPC subió un 3 %." },
      { content: "Un 3 %." },
      { content: "Los precios subieron mucho, unos tres puntos." },
    ]);
    const { turn } = await ask(app, "¿Y los precios?");
    expect(turn?.reply).toBe(UNGROUNDED_REPLY);
    expect(turn?.sources).toBeUndefined();
  });

  it("an empty reply is never published", async () => {
    const { app } = setup([classify("discuss"), { content: "   " }, { content: " " }]);
    expect((await ask(app, "¿Por qué?")).turn?.reply).toBe(UNGROUNDED_REPLY);
  });

  describe("the figure-free reply, when the repair fails", () => {
    const bad = "El paro bajó al 10,18 % [c1], pero los salarios cayeron un 7 %.";
    const FIGURE_FREE =
      "El paro sigue por encima de lo que decía la frase [c1] y bajó respecto al trimestre anterior [k1].\n\nEso no basta para saber si se vive mejor: el INE no mide eso directamente. Puedes pedirme que compruebe la evolución del IPC.";

    it("is published, with the sources it references, after its own check", async () => {
      const { app, model } = setup([
        classify("discuss"),
        { content: bad },
        { content: bad },
        { content: FIGURE_FREE },
      ]);
      const { turn, events } = await ask(app, "¿Se vive mejor?");
      expect(turn?.reply).toBe(FIGURE_FREE);
      expect(turn?.sources?.map((s) => s.ref)).toEqual(["c1", "c2"]);
      expect(turn?.calculations?.map((k) => k.ref)).toEqual(["k1"]);
      const checks = events.flatMap((e) => (e.type === "checking" ? [e] : []));
      expect(checks.map((e) => e.ok)).toEqual([false, false, true]);
      expect(checks.at(-1)?.summary).toBe(
        "Respondo sin cifras: solo con lo que muestran los datos ya comprobados ✓",
      );
      // A fresh conversation: its own instructions, the digest and the question, not the failing drafts.
      const request = model.requests[3];
      expect(request?.messages).toHaveLength(2);
      expect(request?.messages[0]).toEqual({ role: "system", content: DISCUSS_FIGURE_FREE_PROMPT });
      expect(request?.messages[1]?.content).toContain("[c1] Tasa de paro de la población");
      expect(request?.messages[1]?.content).toMatch(/Reader's message: ¿Se vive mejor\?$/);
      expect(JSON.stringify(request?.messages)).not.toContain("cayeron un 7");
    });

    it("is refused when it writes a number, even a verified figure with its own reference", async () => {
      const { app } = setup([
        classify("discuss"),
        { content: bad },
        { content: bad },
        { content: "El paro fue del 10,18 % [c1]. El INE no mide el bienestar directamente." },
      ]);
      expect((await ask(app, "¿Se vive mejor?")).turn?.reply).toBe(UNGROUNDED_REPLY);
    });

    it("is refused when a quantity slips in as words", async () => {
      for (const words of [
        "Miles de personas siguen en paro [c1].",
        "La mitad de los parados lo sigue [c1].",
        "Hay un millón de parados [c1].",
      ]) {
        const { app } = setup([classify("discuss"), { content: bad }, { content: bad }, { content: words }]);
        expect((await ask(app, "¿Se vive mejor?")).turn?.reply).toBe(UNGROUNDED_REPLY);
      }
    });

    it("is not asked for when the repaired reply is grounded", async () => {
      const { app, model } = setup([classify("discuss"), { content: bad }, { content: GROUNDED }]);
      expect((await ask(app, "¿Se vive mejor?")).turn?.reply).toBe(GROUNDED);
      expect(model.requests).toHaveLength(3);
    });
  });

  it("answers with a rate per thousand in its unit at the first try (the owner's dictamen)", async () => {
    const perThousand = (seriesCode: string, value: number, unit: string): Observation => ({
      seriesCode,
      seriesName: "Indicadores de crecimiento y estructura de la población. Total Nacional.",
      period: "2025",
      date: "2025-01-01",
      value,
      unit,
      scale: "",
    });
    const verify = new FakeVerify(
      dictamen("d1", {
        claim: "En 2025 murieron en España más personas de las que nacieron",
        verdict: "justified",
        citations: [
          cite("c1", perThousand("IDB85490", 725.96, "Nacidos por mil defunciones")),
          cite("c2", perThousand("IDB55340", -2.46, "Crecimiento por mil habitantes")),
        ],
        computations: [],
      }),
    );
    // The model's first draft in the live thread that ended in the fixed refusal.
    const reply =
      "Lo único que estos datos permiten afirmar es que en 2025 nacieron en España 725,96 niños por cada mil defunciones [c1] y que el crecimiento vegetativo fue negativo, de -2,46 por mil habitantes [c2]. Es decir, ese año hubo más defunciones que nacimientos.\n\nDe ahí no se sigue que se viva peor que hace unos años.";
    const { app, model } = setup([classify("discuss"), { content: reply }], { verify });
    const { turn, events } = await ask(
      app,
      "¿Y eso significa que en España se vive peor que hace unos años?",
    );
    expect(turn?.reply).toBe(reply);
    expect(turn?.sources?.map((s) => s.ref)).toEqual(["c1", "c2"]);
    expect(events.filter((e) => e.type === "checking").map((e) => e.type === "checking" && e.ok)).toEqual([
      true,
    ]);
    expect(model.requests).toHaveLength(2);
  });

  it("strips markdown and references the thread does not have", async () => {
    const { app } = setup([
      classify("discuss"),
      { content: "## Datos\n- **La tasa** fue del 10,18 % [C1] [c7]." },
    ]);
    expect((await ask(app, "¿Se vive mejor?")).turn?.reply).toBe("Datos\nLa tasa fue del 10,18 % [c1].");
  });

  it("brings the inputs of a cited computation into the sources", async () => {
    const { app } = setup([classify("discuss"), { content: "Fueron 0,31 puntos más [k1]." }]);
    const { turn } = await ask(app, "¿Es mucho?");
    expect(turn?.sources?.map((s) => s.ref)).toEqual(["c2", "c1"]);
  });

  it("can use the figures of a dictamen an earlier verify turn added", async () => {
    const verify = new FakeVerify(dictamen("d1"));
    const andalucia: Observation = { ...t3, seriesCode: "EPA9", value: 15.43 };
    const { app } = setup(
      [
        classify("verify", "El paro en Andalucía ha bajado del 10 %"),
        classify("discuss"),
        { content: "En Andalucía, 15,43 % [c3]." },
      ],
      {
        verify,
      },
    );
    const first = await ask(app, "¿Y en Andalucía?");
    verify.finish(
      dictamen(first.turn?.dictamenId ?? "", { citations: [cite("c1", andalucia)], computations: [] }),
    );
    const second = await ask(app, "¿Por qué es tan alto?");
    expect(second.turn?.reply).toBe("En Andalucía, 15,43 % [c3].");
    expect(second.turn?.seq).toBe(2);
    expect(second.turn?.sources?.[0]).toMatchObject({ ref: "c3", dictamenId: "v1", localRef: "c1" });
  });
});

describe("Converse: a dictamen that made no ruling", () => {
  const downgraded = (id: string) =>
    dictamen(id, {
      claim: "En 2024 murieron más personas de las que nacieron",
      verdict: "unverifiable",
      headline: "No se puede verificar esta afirmación con los datos del INE",
      objections: [{ code: "bad_arithmetic", ref: "k1", detail: "x" }],
    });

  it("is never concluded on: a fixed reply and notice, and no discuss request to the model", async () => {
    const verify = new FakeVerify(downgraded("d1"));
    const { app, model } = setup([classify("discuss")], { verify });
    const { turn } = await ask(app, "¿Debería el Gobierno hacer algo al respecto?");
    expect(turn).toMatchObject({
      intent: "discuss",
      reply: NO_RULING_REPLY,
      notices: [noRulingNotice("En 2024 murieron más personas de las que nacieron")],
    });
    expect(turn?.sources).toBeUndefined();
    expect(model.requests).toHaveLength(1); // the classification only
  });

  it("is left out of what the model reads when another dictamen of the thread made a ruling", async () => {
    const verify = new FakeVerify(downgraded("d1"));
    const andalucia: Observation = { ...t3, seriesCode: "EPA9", value: 15.43 };
    const { app, model } = setup(
      [
        classify("verify", "El paro en Andalucía supera el 15 %"),
        classify("discuss"),
        { content: "En Andalucía, el 15,43 % [c1]." },
      ],
      { verify },
    );
    await ask(app, "¿Y el paro en Andalucía?");
    verify.finish(
      dictamen("v1", {
        claim: "El paro en Andalucía supera el 15 %",
        citations: [cite("c1", andalucia)],
        computations: [],
      }),
    );
    const { turn } = await ask(app, "¿Por qué?");
    expect(turn?.reply).toBe("En Andalucía, el 15,43 % [c1].");
    expect(turn?.notices).toEqual([noRulingNotice("En 2024 murieron más personas de las que nacieron")]);
    const context = model.requests.at(-1)?.messages[1]?.content ?? "";
    expect(context).not.toContain("murieron");
    expect(context).toContain("[c1] Tasa de paro");
    expect(context).not.toContain("EPA452434");
  });
});

describe("Converse: classification", () => {
  it("retries an invalid classification once with the reason", async () => {
    const { app, model } = setup([
      { content: '{"intent":"chat"}' },
      classify("discuss"),
      { content: GROUNDED },
    ]);
    const { turn } = await ask(app, "¿Se vive mejor?");
    expect(turn?.intent).toBe("discuss");
    expect(model.requests[1]?.messages.at(-1)?.content).toMatch(/"intent" must be one of/);
  });

  it("falls back to the heuristics when the model never answers validly", async () => {
    const { app, verify } = setup([{ content: "?" }, { content: "?" }, { content: GROUNDED }]);
    expect((await ask(app, "¿Por qué pasa esto?")).turn?.intent).toBe("discuss");
    const second = setup([{ content: "?" }, { content: "?" }], { verify });
    expect((await ask(second.app, "El IPC es del 9 % en Galicia")).turn).toMatchObject({
      intent: "verify",
      claim: "El IPC es del 9 % en Galicia",
    });
  });

  it("turns a discuss into a verify when the message brings a figure the thread has not verified", async () => {
    const { app, verify } = setup([classify("discuss")]);
    const { turn } = await ask(app, "Pero los precios han subido un 20 %");
    expect(turn).toMatchObject({
      intent: "verify",
      claim: "Pero los precios han subido un 20 %",
      dictamenId: "v1",
    });
    expect(verify.started).toEqual(["Pero los precios han subido un 20 %"]);
  });

  it("keeps a discuss whose figures the thread has verified", async () => {
    const { app } = setup([classify("discuss"), { content: GROUNDED }]);
    expect((await ask(app, "¿Un 10,18 % es mucho?")).turn?.intent).toBe("discuss");
  });

  it("verifies the positive claim of a negated question and says the judgement waits", async () => {
    const { app, verify } = setup([classify("verify", "No es verdad que el paro juvenil es del 40 %", true)]);
    const { turn } = await ask(app, "¿No es verdad que el paro juvenil es del 40 %, y eso es terrible?");
    expect(turn).toMatchObject({ intent: "verify", claim: "El paro juvenil es del 40 %", multiple: true });
    expect(verify.started).toEqual(["El paro juvenil es del 40 %"]);
  });

  it("discusses a value judgement or a hypothesis even when the model says verify", async () => {
    for (const message of [
      "¿Es cierto que se vive peor?",
      "¿Es verdad que eso es preocupante?",
      "Si el paro bajara al 9 %, ¿sería mejor?",
    ]) {
      const { app, verify } = setup([classify("verify", "Se vive peor"), { content: GROUNDED }]);
      expect((await ask(app, message)).turn?.intent).toBe("discuss");
      expect(verify.started).toEqual([]);
    }
  });

  it("answers out-of-scope messages with the fixed text and no further model call", async () => {
    const { app, model } = setup([classify("out_of_scope")]);
    const { turn, events } = await ask(app, "Dame una receta de paella para 4 personas");
    expect(turn).toMatchObject({ intent: "out_of_scope", reply: OUT_OF_SCOPE_REPLY });
    expect(events.map((e) => e.type)).toEqual(["started", "classified", "final"]);
    expect(model.requests).toHaveLength(1);
  });
});

describe("Converse: verify", () => {
  it("starts a verification of the classifier's claim inside the thread", async () => {
    const admit = vi.fn(() => ({ ok: true as const, refund: () => {} }));
    const { app, verify, threads } = setup([classify("verify", "El paro en Andalucía ha bajado del 10 %")]);
    const { events, turn } = await ask(app, "¿Y en Andalucía?", admit);
    expect(events[1]).toMatchObject({
      type: "classified",
      intent: "verify",
      claim: "El paro en Andalucía ha bajado del 10 %",
    });
    expect(admit).toHaveBeenCalledOnce();
    expect(verify.started).toEqual(["El paro en Andalucía ha bajado del 10 %"]);
    expect(turn).toMatchObject({
      intent: "verify",
      claim: "El paro en Andalucía ha bajado del 10 %",
      dictamenId: "v1",
    });
    expect((await threads.get("th"))?.turns[0]?.dictamenId).toBe("v1");

    const running = await app.thread("th");
    expect(running?.turns[0]?.dictamenState).toBe("running");
    verify.finish(dictamen("v1"));
    const done = await app.thread("th");
    expect(done?.turns[0]?.dictamen?.id).toBe("v1");
  });

  it("ends with the adapter's message and starts nothing when the client may not verify", async () => {
    const { app, verify, threads, logger } = setup([classify("verify", "El paro en Andalucía baja")]);
    const { last } = await ask(app, "¿Y en Andalucía?", () => ({
      ok: false,
      message: "Has llegado al máximo.",
    }));
    expect(last).toMatchObject({ type: "error", message: "Has llegado al máximo." });
    expect(verify.started).toEqual([]);
    expect((await threads.get("th"))?.turns).toEqual([]);
    expect(logger.errors).toEqual([]);
  });

  it("gives the slots back when the verification cannot start", async () => {
    const cases: [Error, RegExp][] = [
      [new BudgetExhaustedError("runs", 60), /límite diario de verificaciones/],
      [new BudgetExhaustedError("spend", 60), /límite diario de gasto/],
      [new TooManyRunsError("x"), /demasiadas verificaciones en curso/],
      [new InvalidClaimError("x"), /otra forma/],
    ];
    for (const [error, message] of cases) {
      const verify = new FakeVerify(dictamen("d1"));
      verify.failStart = error;
      const refund = vi.fn();
      const { app } = setup([classify("verify", "El paro en Andalucía baja")], { verify });
      const { last } = await ask(app, "¿Y en Andalucía?", () => ({ ok: true, refund }));
      expect(last?.type === "error" && last.message).toMatch(message);
      expect(refund).toHaveBeenCalledOnce();
    }
  });

  it("reports an unexpected start failure generically and logs it", async () => {
    const verify = new FakeVerify(dictamen("d1"));
    verify.failStart = new Error("boom");
    const { app, logger } = setup([classify("verify", "El paro en Andalucía baja")], { verify });
    const { last } = await ask(app, "¿Y en Andalucía?");
    expect(last).toMatchObject({
      type: "error",
      message: "No he podido responder. Inténtalo de nuevo en unos minutos.",
    });
    expect(logger.errors).toHaveLength(1);
  });
});

describe("Converse: admission", () => {
  it("validates the message length", async () => {
    const { app } = setup([]);
    await expect(app.post("th", " ¿y ")).rejects.toBeInstanceOf(InvalidMessageError);
    await expect(app.post("th", "x".repeat(501))).rejects.toBeInstanceOf(InvalidMessageError);
  });

  it("opens a thread of its own for each reader who continues a published dictamen", async () => {
    const verify = new FakeVerify(dictamen("d1"));
    verify.saved.set("r1", "running");
    const { app, threads } = setup([], { verify });
    const first = await app.open("d1");
    const second = await app.open("d1");
    expect(first.threadId).not.toBe(second.threadId);
    expect(await threads.get(first.threadId)).toMatchObject({ dictamenId: "d1", turns: [] });
    await expect(app.open("nope")).rejects.toBeInstanceOf(DictamenNotFoundError);
    await expect(app.open("r1")).rejects.toMatchObject({ reason: "root" });
  });

  it("refuses a thread that does not exist or whose dictamen is gone", async () => {
    const verify = new FakeVerify(dictamen("d1"));
    const { app, threads } = setup([], { verify });
    await expect(app.post("nope", "¿Por qué?")).rejects.toBeInstanceOf(ThreadNotFoundError);
    await threads.create({ id: "lost", dictamenId: "gone", createdAt: "" });
    await expect(app.post("lost", "¿Por qué?")).rejects.toBeInstanceOf(ThreadNotFoundError);
    expect(await app.thread("lost")).toBeNull();
  });

  it("answers one message of a thread at a time", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { app } = setup([
      async () => {
        await gate;
        return classify("discuss");
      },
      { content: GROUNDED },
    ]);
    const { turnId } = await app.post("th", "¿Se vive mejor?");
    await expect(app.post("th", "¿Y peor?")).rejects.toMatchObject({ reason: "turn" });
    const view = await app.thread("th");
    expect(view?.pending).toEqual({ id: turnId, question: "¿Se vive mejor?" });
    release();
    await collect(app, turnId);
    expect((await app.thread("th"))?.pending).toBeNull();
  });

  it("waits for a verification a turn started before taking another message", async () => {
    const { app, verify } = setup([
      classify("verify", "El paro en Andalucía baja"),
      classify("discuss"),
      { content: GROUNDED },
    ]);
    await ask(app, "¿Y en Andalucía?");
    await expect(app.post("th", "¿Por qué?")).rejects.toMatchObject({ reason: "verification" });
    verify.finish(dictamen("v1"));
    expect((await ask(app, "¿Por qué?")).turn?.seq).toBe(2);
  });

  it("caps the turns of a thread", async () => {
    const threads = new MemoryThreadRepository();
    await threads.create({ id: "th", dictamenId: "d1", createdAt: "" });
    for (let seq = 1; seq <= MAX_TURNS; seq++)
      await threads.saveTurn({
        id: `x${seq}`,
        threadId: "th",
        seq,
        question: "¿?",
        intent: "out_of_scope",
        createdAt: "2026-11-28T10:00:00.000Z",
        reply: OUT_OF_SCOPE_REPLY,
        model: "m",
        durationMs: 1,
      } satisfies Turn);
    const { app } = setup([], { threads });
    await expect(app.post("th", "¿Por qué?")).rejects.toBeInstanceOf(ThreadFullError);
  });

  it("caps the turns in progress across threads", async () => {
    const verify = new FakeVerify(dictamen("d1"), dictamen("d2"));
    const { app, threads } = setup([() => new Promise(() => {})], { verify, maxConcurrent: 1 });
    await threads.create({ id: "th2", dictamenId: "d2", createdAt: "" });
    await app.post("th", "¿Por qué?");
    await expect(app.post("th2", "¿Por qué?")).rejects.toBeInstanceOf(TooManyRunsError);
  });

  it("refuses when the daily spend is spent, and charges every request to it", async () => {
    const clock = new FixedClock();
    const store = new MemoryUsageStore();
    const budget = await DailyBudget.open(store, clock, {
      maxRunsPerDay: 100,
      maxUsdPerDay: 0.001,
      usdPerMillion: { input: 1000, cachedInput: 0, output: 0 },
    });
    const usage = { inputTokens: 1, outputTokens: 0 };
    const { app } = setup(
      [
        { ...classify("discuss"), usage },
        { content: GROUNDED, usage },
      ],
      { budget },
    );
    await ask(app, "¿Se vive mejor?");
    expect(budget.totals()).toEqual({ runs: 0, usd: 0.002 });
    await expect(app.post("th", "¿Y peor?")).rejects.toBeInstanceOf(BudgetExhaustedError);
  });
});

describe("Converse: failures", () => {
  it("stops a turn past its token cap", async () => {
    const { app } = setup([{ ...classify("discuss"), usage: { inputTokens: 900, outputTokens: 200 } }], {
      maxTokensPerTurn: 1000,
    });
    expect((await ask(app, "¿Se vive mejor?")).last).toMatchObject({
      type: "error",
      message: "Esta respuesta ha llegado al límite de uso del modelo y se ha detenido.",
    });
  });

  it("times out a model that hangs", async () => {
    const { app } = setup(
      [
        ({ signal }) =>
          new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted")))),
      ],
      { timeoutMs: 20 },
    );
    expect((await ask(app, "¿Se vive mejor?")).last).toMatchObject({
      type: "error",
      message: "La respuesta ha tardado demasiado y se ha cancelado.",
    });
  });

  it("logs a model failure and tells the reader generically", async () => {
    const { app, logger } = setup([
      () => {
        throw new Error("provider down");
      },
    ]);
    expect((await ask(app, "¿Se vive mejor?")).last).toMatchObject({
      type: "error",
      message: "No he podido responder. Inténtalo de nuevo en unos minutos.",
    });
    expect(logger.errors[0]?.message).toBe("turn t1 failed");
  });

  it("is cancelled on shutdown", async () => {
    const { app } = setup([
      ({ signal }) =>
        new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted")))),
    ]);
    const { turnId } = await app.post("th", "¿Se vive mejor?");
    const events = collect(app, turnId);
    await app.shutdown(1000);
    expect((await events).at(-1)).toMatchObject({ type: "error", message: "La respuesta se ha cancelado." });
  });

  it("answers an unknown turn with a single error event", () => {
    const { app } = setup([]);
    const seen: TurnEvent[] = [];
    app.subscribe("nope", (e) => seen.push(e));
    expect(seen).toEqual([expect.objectContaining({ type: "error", message: "No existe esa respuesta." })]);
    expect(app.threadOf("nope")).toBeUndefined();
  });
});

describe("Converse: memory", () => {
  it("forgets which thread an old finished turn belonged to, as the registry forgets the turn", async () => {
    // A repository that stores nothing, so the thread never fills up.
    const threads = {
      create: async () => {},
      saveTurn: async () => {},
      get: async () => ({ id: "th", dictamenId: "d1", createdAt: "", turns: [] }),
    } as unknown as MemoryThreadRepository;
    const n = 2 * MAX_KEPT_TURNS + 2;
    const { app } = setup(
      Array.from({ length: n }, () => classify("out_of_scope")),
      { threads },
    );
    const ids: string[] = [];
    for (let i = 0; i < n; i++) ids.push((await ask(app, "¿Qué tiempo hará?")).turnId);
    expect(app.threadOf(ids[0] ?? "")).toBeUndefined();
    expect(app.threadOf(ids.at(-1) ?? "")).toBe("th");
  });
});

describe("Converse: thread view", () => {
  it("is null for an unknown thread", async () => {
    const { app } = setup([]);
    expect(await app.thread("nope")).toBeNull();
  });

  it("carries the dictamen it continues and no turns before the first follow-up", async () => {
    const { app } = setup([classify("out_of_scope")]);
    expect(await app.thread("th")).toEqual({
      id: "th",
      dictamenId: "d1",
      root: dictamen("d1"),
      turns: [],
      pending: null,
    });
    const { turnId } = await ask(app, "¿Qué tiempo hará mañana?");
    expect(app.threadOf(turnId)).toBe("th");
  });

  it("marks a verify turn whose dictamen was lost", async () => {
    const verify = new FakeVerify(dictamen("d1"));
    const { app } = setup([classify("verify", "El paro en Andalucía baja")], { verify });
    await ask(app, "¿Y en Andalucía?");
    verify.saved.delete("v1");
    expect((await app.thread("th"))?.turns[0]?.dictamenState).toBe("missing");
  });
});

describe("helpers", () => {
  it("lists figures with Spanish grouping, in a form the thread grounding reads", () => {
    expect([spanish(318005), spanish(3388.15), spanish(10.18), spanish(-98606)]).toEqual([
      "318.005",
      "3.388,15",
      "10,18",
      "-98.606",
    ]);
  });

  it("shows a computation like the dictamen does, not with float noise", () => {
    expect(spanish(-23.4614194961, "shown")).toBe("-23,46");
    const d = dictamen("d1", {
      computations: [
        {
          ref: "k1",
          kind: "percent_change",
          inputs: ["c2", "c1"],
          result: 3.14083080041,
          label: "Variación",
        },
      ],
    });
    expect(digest([d], threadFigures([d]), [])).toContain("= 3,14");
  });

  it("digest gives a downgraded dictamen only as «no ruling», without its ruling", () => {
    const downgraded = dictamen("d1", {
      verdict: "unverifiable",
      headline: "Murieron más personas",
      objections: [{ code: "bad_arithmetic", ref: "k1", detail: "x" }],
    });
    const text = digest([downgraded], threadFigures([downgraded]), []);
    expect(text).toContain("No ruling: the notary could not confirm it");
    expect(text).not.toContain("Murieron más personas");
    expect(text).toContain("none: write no figures at all.");
  });

  it("plainReply drops markdown and lowercases references", () => {
    expect(plainReply("# T\r\n\r\n\r\n**a** __b__ [K1]\n* c")).toBe("T\n\na b [k1]\nc");
  });

  it("digest says when there is no figure to write, and quotes earlier turns", () => {
    const text = digest(
      [dictamen("d1", { citations: [], computations: [] })],
      { sources: [], calculations: [] },
      [
        {
          id: "t1",
          threadId: "d1",
          seq: 1,
          question: "¿Y en Andalucía?",
          intent: "verify",
          claim: "El paro en Andalucía baja",
          dictamenId: "v1",
          createdAt: "",
          model: "m",
          durationMs: 1,
        },
        {
          id: "t2",
          threadId: "d1",
          seq: 2,
          question: "¿Por qué?",
          intent: "discuss",
          reply: "Porque sí.",
          createdAt: "",
          model: "m",
          durationMs: 1,
        },
      ],
    );
    expect(text).toContain("none: write no figures at all.");
    expect(text).toContain("Jovellanos verified it as the claim «El paro en Andalucía baja».");
    expect(text).toContain("Jovellanos: Porque sí.");
  });
});
