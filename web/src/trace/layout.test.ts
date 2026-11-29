import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Dictamen, TraceNode } from "../types";
import { buildGraph, type GNode, type Graph, VERDICT_ID } from "./graph";
import { CALCS_PER_ROW, layout } from "./layout";

// Shape of a real run: one table, two series sharing a value, a calculation joining both, and a
// table that was opened and not used.
const n = (
  id: string,
  kind: TraceNode["kind"],
  parents: string[],
  extra: Partial<TraceNode> = {},
): TraceNode => ({ id, kind, label: id, parents, ...extra });
const nodes: TraceNode[] = [
  n("op:EPA", "operation", []),
  n("table:65219", "table", ["op:EPA"]),
  n("table:4247", "table", ["op:EPA"]),
  n("var:65219:452", "variable", ["table:65219"]),
  n("var:65219:453", "variable", ["table:65219"]),
  n("var:65219:10559", "variable", ["table:65219"]),
  n("series:A", "series", ["table:65219", "var:65219:452", "var:65219:10559"]),
  n("series:B", "series", ["table:65219", "var:65219:453", "var:65219:10559"]),
  n("obs:A@2026T3", "observation", ["series:A"], { value: 9.2, unit: "Tasas", scale: "", period: "2026T3" }),
  n("obs:B@2026T3", "observation", ["series:B"], {
    value: 11.28,
    unit: "Tasas",
    scale: "",
    period: "2026T3",
  }),
  n("calc:1", "calculation", ["obs:A@2026T3", "obs:B@2026T3"], { value: 2.08, label: "Diferencia" }),
];

describe("trace layout", () => {
  const graph = buildGraph({ nodes });
  for (const horizontal of [true, false]) {
    it(`is deterministic and keeps stations apart (${horizontal ? "horizontal" : "vertical"})`, () => {
      const cfg = { horizontal, mini: false, available: 375 };
      const a = layout(graph, cfg);
      expect(layout(graph, cfg)).toEqual(a);
      expect(a.nodes).toHaveLength(graph.nodes.length);
      for (const p of a.nodes) {
        expect(p.x).toBeGreaterThanOrEqual(0);
        expect(p.y).toBeGreaterThanOrEqual(0);
        expect(p.x).toBeLessThanOrEqual(a.width);
        expect(p.y).toBeLessThanOrEqual(a.height);
      }
      const spots = new Set(a.nodes.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`));
      expect(spots.size).toBe(a.nodes.length);
    });
  }

  it("moves forward along the journey: every station sits further on than its parents", () => {
    const a = layout(graph, { horizontal: true, mini: false, available: 1200 });
    const x = new Map(a.nodes.map((p) => [p.node.id, p.x]));
    for (const e of graph.edges) expect(x.get(e.from) as number).toBeLessThan(x.get(e.to) as number);
  });

  it("bundles chosen values on a trunk: shared ones first, the rest branch, no loops", () => {
    const edges = graph.edges.map((e) => `${e.from}>${e.to}`);
    expect(edges).toContain("table:65219>var:65219:10559");
    expect(edges).toContain("var:65219:10559>var:65219:452");
    expect(edges).toContain("var:65219:10559>var:65219:453");
    expect(edges).toContain("var:65219:452>series:A");
    expect(edges).toContain("var:65219:453>series:B");
    expect(edges).not.toContain("table:65219>var:65219:452");
    expect(edges).not.toContain("var:65219:10559>series:A");
  });

  it("gives each operation its own line colour", () => {
    const three = buildGraph({
      nodes: [n("op:MNP", "operation", []), n("op:IDB", "operation", []), n("op:EPA", "operation", [])],
    });
    expect(new Set(three.lines.values()).size).toBe(3);
  });
});

describe("dense series", () => {
  const months = Array.from({ length: 12 }, (_, i) => `2025M${String(i + 1).padStart(2, "0")}`);
  const ids = months.map((m) => `obs:S@${m}`);
  const dense: TraceNode[] = [
    n("op:MNP", "operation", []),
    n("table:1", "table", ["op:MNP"]),
    n("series:S", "series", ["table:1"]),
    ...months.map((m, i) =>
      n(`obs:S@${m}`, "observation", ["series:S"], {
        value: 300 + i,
        unit: "Personas",
        scale: "",
        period: m,
      }),
    ),
    n("calc:1", "calculation", ids, { value: 3666, label: "Suma" }),
  ];
  const dictamen = {
    id: "d",
    claim: "c",
    verdict: "justified",
    headline: "h",
    reasoning: "r [c1] [k1]",
    citations: [
      {
        ref: "c1",
        observation: {
          seriesCode: "S",
          seriesName: "S",
          period: "2025M12",
          date: "2025-12-01",
          value: 311,
          unit: "Personas",
          scale: "",
          tableId: "1",
        },
        apiUrl: "https://x",
        ineUrl: "https://x",
        note: "",
      },
    ],
    computations: [{ ref: "k1", kind: "sum", inputs: ["c1"], result: 3666, label: "Suma" }],
    caveats: [],
    trail: [],
    objections: [],
    model: "m",
    createdAt: "2026-01-01T00:00:00Z",
    durationMs: 1,
  } as Dictamen;

  it("collapses the uncited run into one range station and keeps the cited stop", () => {
    const g = buildGraph({ nodes: dense, dictamen });
    const ranges = g.nodes.filter((x) => x.members);
    expect(ranges).toHaveLength(1);
    expect(ranges[0]?.members).toHaveLength(11);
    expect(ranges[0]?.period).toBe("2025M01 a 2025M11");
    expect(g.nodes.filter((x) => x.kind === "observation")).toHaveLength(2);
    const edges = g.edges.map((e) => `${e.from}>${e.to}`);
    const range = ranges[0]?.id as string;
    expect(edges).toContain(`series:S>${range}`);
    // The computation's only input is c1: the uncited run does not feed it, whatever the trail guessed.
    expect(edges.filter((e) => e.endsWith(">calc:1"))).toEqual(["obs:S@2025M12>calc:1"]);
    expect(edges.some((e) => e.includes("obs:S@2025M01"))).toBe(false);
  });

  it("stays deterministic and compact", () => {
    const g = buildGraph({ nodes: dense, dictamen });
    for (const horizontal of [true, false]) {
      const cfg = { horizontal, mini: false, available: 375 };
      const a = layout(g, cfg);
      expect(layout(g, cfg)).toEqual(a);
      expect(a.nodes).toHaveLength(g.nodes.length);
    }
    // Without the collapse the 12 stops would need 12 slots; with it the map is no taller than a short one.
    expect(layout(g, { horizontal: true, mini: false, available: 1200 }).height).toBeLessThan(320);
  });

  it("groups even two uncited observations, so a finished map has no bare stubs", () => {
    const two = dense.filter(
      (x) => x.kind !== "observation" || ["2025M10", "2025M11", "2025M12"].includes(x.period ?? ""),
    );
    const g = buildGraph({ nodes: two, dictamen });
    const ranges = g.nodes.filter((x) => x.members);
    expect(ranges).toHaveLength(1);
    expect(ranges[0]?.valueText).toBe("+2 datos");
    // Every observation station of the finished map is labelled.
    const a = layout(g, { horizontal: false, mini: false, available: 375 });
    expect(a.nodes.filter((p) => p.node.kind === "observation").every((p) => p.labelled)).toBe(true);
  });

  it("labels a collapsed run oldest to newest even when INE lists the newest first", () => {
    const newestFirst = [
      ...dense.filter((x) => x.kind !== "observation"),
      ...dense.filter((x) => x.kind === "observation").reverse(),
    ];
    const g = buildGraph({ nodes: newestFirst, dictamen });
    const range = g.nodes.find((x) => x.members);
    expect(range?.period).toBe("2025M01 a 2025M11");
    expect(range?.members?.map((m) => m.period)).toEqual(months.slice(0, 11));
  });

  it("lays the observations of a series along its line in time order", () => {
    // Discovered out of order: M12 first, then M10 and M11.
    const shuffled = [
      ...dense.filter((x) => x.kind !== "observation"),
      ...dense.filter((x) => x.period === "2025M12"),
      ...dense.filter((x) => x.period === "2025M10" || x.period === "2025M11"),
    ];
    const g = buildGraph({ nodes: shuffled, dictamen });
    const range = g.nodes.find((x) => x.members)?.id as string;
    const edges = g.edges.map((e) => `${e.from}>${e.to}`);
    expect(edges).toContain(`series:S>${range}`);
    expect(g.edges.find((e) => e.from === range && e.to === "obs:S@2025M12")?.chain).toBe(true);
    expect(edges).not.toContain("series:S>obs:S@2025M12");
    const a = layout(g, { horizontal: false, mini: false, available: 375 });
    const at = new Map(a.nodes.map((p) => [p.node.id, p]));
    expect(at.get(range)?.y as number).toBeLessThan(at.get("obs:S@2025M12")?.y as number);
  });

  it("keeps a lone uncited observation as its own labelled stop", () => {
    const few = dense.filter(
      (x) => x.kind !== "observation" || ["2025M11", "2025M12"].includes(x.period ?? ""),
    );
    const g = buildGraph({ nodes: few, dictamen });
    expect(g.nodes.some((x) => x.members)).toBe(false);
  });
});

describe("the verdict terminus", () => {
  const base = {
    id: "d",
    claim: "c",
    headline: "h",
    reasoning: "r",
    caveats: [],
    trail: [],
    objections: [],
    model: "m",
    createdAt: "2026-01-01T00:00:00Z",
    durationMs: 1,
  };
  const cite = (period: string, ref: string) => ({
    ref,
    observation: {
      seriesCode: "A",
      seriesName: "A",
      period,
      date: "2026-07-01",
      value: 9.2,
      unit: "Tasas",
      scale: "",
      tableId: "65219",
    },
    apiUrl: "https://x",
    ineUrl: "https://x",
    note: "",
  });

  it("is reached by the lines of what the verdict rests on: calculations and unconsumed figures", () => {
    const d = {
      ...base,
      verdict: "justified",
      citations: [
        cite("2026T3", "c1"),
        {
          ...cite("2026T3", "c2"),
          observation: { ...cite("2026T3", "c2").observation, seriesCode: "B", value: 11.28 },
        },
      ],
      computations: [
        { ref: "k1", kind: "difference", inputs: ["c1", "c2"], result: 2.08, label: "Diferencia" },
      ],
    } as Dictamen;
    const g = buildGraph({ nodes, dictamen: d });
    const into = g.edges.filter((e) => e.to === VERDICT_ID).map((e) => e.from);
    expect(into).toEqual(["calc:1"]);
    expect(g.edges.find((e) => e.to === VERDICT_ID)?.dashed).toBeUndefined();
    const a = layout(g, { horizontal: false, mini: false, available: 375 });
    expect(a.segs.some((sg) => sg.to === VERDICT_ID)).toBe(true);
  });

  it("is reached by a dotted line when no figure supports the verdict", () => {
    const d = { ...base, verdict: "unverifiable", citations: [], computations: [] } as Dictamen;
    const g = buildGraph({ nodes: [n("op:ECP", "operation", [])], dictamen: d });
    expect(g.edges).toEqual([{ from: "op:ECP", to: VERDICT_ID, ops: ["ECP"], dashed: true }]);
  });
});

describe("compaction of the drawing", () => {
  const gnode = (id: string, kind: GNode["kind"], extra: Partial<GNode> = {}): GNode => ({
    id,
    kind,
    label: id,
    ops: ["X"],
    cited: false,
    ...extra,
  });
  const graphOf = (nodes: GNode[], edges: [string, string, boolean?][], verdict = "Justificada"): Graph => ({
    nodes: [...nodes, gnode(VERDICT_ID, "verdict", { label: verdict })],
    edges: edges.map(([from, to, chain]) => ({ from, to, ops: ["X"], ...(chain ? { chain } : {}) })),
    lines: new Map([["X", 0]]),
    final: { verdict: "justified", headline: "h" },
  });
  const v = (g: Graph, available = 375) => layout(g, { horizontal: false, mini: false, available });

  it("reserves only the verdict word's width beside the terminus, not a fixed 200 px", () => {
    const g = (word: string) =>
      graphOf(
        [gnode("obs:S@1", "observation", { cited: true, period: "2026", valueText: "1" })],
        [["obs:S@1", VERDICT_ID]],
        word,
      );
    const short = v(g("Matizable")).width;
    const long = v(g("Sin datos en el INE")).width;
    expect(long - short).toBeGreaterThan(60);
    expect(short).toBeLessThan(28 + 20 + 26 + 200);
  });

  it("makes a figure column as wide as its longest figure, which never wraps", () => {
    const g = graphOf(
      [
        gnode("op:X", "operation"),
        gnode("series:S", "series"),
        gnode("obs:S@1", "observation", { valueText: "2,591 millones", cited: true, period: "2026T3" }),
      ],
      [
        ["op:X", "series:S"],
        ["series:S", "obs:S@1"],
        ["obs:S@1", VERDICT_ID],
      ],
    );
    const obs = v(g).nodes.find((p) => p.node.id === "obs:S@1");
    expect(obs?.labelW).toBeGreaterThanOrEqual(Math.ceil("2,591 millones".length * 8.4));
  });

  it("keeps the stops of a series on one straight line even when results pull them sideways", () => {
    const stops = ["2026T1", "2026T2", "2026T3"].map((p) =>
      gnode(`obs:S@${p}`, "observation", { cited: true, period: p, valueText: "1" }),
    );
    const g = graphOf(
      [
        gnode("op:X", "operation"),
        gnode("series:S", "series"),
        ...stops,
        gnode("calc:k1", "calculation", { cited: true, ref: "k1", valueText: "1" }),
        gnode("calc:k2", "calculation", { cited: true, ref: "k2", valueText: "1" }),
      ],
      [
        ["op:X", "series:S"],
        ["series:S", "obs:S@2026T1"],
        ["obs:S@2026T1", "obs:S@2026T2", true],
        ["obs:S@2026T2", "obs:S@2026T3", true],
        ["obs:S@2026T1", "calc:k1"],
        ["obs:S@2026T2", "calc:k1"],
        ["obs:S@2026T2", "calc:k2"],
        ["obs:S@2026T3", "calc:k2"],
        ["calc:k1", VERDICT_ID],
        ["calc:k2", VERDICT_ID],
      ],
    );
    const xs = v(g)
      .nodes.filter((p) => p.node.kind === "observation")
      .map((p) => Math.round(p.x));
    expect(new Set(xs).size).toBe(1);
  });

  it("wraps calculations onto further rows instead of one row as wide as their number", () => {
    const calcs = Array.from({ length: 8 }, (_, i) =>
      gnode(`calc:k${i}`, "calculation", { cited: true, ref: `k${i}`, valueText: "+0,31 puntos" }),
    );
    const g = graphOf(
      [
        gnode("op:X", "operation"),
        gnode("series:S", "series"),
        gnode("obs:S@1", "observation", { cited: true, period: "2026T3", valueText: "1" }),
        ...calcs,
      ],
      [
        ["op:X", "series:S"],
        ["series:S", "obs:S@1"],
        ...calcs.flatMap((c): [string, string][] => [
          ["obs:S@1", c.id],
          [c.id, VERDICT_ID],
        ]),
      ],
    );
    const rows = new Set(
      v(g, 1200)
        .nodes.filter((p) => p.node.kind === "calculation")
        .map((p) => p.y),
    );
    expect(rows.size).toBe(Math.ceil(8 / CALCS_PER_ROW));
    // On a phone, two a row.
    expect(
      new Set(
        v(g, 327)
          .nodes.filter((p) => p.node.kind === "calculation")
          .map((p) => p.y),
      ).size,
    ).toBe(4);
  });

  it("stacks the operations of a map with no figure in a column", () => {
    const ops = ["op:A", "op:B", "op:C"].map((id) => gnode(id, "operation", { ops: [id.slice(3)] }));
    const g: Graph = {
      ...graphOf(
        ops,
        ops.map((o): [string, string] => [o.id, VERDICT_ID]),
        "Sin datos en el INE",
      ),
      final: { verdict: "unverifiable", headline: "h" },
    };
    g.edges = g.edges.map((e) => ({ ...e, dashed: true }));
    const placed = v(g).nodes.filter((p) => p.node.kind === "operation");
    expect(new Set(placed.map((p) => Math.round(p.x))).size).toBe(1);
    expect(new Set(placed.map((p) => p.y)).size).toBe(3);
  });
});

describe("station label styles", () => {
  it("break a word wider than the column instead of letting it run out", () => {
    const css = readFileSync(new URL("../style.css", import.meta.url), "utf8");
    const rule = /\.lb \.nm \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/overflow-wrap:\s*break-word/);
  });
});
