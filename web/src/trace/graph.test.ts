import { describe, expect, it } from "vitest";
import type { Citation, Computation, Dictamen, TraceNode } from "../types";
import { buildGraph, onMap, splitLabel, VERDICT_ID } from "./graph";
import { layout, SIDE_LANE } from "./layout";

// paro-andalucia-euskadi in the graph bench: the agent called the calculator three times (a ratio, a
// stray difference, the real difference) and cited two computations, k1 (ratio) and k2 (difference).
// Pairing k<n> with calc:<n> drew k2's value over calc:2, the stray call fed by one figure only.
const n = (
  id: string,
  kind: TraceNode["kind"],
  parents: string[],
  extra: Partial<TraceNode> = {},
): TraceNode => ({
  id,
  kind,
  label: id,
  parents,
  ...extra,
});
const obs = (code: string, period: string, value: number) =>
  n(`obs:${code}@${period}`, "observation", [`series:${code}`], { value, unit: "Tasas", scale: "", period });
const trail: TraceNode[] = [
  n("op:EPA", "operation", []),
  n("table:65335", "table", ["op:EPA"]),
  n("series:AND", "series", ["table:65335"]),
  obs("AND", "2026T3", 14.91),
  obs("AND", "2026T2", 14.56),
  n("series:PV", "series", ["table:65335"]),
  obs("PV", "2026T3", 7.17),
  obs("PV", "2026T2", 7.11),
  n("calc:1", "calculation", ["obs:AND@2026T3", "obs:PV@2026T3"], {
    label: "Cociente",
    value: 2.07949790795,
  }),
  n("calc:2", "calculation", ["obs:AND@2026T3"], { label: "Diferencia", value: -0.57 }),
  n("calc:3", "calculation", ["obs:AND@2026T3", "obs:PV@2026T3"], { label: "Diferencia", value: -7.74 }),
];
const cite = (ref: string, code: string, period: string, value: number): Citation => ({
  ref,
  observation: {
    seriesCode: code,
    seriesName: code,
    period,
    date: "2026-07-01",
    value,
    unit: "Tasas",
    scale: "",
    tableId: "65335",
  },
  apiUrl: "https://x",
  ineUrl: "https://x",
  note: "",
});
const dictamen = (
  computations: Computation[],
  citations = [cite("c1", "AND", "2026T3", 14.91), cite("c2", "PV", "2026T3", 7.17)],
) =>
  ({
    id: "d",
    claim: "c",
    verdict: "justified",
    headline: "h",
    reasoning: "r",
    citations,
    computations,
    caveats: [],
    trail: [],
    objections: [],
    model: "m",
    createdAt: "2026-01-01T00:00:00Z",
    durationMs: 1,
  }) as Dictamen;
const K1: Computation = { ref: "k1", kind: "ratio", inputs: ["c1", "c2"], result: 2.07949790795, label: "" };
const K2: Computation = { ref: "k2", kind: "difference", inputs: ["c2", "c1"], result: 7.74, label: "" };

const into = (g: ReturnType<typeof buildGraph>, id: string) =>
  g.edges
    .filter((e) => e.to === id)
    .map((e) => e.from)
    .sort();

describe("calculation stations of a finished map", () => {
  it("come from the dictamen's computations, fed exactly by their cited inputs", () => {
    const g = buildGraph({ nodes: trail, dictamen: dictamen([K1, K2]) });
    const calcs = g.nodes.filter((x) => x.kind === "calculation");
    // k2 is +7,74 (País Vasco to Andalucía); the stray -0,57 call is gone and nothing shows k2 twice.
    expect(calcs.map((x) => [x.ref, x.label, x.valueText])).toEqual([
      ["k1", "Cociente", "2,079"],
      ["k2", "Diferencia", "+7,74 puntos"],
    ]);
    for (const c of calcs) expect(into(g, c.id)).toEqual(["obs:AND@2026T3", "obs:PV@2026T3"]);
    expect(into(g, VERDICT_ID)).toEqual(calcs.map((c) => c.id).sort());
    expect(g.edges.some((e) => e.from === "calc:2" || e.to === "calc:2")).toBe(false);
  });

  it("keep the id of the live station with the same operation and value, even with the sign reversed", () => {
    const g = buildGraph({ nodes: trail, dictamen: dictamen([K1, K2]) });
    expect(g.nodes.find((x) => x.ref === "k1")?.id).toBe("calc:1");
    expect(g.nodes.find((x) => x.ref === "k2")?.id).toBe("calc:3");
  });

  it("are fed by every cited input even when the trail linked only one (a value seen twice)", () => {
    const one = trail.map((x) => (x.id === "calc:3" ? { ...x, parents: ["obs:AND@2026T3"] } : x));
    const g = buildGraph({ nodes: one, dictamen: dictamen([K2]) });
    expect(into(g, "calc:3")).toEqual(["obs:AND@2026T3", "obs:PV@2026T3"]);
    // A computation with no trail twin still gets a station of its own.
    const fresh = buildGraph({
      nodes: trail.filter((x) => x.kind !== "calculation"),
      dictamen: dictamen([K2]),
    });
    expect(into(fresh, "calc:k2")).toEqual(["obs:AND@2026T3", "obs:PV@2026T3"]);
  });

  it("are dropped with every calculator call when the dictamen cites no computation", () => {
    const g = buildGraph({ nodes: trail, dictamen: dictamen([]) });
    expect(g.nodes.some((x) => x.kind === "calculation")).toBe(false);
    expect(into(g, VERDICT_ID)).toEqual(["obs:AND@2026T3", "obs:PV@2026T3"]);
  });

  it("live, before the verdict, are the calculator calls of the trail", () => {
    const g = buildGraph({ nodes: trail });
    expect(g.nodes.filter((x) => x.kind === "calculation").map((x) => [x.id, x.valueText])).toEqual([
      ["calc:1", "2,079"],
      ["calc:2", "−0,57"],
      ["calc:3", "−7,74"],
    ]);
  });
});

describe("a series' column", () => {
  // muertes-superan-nacimientos in the bench: 2025M12 cited, then 2026M01..M03 uncited. In plain time
  // order the cited stop's line to the result ran down past the later range, as if it fed it too.
  const months = ["2025M11", "2025M12", "2026M01", "2026M02", "2026M03"];
  const nodes: TraceNode[] = [
    n("op:EDeS", "operation", []),
    n("table:1", "table", ["op:EDeS"]),
    n("series:D", "series", ["table:1"]),
    ...months.map((m, i) =>
      n(`obs:D@${m}`, "observation", ["series:D"], { value: 100 + i, unit: "Tasas", scale: "", period: m }),
    ),
  ];
  const d = dictamen([], [cite("c1", "D", "2025M12", 101)]);

  it("stays in time order, and the cited stop's line to the verdict takes a side lane", () => {
    const g = buildGraph({ nodes, dictamen: d });
    const chain = g.edges.filter((e) => e.chain).map((e) => `${e.from}>${e.to}`);
    expect(chain).toEqual(["obs:D@2025M11>obs:D@2025M12", "obs:D@2025M12>range:series:D:2026M01"]);
    expect(into(g, VERDICT_ID)).toEqual(["obs:D@2025M12"]);
    // In the drawing, the line from 2025M12 to the verdict never passes through the later range.
    const l = layout(g, { horizontal: false, mini: false, available: 375 });
    const at = new Map(l.nodes.map((p) => [p.node.id, p]));
    const range = at.get("range:series:D:2026M01") as { x: number; y: number };
    const cited = at.get("obs:D@2025M12") as { x: number; y: number };
    const points = l.segs
      .filter((sg) => sg.from === "obs:D@2025M12" && sg.to === VERDICT_ID)
      .flatMap((sg) => [...sg.d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]));
    expect(points.length).toBeGreaterThan(0);
    for (const [x, y] of points)
      expect(Math.hypot((x as number) - range.x, (y as number) - range.y)).toBeGreaterThan(12);
    expect(
      points.some(([x, y]) => (y as number) === range.y && (x as number) <= cited.x - SIDE_LANE + 0.5),
    ).toBe(true);
  });

  it("stays in time order while nothing is cited (live)", () => {
    const g = buildGraph({ nodes });
    const chain = g.edges.filter((e) => e.chain).map((e) => e.to);
    expect(chain).toEqual(months.slice(1).map((m) => `obs:D@${m}`));
  });
});

describe("a finished map with figures", () => {
  // The agent also listed the tables of another operation and fetched a series it did not use.
  const explored: TraceNode[] = [
    ...trail,
    n("op:IDB", "operation", []),
    n("table:999", "table", ["op:IDB"]),
    n("series:OTHER", "series", ["table:65335"]),
    obs("OTHER", "2026T3", 9.9),
  ];

  it("keeps every consulted figure, cited or not, and leaves out only stations that gave no figure", () => {
    // paro-juvenil in the second bench: the uncited 16-19 series (34,71 %) was above the claim's
    // 30 %; a map that drops it hides evidence the reader needs.
    const g = buildGraph({ nodes: explored, dictamen: dictamen([K2]) });
    const ids = new Set(g.nodes.map((x) => x.id));
    for (const gone of ["op:IDB", "table:999"]) expect(ids.has(gone)).toBe(false);
    for (const kept of [
      "op:EPA",
      "table:65335",
      "series:AND",
      "obs:AND@2026T2",
      "series:OTHER",
      "obs:OTHER@2026T3",
    ])
      expect(ids.has(kept)).toBe(true);
    // The uncited series is drawn muted; a cited one is not.
    expect(g.nodes.find((x) => x.id === "series:OTHER")?.quiet).toBe(true);
    expect(g.nodes.find((x) => x.id === "series:AND")?.quiet).toBeUndefined();
  });

  it("puts every consulted series and figure on a line that starts at an operation", () => {
    const g = buildGraph({ nodes: explored, dictamen: dictamen([K2]) });
    const shown = new Set(g.nodes.flatMap((x) => [x.id, ...(x.members ?? []).map((m) => m.id)]));
    const parents = new Map<string, string[]>();
    for (const e of g.edges) parents.set(e.to, [...(parents.get(e.to) ?? []), e.from]);
    const rooted = (id: string, seen = new Set<string>()): boolean => {
      if (id.startsWith("op:")) return true;
      if (seen.has(id)) return false;
      seen.add(id);
      return (parents.get(id) ?? []).some((p) => rooted(p, seen));
    };
    for (const x of explored.filter((t) => t.kind === "series" || t.kind === "observation")) {
      expect(shown.has(x.id)).toBe(true);
      const station = g.nodes.find((y) => y.id === x.id || y.members?.some((m) => m.id === x.id));
      expect(rooted(station?.id ?? "")).toBe(true);
    }
  });

  it("is drawn whole while live, and when no figure supports the verdict", () => {
    expect(buildGraph({ nodes: explored }).nodes.some((x) => x.id === "op:IDB")).toBe(true);
    const none = buildGraph({ nodes: explored, dictamen: dictamen([], []) });
    expect(none.nodes.some((x) => x.id === "op:IDB")).toBe(true);
  });

  it("leaves out a cited series the investigation never returned", () => {
    const d = {
      ...dictamen([], [cite("c1", "AND", "2026T3", 14.91), cite("c9", "GHOST", "2026T3", 1)]),
      objections: [{ code: "unseen_series" as const, ref: "c9", detail: "never returned" }],
    };
    const g = buildGraph({ nodes: trail, dictamen: d });
    expect(g.nodes.some((x) => x.id.includes("GHOST"))).toBe(false);
    expect(g.nodes.some((x) => x.kind === "table" && x.label.startsWith("Tabla "))).toBe(false);
    // The answer offers "Ver en el mapa" only for citations the map draws.
    expect(onMap(d, "c9")).toBe(false);
    expect(onMap(d, "c1")).toBe(true);
  });

  it("marks a citation the notary objected to as not matching, and the others as checked", () => {
    const d = {
      ...dictamen([K1]),
      objections: [{ code: "value_mismatch" as const, ref: "c1", detail: "x" }],
    };
    const g = buildGraph({ nodes: trail, dictamen: d });
    expect(g.nodes.find((x) => x.id === "obs:AND@2026T3")?.status).toBe("ko");
    expect(g.nodes.find((x) => x.id === "obs:PV@2026T3")?.status).toBe("ok");
  });

  it("shows the notary's live status on a station before the dictamen exists", () => {
    const g = buildGraph({
      nodes: trail,
      dictamen: null,
      statuses: new Map([["obs:AND@2026T3", "pending"]]),
    });
    expect(g.nodes.find((x) => x.id === "obs:AND@2026T3")?.status).toBe("pending");
    expect(g.nodes.find((x) => x.id === "obs:PV@2026T3")?.status).toBeUndefined();
  });

  it("splits a short 'Dimension: value' label into a caption and a name, and nothing else", () => {
    expect(splitLabel("Sexo: Ambos sexos")).toEqual({ caption: "Sexo", name: "Ambos sexos" });
    const long = `${"x".repeat(28)}: valor`;
    expect(splitLabel(long)).toEqual({ caption: null, name: long });
    expect(splitLabel("Tasa de paro")).toEqual({ caption: null, name: "Tasa de paro" });
  });
});
