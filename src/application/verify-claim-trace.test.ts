import { describe, expect, it } from "vitest";
import { ledgerEntry, mcpObservations } from "../../test/support/ine-fixtures.js";
import {
  FixedClock,
  FixtureResearchToolbox,
  FixtureStatisticsLedger,
  FixtureToolboxFactory,
  MemoryDictamenRepository,
  ScriptedReasoningModel,
  SequentialIdGenerator,
  toolCall,
} from "../adapters/driven/memory/index.js";
import type { TraceNode } from "../domain/dictamen.js";
import type { ProgressEvent } from "./ports/index.js";
import { MAX_LABEL_LENGTH, MAX_TOOL_NAME_LENGTH, MAX_TRACE_NODES, VerifyClaim } from "./verify-claim.js";

const { t3, t2 } = mcpObservations();
const TOOL = "ine_select_multiple_table_data";

const series: TraceNode = {
  id: "series:EPA452434",
  kind: "series",
  label: t3.seriesName,
  code: "EPA452434",
  parents: ["table:65334"],
};
const obs = (o: typeof t3): TraceNode => ({
  id: `obs:EPA452434@${o.period}`,
  kind: "observation",
  label: o.period,
  code: o.period,
  parents: [series.id],
  value: o.value,
});
const table: TraceNode = {
  id: "table:65334",
  kind: "table",
  label: "Tasas de paro",
  code: "65334",
  parents: [],
};
const fromIne = [table, series, obs(t3), obs(t2)];

const draft = JSON.stringify({
  verdict: "justified",
  headline: "El paro supera el 10 %",
  reasoning: "La tasa de paro fue 10,18 en 2026T3 [c1].",
  citations: [
    { ref: "c1", seriesCode: "EPA452434", period: "2026T3", value: 10.18, note: "Último trimestre" },
  ],
  computations: [],
  caveats: [],
});

async function runWith(toolOutcomes: TraceNode[][]) {
  let call = 0;
  const toolbox = new FixtureResearchToolbox([{ name: TOOL, description: "d", parameters: {} }], {
    [TOOL]: () => ({
      content: "x",
      observations: [t3, t2],
      summary: "Extraigo datos",
      isError: false,
      nodes: toolOutcomes[call++] ?? [],
    }),
  });
  const repository = new MemoryDictamenRepository();
  const app = new VerifyClaim({
    model: new ScriptedReasoningModel([
      { toolCalls: [toolCall("a", TOOL, {})] },
      { toolCalls: [toolCall("b", TOOL, {})] },
      { toolCalls: [toolCall("c", "calcular", { kind: "difference", values: [9.87, 10.18] })] },
      { toolCalls: [toolCall("d", "calcular", { kind: "ratio", values: [10.18, 10.18] })] },
      { content: "Listo." },
      { content: draft },
    ]),
    toolboxes: new FixtureToolboxFactory(() => toolbox),
    ledger: new FixtureStatisticsLedger([ledgerEntry(t3), ledgerEntry(t2)]),
    repository,
    clock: new FixedClock(),
    ids: new SequentialIdGenerator(),
    maxSteps: 8,
  });
  const { id } = await app.start("El paro en España supera el 10 %");
  const events = await new Promise<ProgressEvent[]>((resolve) => {
    const seen: ProgressEvent[] = [];
    app.subscribe(id, (e) => {
      seen.push(e);
      if (e.type === "final" || e.type === "error") resolve(seen);
    });
  });
  return { id, events, repository };
}

const nodesOf = (events: ProgressEvent[]) =>
  events.flatMap((e) => (e.type === "trail" ? (e.step.nodes ?? []) : []));

describe("trace nodes in VerifyClaim", () => {
  it("carries the toolbox nodes in trail events and persists them in the dictamen", async () => {
    const { id, events, repository } = await runWith([fromIne, fromIne]);
    const withNodes = events.flatMap((e) => (e.type === "trail" && e.step.nodes ? [e.step] : []));
    expect(withNodes[0]).toMatchObject({ kind: "tool_result", tool: TOOL });
    expect(withNodes[0]?.nodes?.map((n) => n.id)).toEqual([
      "table:65334",
      "series:EPA452434",
      "obs:EPA452434@2026T3",
      "obs:EPA452434@2026T2",
    ]);

    const saved = await repository.get(id);
    expect(saved?.trail.flatMap((s) => s.nodes ?? [])).toEqual([
      ...fromIne,
      expect.objectContaining({ id: "calc:1" }),
      expect.objectContaining({ id: "calc:2" }),
    ]);
  });

  it("reports each node id once per dictamen, even if the adapter repeats it", async () => {
    const ids = nodesOf((await runWith([fromIne, fromIne])).events).map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("puts a calculation on the map, linked to the observations it used", async () => {
    const nodes = nodesOf((await runWith([fromIne])).events);
    expect(nodes.find((n) => n.id === "calc:1")).toEqual({
      id: "calc:1",
      kind: "calculation",
      label: "Diferencia",
      parents: ["obs:EPA452434@2026T2", "obs:EPA452434@2026T3"],
      value: 0.31,
    });
    // Same value for both inputs: one parent, not a duplicate edge.
    expect(nodes.find((n) => n.id === "calc:2")?.parents).toEqual(["obs:EPA452434@2026T3"]);
  });

  it("draws no calculation that descends from no observation on the map", async () => {
    const nodes = nodesOf((await runWith([[]])).events);
    expect(nodes.filter((n) => n.kind === "calculation")).toEqual([]);
  });

  it("places a cited figure the caps left off the map at the end, from the case file", async () => {
    // The adapter drew only 2026T2 (as if the 16-observation cap had kept other periods); c1 is 2026T3.
    const { events, id, repository } = await runWith([[table, series, obs(t2)]]);
    const steps = events.flatMap((e) => (e.type === "trail" ? [e.step] : []));
    const last = steps.at(-1);
    expect(last).toMatchObject({ kind: "note", summary: "Añado al mapa las cifras citadas que faltaban" });
    expect(last?.nodes).toEqual([
      {
        id: "obs:EPA452434@2026T3",
        kind: "observation",
        label: "2026T3",
        code: "2026T3",
        parents: ["series:EPA452434"],
        value: 10.18,
        unit: t3.unit,
        scale: t3.scale,
        period: "2026T3",
      },
    ]);
    // Sent after the notary, before the verdict, and persisted with the trail.
    const at = events.findIndex((e) => e.type === "trail" && e.step === last);
    expect(events.findIndex((e) => e.type === "notary")).toBeLessThan(at);
    expect(events.at(-1)?.type).toBe("final");
    expect((await repository.get(id))?.trail.at(-1)?.nodes).toEqual(last?.nodes);
  });

  it("adds no figure that is already on the map, and none whose series it never drew", async () => {
    const drawn = nodesOf((await runWith([fromIne])).events);
    expect(drawn.filter((n) => n.id === "obs:EPA452434@2026T3")).toHaveLength(1);
    // Neither the table nor the series is on the map: nothing to hang the figure from.
    const bare = nodesOf((await runWith([[]])).events);
    expect(bare).toEqual([]);
  });

  it("draws what the toolbox announces when a call starts, before its result", async () => {
    const op: TraceNode = { id: "op:EPA", kind: "operation", label: "EPA", code: "EPA", parents: [] };
    const toolbox = Object.assign(
      new FixtureResearchToolbox([{ name: TOOL, description: "d", parameters: {} }], {
        [TOOL]: { content: "x", observations: [], summary: "Busco tablas", isError: false },
      }),
      { announce: (name: string) => (name === TOOL ? [op] : []) },
    );
    const app = new VerifyClaim({
      model: new ScriptedReasoningModel([
        { toolCalls: [toolCall("a", TOOL, {}), toolCall("b", "calcular", { kind: "sum", values: [1, 2] })] },
        { content: "Listo." },
        { content: JSON.stringify({ ...JSON.parse(draft), verdict: "unverifiable", citations: [] }) },
      ]),
      toolboxes: new FixtureToolboxFactory(() => toolbox),
      ledger: new FixtureStatisticsLedger([]),
      repository: new MemoryDictamenRepository(),
      clock: new FixedClock(),
      ids: new SequentialIdGenerator(),
      maxSteps: 4,
    });
    const { id } = await app.start("El paro en España supera el 10 %");
    const events = await new Promise<ProgressEvent[]>((resolve) => {
      const seen: ProgressEvent[] = [];
      app.subscribe(id, (e) => {
        seen.push(e);
        if (e.type === "final" || e.type === "error") resolve(seen);
      });
    });
    const steps = events.flatMap((e) => (e.type === "trail" ? [e.step] : []));
    expect(steps[0]).toMatchObject({ kind: "tool_call", tool: TOOL, nodes: [op] });
    expect(steps.filter((s) => s.nodes?.length).map((s) => s.kind)).toEqual(["tool_call"]);
  });

  it("caps the map per dictamen and never leaves a node without its parents", async () => {
    // 1 root and 300 leaves under it, then leaves under leaves that the cap will have dropped.
    const root: TraceNode = { id: "op:X", kind: "operation", label: "X", parents: [] };
    const leaves = Array.from(
      { length: 300 },
      (_, i): TraceNode => ({ id: `series:S${i}`, kind: "series", label: `S${i}`, parents: ["op:X"] }),
    );
    const orphan: TraceNode = { id: "obs:S299@1", kind: "observation", label: "1", parents: ["series:S299"] };
    const { events, id, repository } = await runWith([[root, ...leaves], [orphan]]);
    const nodes = nodesOf(events);
    expect(nodes).toHaveLength(MAX_TRACE_NODES);
    expect(nodes.some((n) => n.id === orphan.id)).toBe(false);
    const ids = new Set(nodes.map((n) => n.id));
    for (const n of nodes) for (const p of n.parents) expect(ids.has(p)).toBe(true);
    expect((await repository.get(id))?.trail.flatMap((s) => s.nodes ?? [])).toHaveLength(MAX_TRACE_NODES);
  });

  it("caps the INE labels that reach the trail", async () => {
    const huge = { ...table, label: "Tabla ".repeat(1000) };
    const { events } = await runWith([[huge, series, obs(t3), obs(t2)]]);
    const label = nodesOf(events).find((n) => n.id === table.id)?.label ?? "";
    expect(label).toHaveLength(MAX_LABEL_LENGTH);
    expect(label.endsWith("…")).toBe(true);
  });

  it("caps a model-written tool name in the trail", async () => {
    const name = `ine_${"x".repeat(5000)}`;
    const app = new VerifyClaim({
      model: new ScriptedReasoningModel([
        { toolCalls: [toolCall("a", name, {})] },
        { content: "Listo." },
        { content: draft },
      ]),
      toolboxes: new FixtureToolboxFactory(
        () => new FixtureResearchToolbox([{ name: TOOL, description: "d", parameters: {} }], {}),
      ),
      ledger: new FixtureStatisticsLedger([ledgerEntry(t3), ledgerEntry(t2)]),
      repository: new MemoryDictamenRepository(),
      clock: new FixedClock(),
      ids: new SequentialIdGenerator(),
      maxSteps: 4,
    });
    const { id } = await app.start("El paro en España supera el 10 %");
    const steps = await new Promise<ProgressEvent[]>((resolve) => {
      const seen: ProgressEvent[] = [];
      app.subscribe(id, (e) => {
        seen.push(e);
        if (e.type === "final" || e.type === "error") resolve(seen);
      });
    });
    const trail = steps.flatMap((e) => (e.type === "trail" ? [e.step] : []));
    const calls = trail.filter((s) => s.tool !== undefined);
    expect(calls.length).toBeGreaterThan(0);
    for (const s of calls) {
      expect(s.tool?.length).toBeLessThanOrEqual(MAX_TOOL_NAME_LENGTH);
      expect(s.summary.length).toBeLessThanOrEqual(MAX_TOOL_NAME_LENGTH + 40);
    }
  });
});
