import { describe, expect, it } from "vitest";
import type { Citation, Computation, Dictamen, TraceNode, TrailStep } from "../../src/domain/dictamen.js";
import type { Graph } from "../../web/src/trace/graph.js";
import {
  checkCalculations,
  checkCaps,
  checkCitations,
  checkCycles,
  checkGraph,
  checkIds,
  checkLabels,
  checkLive,
  checkObservations,
  checkParents,
  checkPeriods,
  checkProvenance,
  checkReachable,
  checkRecord,
  type Finding,
  graphOf,
  liveMetrics,
  nodesOf,
  periodKey,
  stepsOf,
} from "./checks.js";
import type { TimelineEvent, ToolResult } from "./record.js";

// A small, correct map: EPA > table 1 > "Sexo: Mujeres" > series S1 > two quarters > their difference.
const op: TraceNode = {
  id: "op:EPA",
  kind: "operation",
  label: "Encuesta de Población Activa",
  code: "EPA",
  parents: [],
};
const table: TraceNode = {
  id: "table:1",
  kind: "table",
  label: "Tasas de paro por sexo",
  code: "1",
  parents: ["op:EPA"],
};
const variable: TraceNode = { id: "var:1:2", kind: "variable", label: "Sexo: Mujeres", parents: ["table:1"] };
const series: TraceNode = {
  id: "series:S1",
  kind: "series",
  label: "Tasa de paro. Mujeres.",
  code: "S1",
  parents: ["table:1", "var:1:2"],
};
const obs = (period: string, value: number, extra: Partial<TraceNode> = {}): TraceNode => ({
  id: `obs:S1@${period}`,
  kind: "observation",
  label: period,
  code: period,
  parents: ["series:S1"],
  value,
  unit: "Tasas",
  scale: "",
  period,
  ...extra,
});
const q2 = obs("2026T2", 11);
const q3 = obs("2026T3", 10.5);
const calc: TraceNode = {
  id: "calc:1",
  kind: "calculation",
  label: "Diferencia",
  parents: [q2.id, q3.id],
  value: -0.5,
};

const step = (tool: string, nodes: TraceNode[]): TrailStep => ({
  at: "2026-11-28T10:00:00Z",
  kind: "tool_result",
  summary: "x",
  tool,
  nodes,
});
const cite = (ref: string, n: TraceNode): Citation => ({
  ref,
  observation: {
    seriesCode: "S1",
    seriesName: series.label,
    period: n.period as string,
    date: "2026-07-01",
    value: n.value as number,
    unit: "Tasas",
    scale: "",
    tableId: "1",
  },
  apiUrl: "",
  ineUrl: "",
  note: "",
});
const k1: Computation = {
  ref: "k1",
  kind: "difference",
  inputs: ["c1", "c2"],
  result: -0.5,
  label: "Variación",
};

function dictamen(over: Partial<Dictamen> = {}): Dictamen {
  return {
    id: "d1",
    claim: "El paro de las mujeres bajó",
    verdict: "justified",
    headline: "",
    reasoning: "",
    citations: [cite("c1", q2), cite("c2", q3)],
    computations: [k1],
    caveats: [],
    trail: [
      step("ine_select_multiple_tables", [op]),
      step("ine_select_multiple_table_groups", [table]),
      step("ine_select_multiple_table_data", [variable, series, q3, q2]),
      step("calcular", [calc]),
    ],
    objections: [],
    model: "test",
    createdAt: "2026-11-28T10:00:00Z",
    durationMs: 1000,
    ...over,
  };
}

const tools: ToolResult[] = [
  { tool: "ine_select_multiple_tables", content: '{"operations":[{"Codigo":"EPA"}],"tables":[{"Id":1}]}' },
  { tool: "ine_select_multiple_values", content: '{"values":[{"Nombre":"Mujeres"}]}' },
  {
    tool: "ine_select_multiple_table_data",
    content:
      '{"resultados":[{"series":[{"codigo":"S1","datos":[{"periodo":"2026T3"},{"periodo":"2026T2"}]}]}]}',
  },
];

const timeline: TimelineEvent[] = [
  { t: 0, type: "started" },
  ...dictamen().trail.map((s, i) => ({
    t: 1000 * (i + 1),
    type: "trail" as const,
    nodes: (s.nodes ?? []).map((n) => ({ id: n.id, kind: n.kind, label: n.label, parents: [...n.parents] })),
  })),
  { t: 6000, type: "final", verdict: "justified" },
];

const checks = (fs: readonly Finding[]): string[] => fs.map((f) => f.check);

describe("the reference map", () => {
  it("passes every structural check", () => {
    const r = checkRecord(dictamen(), timeline, tools);
    expect(r.findings).toEqual([]);
    expect(r.counts.nodes).toBe(7);
  });
});

describe("node set", () => {
  it("flags a duplicate id, a wrong prefix and an operation with parents", () => {
    expect(checks(checkIds([op, op]))).toEqual(["duplicate-id"]);
    expect(checks(checkIds([{ ...table, id: "tbl:1" }]))).toEqual(["kind-prefix"]);
    expect(checks(checkIds([{ ...op, parents: ["table:1"] }]))).toEqual(["operation-has-parents"]);
    expect(checkIds([op, table, variable, series, q2, q3, calc])).toEqual([]);
  });

  it("flags a missing parent and a parent emitted after its child", () => {
    expect(checks(checkParents(stepsOf(dictamen({ trail: [step("t", [table])] }))))).toEqual([
      "parent-missing",
    ]);
    const late = dictamen({ trail: [step("t", [table]), step("t", [op])] });
    expect(checks(checkParents(stepsOf(late)))).toEqual(["parent-after-child"]);
    expect(checkParents(stepsOf(dictamen()))).toEqual([]);
  });

  it("flags a cycle", () => {
    const a: TraceNode = { ...table, id: "table:a", parents: ["table:b"] };
    const b: TraceNode = { ...table, id: "table:b", parents: ["table:a"] };
    const found = checkCycles([op, a, b]);
    expect(checks(found)).toEqual(["cycle"]);
    expect(found[0]?.ids).toEqual(expect.arrayContaining(["table:a", "table:b"]));
    expect(checkCycles(nodesOf(dictamen()))).toEqual([]);
  });

  it("flags nodes that climb to no operation", () => {
    const loose = { ...table, parents: [] };
    const found = checkReachable([op, loose, { ...series, parents: ["table:1"] }]);
    expect(checks(found)).toEqual(["unrooted-node"]);
    expect(found[0]?.ids).toEqual(["table:1", "series:S1"]);
    expect(checkReachable(nodesOf(dictamen()))).toEqual([]);
  });

  it("flags every cap of the contract", () => {
    const many = Array.from(
      { length: 13 },
      (_, i): TraceNode => ({ ...series, id: `series:X${i}`, code: `X${i}` }),
    );
    expect(checks(checkCaps([{ step: 1, nodes: many }]))).toContain("cap-series");
    const long = Array.from({ length: 17 }, (_, i) => obs(String(2000 + i), i));
    expect(checks(checkCaps([{ step: 1, nodes: long }]))).toEqual(["cap-observations"]);
    const huge = Array.from({ length: 151 }, (_, i): TraceNode => ({ ...op, id: `op:${i}` }));
    expect(checks(checkCaps([{ step: 1, nodes: huge }]))).toEqual(["cap-nodes"]);
    expect(checkCaps(stepsOf(dictamen()))).toEqual([]);
    // Cited figures placed after the notary may go past the cap: they are only known at the end.
    expect(
      checkCaps([
        { step: 1, nodes: long.slice(0, 16) },
        { step: 2, kind: "note", nodes: long.slice(16) },
      ]),
    ).toEqual([]);
  });

  it("flags empty, raw JSON, code-only and very long labels", () => {
    expect(checks(checkLabels([{ ...table, label: " " }]))).toEqual(["label-empty"]);
    expect(checks(checkLabels([{ ...table, label: '{"Id":1}' }]))).toEqual(["label-raw-json"]);
    expect(checks(checkLabels([{ ...series, label: "EPA452434" }]))).toEqual(["label-code-only"]);
    expect(checks(checkLabels([{ ...series, label: "x".repeat(141) }]))).toEqual(["label-long"]);
    // A period is the right name for an observation.
    expect(checkLabels(nodesOf(dictamen()))).toEqual([]);
  });
});

describe("periods", () => {
  it("reads INE period labels", () => {
    expect(periodKey("2026T3")).toEqual([2026, 7]);
    expect(periodKey("2025M10")).toEqual([2025, 10]);
    expect(periodKey("2025S2")).toEqual([2025, 7]);
    expect(periodKey("2025")).toEqual([2025, 0]);
    expect(periodKey("2025T5")).toBeNull();
    expect(periodKey("2025-10")).toBeNull();
  });

  it("flags malformed periods, mixed frequencies and a text order that is not time order", () => {
    expect(checks(checkPeriods([obs("2026X1", 1)]))).toEqual(["period-malformed"]);
    expect(checks(checkPeriods([obs("2025", 1), obs("2025T1", 2)]))).toEqual(["period-mixed-frequency"]);
    // Unpadded months sort "2025M10" before "2025M9" as text.
    expect(checks(checkPeriods([obs("2025M9", 1), obs("2025M10", 2)]))).toEqual(["period-text-order"]);
    expect(checkPeriods([obs("2025M09", 1), obs("2025M10", 2)])).toEqual([]);
  });
});

describe("observations", () => {
  it("flags the same figure drawn from two series with one name, and a series with mixed units", () => {
    const twin: TraceNode = { ...series, id: "series:S2", code: "S2" };
    const twinObs: TraceNode = { ...q3, id: "obs:S2@2026T3", parents: ["series:S2"] };
    expect(checks(checkObservations([series, twin, q3, twinObs]))).toEqual(["duplicate-observation"]);
    expect(checks(checkObservations([series, q2, { ...q3, unit: "Personas" }]))).toEqual([
      "series-mixed-units",
    ]);
    expect(checkObservations(nodesOf(dictamen()))).toEqual([]);
  });

  it("flags stations absent from the tool output the model read", () => {
    const hidden = checkProvenance([series], [{ tool: "x", content: '{"codigo":"OTHER"}' }]);
    expect(checks(hidden)).toEqual(["node-not-in-tool-output"]);
    const period = checkProvenance(
      [series, q3],
      [{ tool: "x", content: '{"codigo":"S1","datos":[{"periodo":"2026T2"}]}' }],
    );
    expect(checks(period)).toEqual(["observation-not-in-tool-output"]);
    expect(checkProvenance(nodesOf(dictamen()), tools)).toEqual([]);
  });
});

describe("citations and calculations", () => {
  it("flags a cited figure missing from the trail, and one whose value differs", () => {
    const off = dictamen({ trail: dictamen().trail.slice(0, 2) });
    expect(checks(checkCitations(off, nodesOf(off)))).toEqual([
      "citation-off-trail",
      "citation-series-off-trail",
    ]);
    const d = dictamen();
    expect(
      checks(
        checkCitations(
          d,
          nodesOf(d).map((n) => (n.id === q3.id ? { ...n, value: 9 } : n)),
        ),
      ),
    ).toEqual(["citation-value-mismatch"]);
    expect(checkCitations(d, nodesOf(d))).toEqual([]);
  });

  it("checks the finished map's calculation stations: fed by exactly their inputs, none stray", () => {
    const d = dictamen();
    // The web derives them from the computations, so the trail's guesses do not matter.
    const oneParent = nodesOf(d).map((n) => (n.id === "calc:1" ? { ...n, parents: [q3.id] } : n));
    expect(checkCalculations(d, oneParent)).toEqual([]);
    expect(checkCalculations(d, nodesOf(d))).toEqual([]);
    // A map drawn the old way (trail parents, k<n> paired with calc:<n>) is caught.
    const g = graphOf(d);
    const wrong = { ...g, edges: g.edges.filter((e) => e.from !== q2.id || e.to !== "calc:1") };
    expect(checks(checkCalculations(d, nodesOf(d), wrong))).toEqual([
      "calc-parents-not-inputs",
      "calc-drawn-vs-computations",
    ]);
    const stray = {
      ...g,
      nodes: [
        ...g.nodes,
        { id: "calc:2", kind: "calculation" as const, label: "Diferencia", ops: [], cited: false },
      ],
    };
    expect(checks(checkCalculations(d, nodesOf(d), stray))).toEqual([
      "calc-drawn-vs-computations",
      "calc-stray-station",
    ]);
    const twice = {
      ...g,
      nodes: g.nodes
        .map((n) => (n.id === "calc:2" ? n : n))
        .concat({ ...(g.nodes.find((n) => n.id === "calc:1") as (typeof g.nodes)[number]), id: "calc:9" }),
    };
    expect(checks(checkCalculations(d, nodesOf(d), twice))).toEqual([
      "calc-misnumbered",
      "calc-drawn-vs-computations",
    ]);
  });

  it("reports the live effects: a sign that flips at the end, a computation no live station announced", () => {
    const d = dictamen();
    const reversed = nodesOf(d).map((n) => (n.id === "calc:1" ? { ...n, value: 0.5 } : n));
    expect(checks(checkCalculations(d, reversed))).toEqual(["calc-sign-flips"]);
    const other = nodesOf(d).map((n) => (n.id === "calc:1" ? { ...n, value: 4.2 } : n));
    expect(checks(checkCalculations(d, other))).toEqual(["calc-not-on-trail", "calc-uncited"]);
  });

  it("flags computations never drawn, calculator nodes nobody cites and mixed units", () => {
    const d = dictamen();
    expect(
      checks(
        checkCalculations(
          d,
          nodesOf(d).filter((n) => n.kind !== "calculation"),
        ),
      ),
    ).toEqual(["calc-not-on-trail"]);
    expect(checks(checkCalculations(dictamen({ computations: [] }), nodesOf(d)))).toEqual(["calc-uncited"]);
    const persons = { ...cite("c2", q3), observation: { ...cite("c2", q3).observation, unit: "Personas" } };
    expect(checks(checkCalculations(dictamen({ citations: [cite("c1", q2), persons] }), nodesOf(d)))).toEqual(
      ["calc-mixed-units"],
    );
  });
});

describe("the drawn graph", () => {
  const base = (over: Partial<Graph>): Graph => ({
    nodes: [],
    edges: [],
    lines: new Map(),
    final: null,
    ...over,
  });
  const g = (id: string, kind: Graph["nodes"][number]["kind"]): Graph["nodes"][number] => ({
    id,
    kind,
    label: id,
    ops: [],
    cited: false,
  });

  it("flags dangling edges, cycles and cited figures that never reach the verdict", () => {
    const d = dictamen({ computations: [] });
    const nodes = [
      g("op:EPA", "operation"),
      g(q2.id, "observation"),
      g(q3.id, "observation"),
      g("verdict", "verdict"),
    ];
    const edges = [
      { from: "op:EPA", to: q2.id, ops: [] },
      { from: "op:EPA", to: q3.id, ops: [] },
      { from: q2.id, to: "verdict", ops: [] },
    ];
    expect(checks(checkGraph(base({ nodes, edges }), d, new Set(nodes.map((n) => n.id))))).toEqual([
      "cited-not-reaching-verdict",
    ]);
    const dangling = [...edges, { from: q3.id, to: "nowhere", ops: [] }];
    expect(checks(checkGraph(base({ nodes, edges: dangling }), d, new Set()))).toContain(
      "graph-dangling-edge",
    );
    const loop = [...edges, { from: q3.id, to: "verdict", ops: [] }, { from: q2.id, to: "op:EPA", ops: [] }];
    expect(checks(checkGraph(base({ nodes, edges: loop }), d, new Set(nodes.map((n) => n.id))))).toEqual([
      "graph-cycle",
    ]);
  });

  it("flags the placeholder table the web adds for a figure the trail never drew, which starts no line", () => {
    const d = dictamen({ trail: [step("t", [op])] });
    const found = checks(checkGraph(graphOf(d), d, new Set(nodesOf(d).map((n) => n.id))));
    expect(found).toContain("graph-placeholder-table");
    expect(found).toContain("graph-line-without-operation");
  });

  it("keeps a series in time order and flags a drawn line that runs back in time", () => {
    const d = dictamen();
    const later = obs("2026T4", 10.1);
    const withLater = dictamen({
      trail: [
        ...d.trail.slice(0, 2),
        step("ine_select_multiple_table_data", [variable, series, q3, q2, later]),
        d.trail[3] as TrailStep,
      ],
    });
    const ids = new Set(nodesOf(withLater).map((n) => n.id));
    // q2, q3 (both cited), later: in time order; q3's line to the result is left to a side lane.
    const g = graphOf(withLater);
    expect(checks(checkGraph(g, withLater, ids))).toEqual(["feeder-before-later-stops"]);
    expect(g.edges.find((e) => e.chain && e.to === later.id)?.from).toBe(q3.id);
    // A column with the cited stops moved last (later, q2, q3) runs back in time.
    const citedLast = {
      ...g,
      edges: [
        ...g.edges.filter((e) => !e.chain && !(e.from === series.id)),
        { from: series.id, to: later.id, ops: [] },
        { from: later.id, to: q2.id, ops: [], chain: true },
        { from: q2.id, to: q3.id, ops: [], chain: true },
      ],
    };
    const found = checkGraph(citedLast, withLater, ids);
    expect(checks(found)).toEqual(["drawn-series-runs-back-in-time"]);
    expect(found[0]?.ids).toEqual([`${later.id}>${q2.id}`]);
  });

  it("flags an operation no line leaves", () => {
    const lone: TraceNode = { ...op, id: "op:IDB", code: "IDB", label: "Indicadores Demográficos Básicos" };
    const d = dictamen();
    const withLone = dictamen({ trail: [step("t", [lone]), ...d.trail] });
    // A finished map with figures keeps only the route to them: the unused operation is not drawn.
    expect(checkGraph(graphOf(withLone), withLone, new Set(nodesOf(withLone).map((n) => n.id)))).toEqual([]);
    expect(graphOf(withLone).nodes.some((n) => n.id === "op:IDB")).toBe(false);
    // A map with no figure keeps the whole exploration, so the check still sees it.
    const g = graphOf(withLone);
    const drawn = {
      ...g,
      nodes: [
        ...g.nodes,
        { id: "op:IDB", kind: "operation" as const, label: "IDB", ops: ["IDB"], cited: false },
      ],
    };
    const found = checkGraph(drawn, withLone, new Set(nodesOf(withLone).map((n) => n.id)));
    expect(checks(found)).toEqual(["graph-dead-end"]);
    expect(found[0]?.ids).toEqual(["op:IDB"]);
  });

  it("flags an empty map and a dotted ending", () => {
    const d = dictamen({ trail: [], citations: [], computations: [], verdict: "unverifiable" });
    expect(checks(checkGraph(graphOf(d), d, new Set()))).toEqual(["map-empty"]);
    const unfed = dictamen({ citations: [], computations: [], verdict: "unverifiable" });
    expect(checks(checkGraph(graphOf(unfed), unfed, new Set(nodesOf(unfed).map((n) => n.id))))).toEqual([
      "verdict-unfed",
    ]);
  });

  it("draws the reference map with every cited figure reaching the verdict", () => {
    const d = dictamen();
    expect(checkGraph(graphOf(d), d, new Set(nodesOf(d).map((n) => n.id)))).toEqual([]);
  });
});

describe("live growth", () => {
  const node = (id: string, label = id) => ({ id, kind: "operation", label, parents: [] as string[] });

  it("measures the first node, the longest stretch without a node and without any event", () => {
    const m = liveMetrics([
      { t: 0, type: "started" },
      { t: 2000, type: "trail" },
      { t: 9000, type: "trail", nodes: [node("op:A")] },
      { t: 30_000, type: "trail", nodes: [node("op:B")] },
      { t: 40_000, type: "final" },
    ]);
    expect(m).toEqual({
      firstNodeMs: 9000,
      maxNodeGapMs: 21_000,
      maxEventGapMs: 21_000,
      tailMs: 10_000,
      totalMs: 40_000,
    });
  });

  it("flags a node sent twice, a relabelled node and a live map that differs from the permalink", () => {
    const tl: TimelineEvent[] = [
      { t: 0, type: "started" },
      { t: 100, type: "trail", nodes: [node("op:EPA", "A")] },
      { t: 200, type: "trail", nodes: [node("op:EPA", "B"), node("op:GONE")] },
      { t: 300, type: "final" },
    ];
    const found = checks(checkLive(tl, [op]));
    expect(found).toEqual(["live-repeated-node", "live-relabelled", "live-differs-from-permalink"]);
  });

  it("flags a slow first node, a long gap without nodes and a long silence", () => {
    const tl: TimelineEvent[] = [
      { t: 0, type: "started" },
      { t: 16_000, type: "trail", nodes: [node("op:EPA", op.label)] },
      { t: 40_000, type: "final" },
    ];
    expect(checks(checkLive(tl, [op]))).toEqual(["live-slow-first-node", "live-node-gap", "live-event-gap"]);
    expect(
      checks(
        checkLive(
          [
            { t: 0, type: "started" },
            { t: 10, type: "final" },
          ],
          [],
        ),
      ),
    ).toEqual(["live-no-node"]);
  });
});
