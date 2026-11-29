import { describe, expect, it } from "vitest";
import { ledgerEntry, mcpObservations } from "../../test/support/ine-fixtures.js";
import {
  FixedClock,
  FixtureResearchToolbox,
  FixtureStatisticsLedger,
  FixtureToolboxFactory,
  MemoryDictamenRepository,
  MemoryUsageStore,
  ScriptedReasoningModel,
  type ScriptedTurn,
  SequentialIdGenerator,
  toolCall,
} from "../adapters/driven/memory/index.js";
import type { SeriesPoint } from "../domain/dictamen.js";
import { BudgetExhaustedError, DailyBudget } from "./daily-budget.js";
import type {
  DictamenRepository,
  IdGenerator,
  Logger,
  ProgressEvent,
  ResearchToolboxFactory,
  StatisticsLedger,
} from "./ports/index.js";
import { InvalidClaimError, TooManyRunsError, VerifyClaim } from "./verify-claim.js";

const { t3, t2 } = mcpObservations();
const CLAIM = "El paro en España supera el 10 %";
const MCP_TOOL = "ine_select_multiple_table_data";

const draftJson = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    verdict: "justified",
    headline: "El paro supera el 10 %",
    reasoning: "La tasa de paro fue 10,18 en 2026T3 [c1], 0,31 puntos más que en 2026T2 [c2] [k1].",
    citations: [
      {
        ref: "c1",
        seriesCode: "EPA452434",
        period: "2026T3",
        value: 10.18,
        note: "Tasa de paro, último trimestre",
      },
      {
        ref: "c2",
        seriesCode: "EPA452434",
        period: "2026T2",
        value: 9.87,
        note: "Tasa de paro, trimestre anterior",
      },
    ],
    computations: [
      { ref: "k1", kind: "difference", inputs: ["c2", "c1"], result: 0.31, label: "Variación trimestral" },
    ],
    caveats: ["Dato definitivo de la EPA."],
    ...overrides,
  });

const investigation: ScriptedTurn[] = [
  { toolCalls: [toolCall("t1", MCP_TOOL, { table: "65334" })] },
  { toolCalls: [toolCall("t2", "calcular", { kind: "difference", values: [9.87, 10.18] })] },
  { content: "Ya tengo lo necesario." },
];

interface SetupOptions {
  ledgerEntries?: ReturnType<typeof ledgerEntry>[];
  ledger?: StatisticsLedger;
  repository?: DictamenRepository;
  ids?: IdGenerator;
  maxSteps?: number;
  timeoutMs?: number;
  maxConcurrent?: number;
  toolbox?: FixtureResearchToolbox;
  toolboxes?: ResearchToolboxFactory;
  histories?: Record<string, SeriesPoint[]>;
  logger?: Logger;
  maxTokensPerRun?: number;
  budget?: DailyBudget;
}

function setup(script: ScriptedTurn[], opts: SetupOptions = {}) {
  const model = new ScriptedReasoningModel(script);
  const toolbox =
    opts.toolbox ??
    new FixtureResearchToolbox(
      [{ name: MCP_TOOL, description: "INE data", parameters: { type: "object" } }],
      {
        [MCP_TOOL]: {
          content: "EPA452434 2026T3 = 10.18; 2026T2 = 9.87",
          observations: [t3, t2],
          summary: "Consulto la tasa de paro de la EPA",
          isError: false,
        },
      },
    );
  const ledger =
    opts.ledger ??
    new FixtureStatisticsLedger(opts.ledgerEntries ?? [ledgerEntry(t3), ledgerEntry(t2)], opts.histories);
  const repository = opts.repository ?? new MemoryDictamenRepository();
  const toolboxes = opts.toolboxes ?? new FixtureToolboxFactory(() => toolbox);
  const app = new VerifyClaim({
    model,
    toolboxes,
    ledger: ledger as FixtureStatisticsLedger,
    repository,
    clock: new FixedClock(),
    ids: opts.ids ?? new SequentialIdGenerator(),
    maxSteps: opts.maxSteps ?? 8,
    ...(opts.logger ? { logger: opts.logger } : {}),
    ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    ...(opts.maxConcurrent ? { maxConcurrent: opts.maxConcurrent } : {}),
    ...(opts.maxTokensPerRun ? { maxTokensPerRun: opts.maxTokensPerRun } : {}),
    ...(opts.budget ? { budget: opts.budget } : {}),
  });
  return {
    app,
    model,
    toolbox,
    toolboxes: toolboxes as FixtureToolboxFactory,
    ledger: ledger as FixtureStatisticsLedger,
    repository: repository as MemoryDictamenRepository,
  };
}

function collect(app: VerifyClaim, id: string): Promise<ProgressEvent[]> {
  return new Promise((resolve) => {
    const events: ProgressEvent[] = [];
    app.subscribe(id, (e) => {
      events.push(e);
      if (e.type === "final" || e.type === "error") resolve(events);
    });
  });
}

async function run(app: VerifyClaim, claim = CLAIM) {
  const { id } = await app.start(claim);
  return { id, events: await collect(app, id) };
}

const GENERIC = "No se ha podido completar la verificación. Inténtalo de nuevo en unos minutos.";
const causeOf = (logs: { detail: unknown }[]): string => {
  const d = logs[0]?.detail;
  return d instanceof Error ? d.message : "";
};
const capture = () => {
  const logs: { message: string; detail: unknown }[] = [];
  const logger: Logger = { error: (message, detail) => logs.push({ message, detail }) };
  return { logs, logger };
};

const last = <T>(xs: readonly T[]): T => {
  const x = xs[xs.length - 1];
  if (x === undefined) throw new Error("empty");
  return x;
};

describe("VerifyClaim", () => {
  it("publishes a justified dictamen built from ledger data", async () => {
    const { app, toolbox, repository } = setup([...investigation, { content: draftJson() }]);
    const { id, events } = await run(app);

    const final = last(events);
    if (final.type !== "final") throw new Error(`expected final, got ${JSON.stringify(final)}`);
    const d = final.dictamen;
    expect(d.verdict).toBe("justified");
    expect(d.objections).toEqual([]);
    expect(d.claim).toBe(CLAIM);
    expect(d.citations.map((c) => [c.ref, c.observation.seriesName, c.observation.value])).toEqual([
      ["c1", "Tasa de paro de la población. Ambos sexos. Total Nacional. Total.", 10.18],
      ["c2", "Tasa de paro de la población. Ambos sexos. Total Nacional. Total.", 9.87],
    ]);
    expect(d.citations[0]?.apiUrl).toContain("DATOS_SERIE/EPA452434");
    expect(d.computations).toEqual([
      { ref: "k1", kind: "difference", inputs: ["c2", "c1"], result: 0.31, label: "Variación trimestral" },
    ]);
    expect(d.model).toBe("scripted-model");
    expect(d.trail.map((s) => s.kind)).toContain("tool_result");
    expect(await repository.get(id)).toEqual(d);
    expect(await app.status(id)).toEqual({ state: "done", dictamen: d });

    // The calculator is application-provided: it never reaches the research toolbox.
    expect(toolbox.calls.map((c) => c.name)).toEqual([MCP_TOOL]);

    const types = events.map((e) => e.type);
    expect(types[0]).toBe("started");
    expect(types.filter((t) => t === "notary")).toHaveLength(2);
    expect(types.indexOf("drafted")).toBeLessThan(types.indexOf("notary"));
    const notary = events.filter((e) => e.type === "notary");
    expect(notary[0]).toMatchObject({ ref: "c1", ok: true, summary: "EPA452434, 2026T3 = 10,18 ✓" });
  });

  it("gives the model the calculator result and the ledger the case-file date", async () => {
    const { app, model, ledger } = setup([...investigation, { content: draftJson() }]);
    await run(app);
    const third = model.requests[2];
    const toolMessages = third?.messages.filter((m) => m.role === "tool") ?? [];
    expect(last(toolMessages).content).toContain('"result":0.31');
    expect(third?.tools?.map((t) => t.name)).toEqual([MCP_TOOL, "calcular"]);
    expect(model.requests.at(-1)?.json).toBe(true);
    expect(ledger.queries[0]).toEqual({
      seriesCode: "EPA452434",
      period: "2026T3",
      date: "2026-07-01",
      tableId: "65334",
    });
  });

  it("repairs a hallucinated series in one round", async () => {
    const hallucinated = draftJson({
      citations: [
        { ref: "c1", seriesCode: "EPA999999", period: "2026T3", value: 10.18, note: "" },
        { ref: "c2", seriesCode: "EPA452434", period: "2026T2", value: 9.87, note: "" },
      ],
    });
    const { app, model } = setup([...investigation, { content: hallucinated }, { content: draftJson() }]);
    const { events } = await run(app);

    const final = last(events);
    if (final.type !== "final") throw new Error("expected final");
    expect(final.dictamen.verdict).toBe("justified");
    expect(final.dictamen.objections).toEqual([]);
    const repairPrompt = last(model.requests).messages.at(-1);
    expect(repairPrompt?.content).toContain("unseen_series");
    expect(repairPrompt?.content).toContain("EPA999999");
    const failedNotary = events.filter((e) => e.type === "notary" && !e.ok);
    expect(failedNotary.length).toBeGreaterThan(0);
  });

  it("downgrades to unverifiable when the mismatch persists", async () => {
    const entries = [ledgerEntry(t3, { value: 10.5 }), ledgerEntry(t2)];
    const { app, repository } = setup(
      [...investigation, { content: draftJson() }, { content: draftJson() }],
      { ledgerEntries: entries },
    );
    const { id, events } = await run(app);

    const final = last(events);
    if (final.type !== "final") throw new Error("expected final");
    const d = final.dictamen;
    expect(d.verdict).toBe("unverifiable");
    expect(d.objections.map((o) => o.code)).toContain("value_mismatch");
    expect(d.headline).toBe("No se puede verificar esta afirmación con los datos del INE");
    expect(d.reasoning).toContain("no hay veredicto");
    expect(d.computations).toEqual([]);
    // Whatever is shown still comes from the ledger, never from the model's claim.
    expect(d.citations.find((c) => c.ref === "c1")?.observation.value).toBe(10.5);
    expect(await repository.get(id)).toEqual(d);
    expect(events.some((e) => e.type === "notary" && e.summary.includes("el INE publica 10,5"))).toBe(true);
  });

  it("downgrades when the repair answer is unusable", async () => {
    const entries = [ledgerEntry(t3, { value: 10.5 }), ledgerEntry(t2)];
    const { app } = setup([...investigation, { content: draftJson() }, { content: "no json" }], {
      ledgerEntries: entries,
    });
    const { events } = await run(app);
    const final = last(events);
    if (final.type !== "final") throw new Error("expected final");
    expect(final.dictamen.verdict).toBe("unverifiable");
  });

  it("flags a number in the text that no citation backs", async () => {
    const { app } = setup([
      ...investigation,
      { content: draftJson({ headline: "El paro llega al 14 %" }) },
      { content: draftJson({ headline: "El paro llega al 14 %" }) },
    ]);
    const { events } = await run(app);
    const final = last(events);
    if (final.type !== "final") throw new Error("expected final");
    expect(final.dictamen.verdict).toBe("unverifiable");
    expect(final.dictamen.objections.map((o) => o.code)).toEqual(["ungrounded_number"]);
  });

  describe("draft JSON", () => {
    it("retries with the validation error", async () => {
      const { app, model } = setup([...investigation, { content: "{ not json" }, { content: draftJson() }]);
      const { events } = await run(app);
      expect(last(events).type).toBe("final");
      const retry = last(model.requests).messages.at(-1);
      expect(retry?.role).toBe("user");
      expect(retry?.content).toContain("not valid JSON");
    });

    it("sends back a computation with the wrong number of inputs before the notary sees it", async () => {
      const bad = draftJson({
        computations: [{ ref: "k1", kind: "sum", inputs: ["c1"], result: 10.18, label: "Suma" }],
      });
      const { app, model } = setup([...investigation, { content: bad }, { content: draftJson() }]);
      const { events } = await run(app);
      const end = last(events);
      expect(end.type === "final" && end.dictamen.objections).toEqual([]);
      const retry = last(model.requests).messages.at(-1);
      expect(retry?.content).toContain('"sum" and needs at least 2 inputs');
      expect(events.filter((e) => e.type === "drafted")).toHaveLength(1);
    });

    it("accepts fenced JSON", async () => {
      const { app } = setup([...investigation, { content: `\`\`\`json\n${draftJson()}\n\`\`\`` }]);
      expect(last((await run(app)).events).type).toBe("final");
    });

    it("emits an error event after three invalid answers and saves nothing", async () => {
      const { logs, logger } = capture();
      const { app, repository } = setup(
        [
          ...investigation,
          { content: "nope" },
          { content: JSON.stringify({ verdict: "maybe" }) },
          { content: JSON.stringify({ verdict: "maybe" }) },
        ],
        { logger },
      );
      const { id, events } = await run(app);
      const end = last(events);
      expect(end.type === "error" && end.message).toBe(GENERIC);
      expect(causeOf(logs)).toContain("valid draft");
      expect(await repository.get(id)).toBeNull();
      // Known as a run that did not finish, with the reader's message, not as an unknown id.
      expect(await app.status(id)).toEqual({ state: "failed", claim: CLAIM, message: GENERIC });
    });
  });

  describe("claim validation and replay", () => {
    it("rejects claims outside 5..500 characters after trimming", async () => {
      const { app } = setup([]);
      await expect(app.start("  hola ")).rejects.toBeInstanceOf(InvalidClaimError);
      await expect(app.start("x".repeat(501))).rejects.toBeInstanceOf(InvalidClaimError);
    });

    it("trims the claim and returns the id at once", async () => {
      const { app } = setup([...investigation, { content: draftJson() }]);
      const { id } = await app.start(`  ${CLAIM}  `);
      expect(id).toBe("d1");
      const events = await collect(app, id);
      expect(events[0]).toMatchObject({ type: "started", claim: CLAIM });
    });

    it("replays the whole run to a late subscriber", async () => {
      const { app } = setup([...investigation, { content: draftJson() }]);
      const { id, events } = await run(app);
      const late: ProgressEvent[] = [];
      const unsubscribe = app.subscribe(id, (e) => late.push(e));
      expect(late).toEqual(events);
      unsubscribe();
    });

    it("lets a subscriber join mid-run and still see everything", async () => {
      let release: () => void = () => {};
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const { app } = setup([
        ...investigation.slice(0, 2),
        async () => {
          await gate;
          return { content: "listo" };
        },
        { content: draftJson() },
      ]);
      const { id } = await app.start(CLAIM);
      await new Promise((r) => setTimeout(r, 5));
      const seen: ProgressEvent[] = [];
      const done = new Promise<void>((resolve) =>
        app.subscribe(id, (e) => {
          seen.push(e);
          if (e.type === "final") resolve();
        }),
      );
      expect(seen[0]?.type).toBe("started");
      expect(seen.some((e) => e.type === "final")).toBe(false);
      release();
      await done;
      expect(seen.filter((e) => e.type === "final")).toHaveLength(1);
    });

    it("answers an unknown id with a single error event", async () => {
      const { app } = setup([]);
      const events: ProgressEvent[] = [];
      app.subscribe("nope", (e) => events.push(e));
      await new Promise((r) => setTimeout(r, 5));
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: "error", id: "nope" });
      expect(await app.status("nope")).toBeNull();
    });
  });

  describe("robustness", () => {
    it("bounds the investigation by maxSteps and then asks for the draft", async () => {
      const looping: ScriptedTurn = { toolCalls: [toolCall("t", MCP_TOOL, {})] };
      const { app, model, toolbox } = setup([looping, looping, { content: draftJson() }], { maxSteps: 2 });
      const { events } = await run(app);
      expect(last(events).type).toBe("final");
      expect(toolbox.calls).toHaveLength(2);
      expect(model.requests).toHaveLength(3);
      expect(model.requests[2]?.json).toBe(true);
    });

    it("turns a failing tool into an error result the model sees", async () => {
      const { app, model, toolbox } = setup([
        { toolCalls: [toolCall("t1", "ghost_tool", {})] },
        { toolCalls: [toolCall("t2", MCP_TOOL, {})] },
        { content: "ok" },
        { content: draftJson() },
      ]);
      const { events } = await run(app);
      expect(last(events).type).toBe("final");
      expect(toolbox.calls[0]?.name).toBe("ghost_tool");
      const second = model.requests[1]?.messages.at(-1);
      expect(second?.content).toContain("Tool failed");
    });

    it("handles malformed tool arguments", async () => {
      const { app, model } = setup([
        { toolCalls: [{ id: "t1", name: MCP_TOOL, arguments: "{bad" }] },
        { content: "ok" },
        {
          content: draftJson({
            verdict: "unverifiable",
            citations: [],
            computations: [],
            reasoning: "El INE no lo publica.",
            headline: "Sin datos",
          }),
        },
      ]);
      const { events } = await run(app);
      expect(last(events).type).toBe("final");
      expect(model.requests[1]?.messages.at(-1)?.content).toContain("Invalid arguments");
    });

    it("emits an error event, not a crash, when the model fails", async () => {
      const { logs, logger } = capture();
      const { app } = setup(
        [
          () => {
            throw new Error("503 upstream at https://api.internal/v1");
          },
        ],
        { logger },
      );
      const { events } = await run(app);
      const end = last(events);
      // The reader gets a generic message; the cause goes to the logger only.
      expect(end.type === "error" && end.message).toBe(GENERIC);
      expect(JSON.stringify(events)).not.toContain("api.internal");
      expect(logs).toHaveLength(1);
      expect(causeOf(logs)).toContain("api.internal");
    });

    it("can be aborted", async () => {
      const blocked: ScriptedTurn = ({ signal }) =>
        new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted"))));
      const { app } = setup([blocked]);
      const { id } = await app.start(CLAIM);
      const done = collect(app, id);
      await new Promise((r) => setTimeout(r, 5));
      expect(app.abort(id)).toBe(true);
      const end = last(await done);
      expect(end.type === "error" && end.message).toContain("cancelado");
      expect(app.abort(id)).toBe(false);
    });

    it("times out", async () => {
      const blocked: ScriptedTurn = ({ signal }) =>
        new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted"))));
      const { app } = setup([blocked], { timeoutMs: 20 });
      const { events } = await run(app);
      const end = last(events);
      expect(end.type === "error" && end.message).toContain("tardado demasiado");
    });
  });

  describe("truthfulness of the published dictamen", () => {
    const wrongLedger = [ledgerEntry(t3, { value: 10.5 }), ledgerEntry(t2)];

    it("keeps figures quoted from the claim", async () => {
      const reasoning = "Estamos lejos del 5 % de la afirmación; la tasa fue 10,18 [c1].";
      const { app } = setup([...investigation, { content: draftJson({ reasoning, computations: [] }) }]);
      const { events } = await run(app, "El paro está por debajo del 5 %");
      const final = last(events);
      expect(final.type === "final" && final.dictamen.verdict).toBe("justified");
    });

    it("grounds caveats, notes and labels, and repairs them", async () => {
      const bad = draftJson({ caveats: ["El paro real ronda el 17 %."] });
      const { app, model } = setup([...investigation, { content: bad }, { content: draftJson() }]);
      const { events } = await run(app);
      const final = last(events);
      expect(final.type === "final" && final.dictamen.caveats).toEqual(["Dato definitivo de la EPA."]);
      expect(last(model.requests).messages.at(-1)?.content).toContain("caveats[0]");
    });

    it("drops ungrounded caveats and notes when it downgrades", async () => {
      const draftWithProse = draftJson({
        caveats: ["El paro real ronda el 17 %.", "Dato definitivo de la EPA."],
        citations: [
          { ref: "c1", seriesCode: "EPA452434", period: "2026T3", value: 10.18, note: "Un 14 % de paro" },
          {
            ref: "c2",
            seriesCode: "EPA452434",
            period: "2026T2",
            value: 9.87,
            note: "Trimestre anterior (9,87)",
          },
        ],
      });
      const { app } = setup([...investigation, { content: draftWithProse }, { content: draftWithProse }], {
        ledgerEntries: wrongLedger,
      });
      const { events } = await run(app);
      const final = last(events);
      if (final.type !== "final") throw new Error("expected final");
      expect(final.dictamen.verdict).toBe("unverifiable");
      expect(final.dictamen.caveats).toEqual(["Dato definitivo de la EPA."]);
      expect(final.dictamen.citations.map((c) => c.note)).toEqual(["", "Trimestre anterior (9,87)"]);
    });

    it("never publishes a ledger entry for another period, even with the same value", async () => {
      const otherPeriod: StatisticsLedger = {
        history: async () => [],
        lookup: async (q) => (q.period === "2026T3" ? ledgerEntry(t2, { value: t3.value }) : ledgerEntry(t2)),
      };
      const { app } = setup([...investigation, { content: draftJson() }, { content: draftJson() }], {
        ledger: otherPeriod,
      });
      const { events } = await run(app);
      const final = last(events);
      if (final.type !== "final") throw new Error("expected final");
      expect(final.dictamen.verdict).toBe("unverifiable");
      expect(final.dictamen.objections.map((o) => `${o.code}:${o.ref}`)).toContain("not_found:c1");
      expect(final.dictamen.citations.map((c) => c.ref)).toEqual(["c2"]);
    });
  });

  describe("lifecycle", () => {
    const hang = (): ScriptedTurn => () => new Promise(() => {});

    it("ends the run when an adapter hangs and ignores the abort signal", async () => {
      const toolbox = new FixtureResearchToolbox([{ name: MCP_TOOL, description: "", parameters: {} }], {
        [MCP_TOOL]: () => {
          throw new Error("unused");
        },
      });
      toolbox.call = () => new Promise(() => {});
      const { app } = setup([{ toolCalls: [toolCall("t1", MCP_TOOL, {})] }], { toolbox, timeoutMs: 20 });
      const { events } = await run(app);
      const end = last(events);
      expect(end.type === "error" && end.message).toContain("tardado demasiado");
    });

    it("ends the run when the model hangs", async () => {
      const { app } = setup([hang()], { timeoutMs: 20 });
      const end = last((await run(app)).events);
      expect(end.type).toBe("error");
    });

    it("stops delivering events after unsubscribe", async () => {
      let release: () => void = () => {};
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const { app } = setup([
        async () => {
          await gate;
          return { content: "listo" };
        },
        { content: draftJson() },
      ]);
      const { id } = await app.start(CLAIM);
      const seen: string[] = [];
      const unsubscribe = app.subscribe(id, (e) => seen.push(e.type));
      unsubscribe();
      const other = collect(app, id);
      release();
      await other;
      expect(seen).toEqual(["started"]);
    });

    it("keeps a throwing subscriber from breaking the run or the others", async () => {
      const { app } = setup([...investigation, { content: draftJson() }]);
      const { id } = await app.start(CLAIM);
      app.subscribe(id, () => {
        throw new Error("boom");
      });
      const events = await collect(app, id);
      expect(last(events).type).toBe("final");
    });

    it("reports a repository.save failure as an error event", async () => {
      const failing: DictamenRepository = {
        save: async () => {
          throw new Error("disk full");
        },
        get: async () => null,
      };
      const { logs, logger } = capture();
      const { app } = setup([...investigation, { content: draftJson() }], { repository: failing, logger });
      const end = last((await run(app)).events);
      expect(end.type === "error" && end.message).toBe(GENERIC);
      expect(causeOf(logs)).toBe("disk full");
    });

    it("replays a final from the repository once the run left memory", async () => {
      const { app, repository } = setup([...investigation, { content: draftJson() }]);
      const { id, events } = await run(app);
      const saved = await repository.get(id);
      // A fresh application over the same repository has no run in memory.
      const fresh = new VerifyClaim({
        model: new ScriptedReasoningModel([]),
        toolboxes: new FixtureToolboxFactory(() => new FixtureResearchToolbox([], {})),
        ledger: new FixtureStatisticsLedger([]),
        repository,
        clock: new FixedClock(),
        ids: new SequentialIdGenerator(),
        maxSteps: 1,
      });
      const replay: ProgressEvent[] = [];
      fresh.subscribe(id, (e) => replay.push(e));
      await new Promise((r) => setTimeout(r, 5));
      expect(replay).toEqual([{ type: "final", id, dictamen: saved }]);
      expect(last(events).type).toBe("final");
    });

    it("rejects a duplicate id", async () => {
      const { app } = setup([...investigation, { content: draftJson() }], { ids: { next: () => "same" } });
      await app.start(CLAIM);
      await expect(app.start(CLAIM)).rejects.toThrow("already exists");
    });

    it("stops a verification that uses more model tokens than its cap, with an honest message", async () => {
      const usage = { inputTokens: 2500, outputTokens: 500 };
      const { app, repository, toolbox } = setup(
        [
          { toolCalls: [toolCall("t1", MCP_TOOL, { table: "65334" })], usage },
          { toolCalls: [toolCall("t2", MCP_TOOL, { table: "65334" })], usage },
          { content: draftJson(), usage },
        ],
        { maxTokensPerRun: 5000 },
      );
      const { id, events } = await run(app);
      const end = last(events);
      expect(end).toMatchObject({
        type: "error",
        message:
          "Esta verificación ha llegado al límite de uso del modelo y se ha detenido sin veredicto. Vuelve a intentarlo: cada investigación sigue su propio camino. Si se repite, escribe la afirmación de forma más concreta, con un periodo o un indicador.",
      });
      expect(events.some((e) => e.type === "drafted")).toBe(false);
      expect(await repository.get(id)).toBeNull();
      expect(await app.status(id)).toMatchObject({
        state: "failed",
        message: end.type === "error" ? end.message : "",
      });
      expect(toolbox.closed).toBe(true);
    });

    it("charges every model request to the daily budget and refuses to start once it is spent", async () => {
      const store = new MemoryUsageStore();
      const budget = await DailyBudget.open(store, new FixedClock(), {
        maxRunsPerDay: 1,
        maxUsdPerDay: 10,
        usdPerMillion: { input: 0.3, cachedInput: 0.006, output: 1.2 },
      });
      const usage = { inputTokens: 1_000_000, outputTokens: 0 };
      const { app } = setup(
        [...investigation.map((t) => ({ ...t, usage })), { content: draftJson(), usage }],
        { budget },
      );
      expect(last((await run(app)).events).type).toBe("final");
      expect(budget.totals().runs).toBe(1);
      expect(budget.totals().usd).toBeCloseTo(4 * 0.3, 10);
      await expect(app.start(CLAIM)).rejects.toBeInstanceOf(BudgetExhaustedError);
    });

    it("caps concurrent runs", async () => {
      const { app } = setup([() => new Promise(() => {})], { maxConcurrent: 1, timeoutMs: 50 });
      await app.start(CLAIM);
      await expect(app.start(CLAIM)).rejects.toBeInstanceOf(TooManyRunsError);
    });
  });

  describe("chart history and toolbox lifecycle", () => {
    const history: SeriesPoint[] = [
      { period: "2026T1", date: "2026-01-01", value: 10.83 },
      { period: "2026T2", date: "2026-04-01", value: 9.87 },
      { period: "2026T3", date: "2026-07-01", value: 10.18 },
    ];
    const finalOf = async (app: VerifyClaim) => {
      const end = last((await run(app)).events);
      if (end.type !== "final") throw new Error(`expected final, got ${end.type}`);
      return end.dictamen;
    };

    it("attaches the series history to verified citations", async () => {
      const { app } = setup([...investigation, { content: draftJson() }], {
        histories: { EPA452434: history },
      });
      const d = await finalOf(app);
      expect(d.citations.map((c) => c.series)).toEqual([history, history]);
    });

    it("attaches no history to citations the notary did not verify", async () => {
      const entries = [ledgerEntry(t3, { value: 10.5 }), ledgerEntry(t2)];
      const draft = draftJson();
      const { app } = setup([...investigation, { content: draft }, { content: draft }], {
        ledgerEntries: entries,
        histories: { EPA452434: history },
      });
      const d = await finalOf(app);
      expect(d.verdict).toBe("unverifiable");
      expect(d.citations.map((c) => [c.ref, c.series !== undefined])).toEqual([
        ["c1", false],
        ["c2", true],
      ]);
    });

    it("publishes the dictamen without a chart when history fails", async () => {
      const { app, ledger } = setup([...investigation, { content: draftJson() }], {
        histories: { EPA452434: history },
      });
      ledger.historyFails = true;
      const d = await finalOf(app);
      expect(d.verdict).toBe("justified");
      expect(d.citations.every((c) => c.series === undefined)).toBe(true);
    });

    it("opens one toolbox per run and closes it before drafting", async () => {
      const { app, toolbox, toolboxes } = setup([...investigation, { content: draftJson() }]);
      await run(app);
      expect(toolboxes.opened).toBe(1);
      expect(toolbox.closed).toBe(true);
    });

    it("closes the toolbox when the investigation fails", async () => {
      const { app, toolbox } = setup([
        () => {
          throw new Error("503 upstream");
        },
      ]);
      await run(app);
      expect(toolbox.closed).toBe(true);
    });

    it("reports a toolbox that cannot open as an error event", async () => {
      const broken: ResearchToolboxFactory = {
        open: async () => {
          throw new Error("Could not start the INE MCP server: spawn uvx ENOENT");
        },
      };
      const { logs, logger } = capture();
      const { app } = setup([], { toolboxes: broken, logger });
      const end = last((await run(app)).events);
      expect(end.type === "error" && end.message).toBe(GENERIC);
      expect(causeOf(logs)).toContain("INE MCP server");
    });

    it("shutdown aborts running verifications and waits for them", async () => {
      const blocked: ScriptedTurn = ({ signal }) =>
        new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted"))));
      const { app } = setup([blocked]);
      const { id } = await app.start(CLAIM);
      const done = collect(app, id);
      await new Promise((r) => setTimeout(r, 5));
      await app.shutdown(1000);
      const end = last(await done);
      expect(end.type).toBe("error");
    });
  });

  describe("limits and shutdown", () => {
    it("asks the model to cut a draft that cites too much", async () => {
      const cite = (i: number) => ({
        ref: `c${i}`,
        seriesCode: "EPA452434",
        period: "2026T3",
        value: 10.18,
        note: "",
      });
      const tooMany = draftJson({
        citations: Array.from({ length: 13 }, (_, i) => cite(i + 1)),
        computations: [],
        reasoning: "La tasa de paro fue 10,18 [c1].",
      });
      const { app, model } = setup([...investigation, { content: tooMany }, { content: draftJson() }]);
      const { events } = await run(app);
      expect(last(events).type).toBe("final");
      expect(last(model.requests).messages.at(-1)?.content).toContain("maximum is 12");
    });

    it("looks citations up at most 4 at a time", async () => {
      let inFlight = 0;
      let peak = 0;
      const slow: StatisticsLedger = {
        history: async () => [],
        lookup: async () => {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          await new Promise((r) => setTimeout(r, 5));
          inFlight -= 1;
          return ledgerEntry(t3);
        },
      };
      const citations = Array.from({ length: 12 }, (_, i) => ({
        ref: `c${i + 1}`,
        seriesCode: "EPA452434",
        period: "2026T3",
        value: 10.18,
        note: "",
      }));
      const draft = draftJson({ citations, computations: [], reasoning: "La tasa fue 10,18 [c1]." });
      const { app } = setup([...investigation, { content: draft }], { ledger: slow });
      const end = last((await run(app)).events);
      expect(end.type === "final" && end.dictamen.citations).toHaveLength(12);
      expect(peak).toBe(4);
    });

    it("shutdown waits for the toolbox of an aborted run to close", async () => {
      let closed = false;
      const toolbox = new FixtureResearchToolbox([], {});
      toolbox.close = async () => {
        await new Promise((r) => setTimeout(r, 60));
        closed = true;
      };
      const blocked: ScriptedTurn = ({ signal }) =>
        new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted"))));
      const { app } = setup([blocked], { toolbox });
      const { id } = await app.start(CLAIM);
      const done = collect(app, id);
      await new Promise((r) => setTimeout(r, 5));
      await app.shutdown(2000);
      expect(closed).toBe(true);
      expect(last(await done).type).toBe("error");
    });
  });
});
