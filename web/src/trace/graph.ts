import { COMPUTATION_NAME, figure, ledger, num, numPart, VERDICT_LABEL, verdictOf } from "../format";
import type { Dictamen, TraceNode, TraceNodeKind, Verdict } from "../types";
import { assignLines } from "./palette";

export type GKind = TraceNodeKind | "verdict";
export type Status = "ok" | "ko" | "pending";

export interface GNode {
  id: string;
  kind: GKind;
  label: string;
  code?: string;
  period?: string;
  /** Observation or calculation value already formatted for the reader ("10,18 %", "+0,31 puntos"). */
  valueText?: string;
  /** Operations whose lines pass through this station (calculations may join several). */
  ops: string[];
  cited: boolean;
  status?: Status;
  /** "c1" for a cited observation, "k1" for a calculation. */
  ref?: string;
  /** The verdict terminus that no line reaches yet. */
  ghost?: boolean;
  /** A run of consecutive uncited observations of one series, drawn as one station. */
  members?: GNode[];
  /** A finished map's series none of whose figures is cited: consulted, drawn muted. */
  quiet?: boolean;
}

export interface GEdge {
  from: string;
  to: string;
  /** Operations of the source: one op paints the line, several paint it neutral. */
  ops: string[];
  /** The "no data" terminus: the line ends without a figure. */
  dashed?: boolean;
  /**
   * From one observation of a series to the next in time: the observations of a series are drawn as
   * stops along its line, in chronological order. A drawing edge only: no figure derives from another.
   */
  chain?: boolean;
}

export interface Graph {
  nodes: GNode[];
  edges: GEdge[];
  /** Colour slot per operation code (see palette.ts). */
  lines: Map<string, number>;
  /** Set once the dictamen is known. */
  final: { verdict: Verdict; headline: string } | null;
}

export const VERDICT_ID = "verdict";

/**
 * Runs of at least this many consecutive uncited observations of a series collapse into one station
 * ("+2 datos"), so a finished map never ends in a row of bare stubs.
 */
export const RANGE_MIN = 2;

export const obsId = (seriesCode: string, period: string): string => `obs:${seriesCode}@${period}`;

/**
 * Whether a citation has a station on the map. A series the investigation never returned is not on
 * its route (the notary objected to it), so the map does not draw it.
 */
export const onMap = (d: Pick<Dictamen, "objections">, ref: string): boolean =>
  !d.objections.some((x) => x.ref === ref && x.code === "unseen_series");

const close = (a: number, b: number): boolean =>
  Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** Splits "Sexo: Ambos sexos" into the dimension and its value for the two-line station label. */
export function splitLabel(label: string): { caption: string | null; name: string } {
  const i = label.indexOf(": ");
  return i > 0 && i < 28
    ? { caption: label.slice(0, i), name: label.slice(i + 2) }
    : { caption: null, name: label };
}

interface Input {
  nodes: readonly TraceNode[];
  dictamen?: Dictamen | null;
  /** Live notary results by observation id, before the dictamen is final. */
  statuses?: ReadonlyMap<string, Status>;
}

const DEPTH: GKind[] = ["operation", "table", "variable", "series", "observation", "calculation"];

/**
 * Turns the nodes INE returned (plus, once known, the dictamen's citations and computations) into the
 * map's graph. Cited figures that the trail missed are added, so every citation is always on the map.
 */
export function buildGraph({ nodes, dictamen, statuses }: Input): Graph {
  const byId = new Map<string, TraceNode>();
  for (const n of nodes) if (!byId.has(n.id)) byId.set(n.id, n);

  const d = dictamen ?? null;
  const citedObs = new Map<string, { ref: string; failed: boolean }>();
  const calcOf = new Map<string, string>();
  const failed = new Set(d?.objections.flatMap((o) => (o.ref ? [o.ref] : [])));

  if (d) {
    for (const c of d.citations) {
      // A series the investigation never returned is not on its route: the notary objected to it and
      // the answer shows it with that objection; the map would have to invent a table to hang it from.
      if (!onMap(d, c.ref)) continue;
      const o = c.observation;
      const id = obsId(o.seriesCode, o.period);
      citedObs.set(id, { ref: c.ref, failed: failed.has(c.ref) });
      const sid = `series:${o.seriesCode}`;
      const tid = o.tableId ? `table:${o.tableId}` : null;
      if (tid && !byId.has(tid))
        byId.set(tid, {
          id: tid,
          kind: "table",
          label: `Tabla ${o.tableId}`,
          code: o.tableId ?? "",
          parents: [],
        });
      if (!byId.has(sid))
        byId.set(sid, {
          id: sid,
          kind: "series",
          label: o.seriesName,
          code: o.seriesCode,
          parents: tid ? [tid] : [],
        });
      if (!byId.has(id))
        byId.set(id, {
          id,
          kind: "observation",
          label: o.period,
          code: o.period,
          parents: [sid],
          value: o.value,
          unit: o.unit,
          scale: o.scale,
          period: o.period,
        });
    }
    // The calculations of the finished map are the dictamen's computations, the ones the notary
    // recomputed, each fed exactly by its cited inputs. The calculator calls of the trail are the
    // agent's working: their numbering is not the computations' refs and their parents were guessed
    // from values, so they are dropped. A trail station with the same operation and value (or its
    // opposite, when the draft reversed the inputs) lends its id, so the station the reader watched
    // appear stays where it was.
    const trailCalcs = [...byId.values()].filter((n) => n.kind === "calculation");
    for (const n of trailCalcs) byId.delete(n.id);
    const lent = new Set<string>();
    for (const k of d.computations) {
      const twin = trailCalcs.find(
        (n) =>
          !lent.has(n.id) &&
          n.label === COMPUTATION_NAME[k.kind] &&
          n.value !== undefined &&
          (close(n.value, k.result) || close(-n.value, k.result)),
      );
      const id = twin?.id ?? `calc:${k.ref}`;
      if (byId.has(id)) continue;
      if (twin) lent.add(twin.id);
      calcOf.set(id, k.ref);
      const inputs = k.inputs.flatMap((ref) => {
        const o = d.citations.find((c) => c.ref === ref)?.observation;
        return o ? [obsId(o.seriesCode, o.period)] : [];
      });
      byId.set(id, {
        id,
        kind: "calculation",
        label: COMPUTATION_NAME[k.kind],
        parents: [...new Set(inputs)],
        value: k.result,
      });
    }
  }

  // A finished map with figures keeps every figure the agent consulted, cited or not (an uncited
  // figure can contradict the verdict, and the reader must be able to see it), and the route to each.
  // Only operations, tables and chosen values that led to no figure at all are left out: they hold
  // no data, were drawn live, and would only make the map wider and its text smaller. A map with no
  // figure keeps everything, ending in dotted lines.
  if (d && citedObs.size > 0) {
    const keep = new Set<string>();
    const stack = [...byId.values()].filter((n) => n.kind === "observation").map((n) => n.id);
    stack.push(...calcOf.keys());
    while (stack.length > 0) {
      const id = stack.pop() as string;
      if (keep.has(id) || !byId.has(id)) continue;
      keep.add(id);
      stack.push(...(byId.get(id)?.parents ?? []));
    }
    for (const id of [...byId.keys()]) if (!keep.has(id)) byId.delete(id);
  }

  const cites = new Map(d?.citations.map((c) => [c.ref, c]));
  const comps = new Map(d?.computations.map((k) => [k.ref, k]));

  // Edges, in the order stations were discovered.
  const edges: GEdge[] = [];
  const seen = new Set<string>();
  const link = (from: string, to: string, dashed = false) => {
    const key = `${from}>${to}`;
    // The verdict terminus is not an INE node, so it is never in byId; lines must still reach it, also
    // from a range station that collapsed a run of observations.
    const known = (id: string) => byId.has(id) || (to === VERDICT_ID && id.startsWith("range:"));
    if (seen.has(key) || !known(from) || (!byId.has(to) && to !== VERDICT_ID)) return;
    seen.add(key);
    edges.push({ from, to, ops: [], ...(dashed ? { dashed } : {}) });
  };
  for (const n of byId.values()) {
    if (n.kind === "variable") continue; // bundled below
    if (n.kind === "series") {
      // The table feeds a series directly only when no chosen value was recorded for it.
      if (!n.parents.some((p) => byId.get(p)?.kind === "variable")) for (const p of n.parents) link(p, n.id);
    } else for (const p of n.parents) link(p, n.id);
  }
  // The chosen values of a table form a trunk: values used by every series of the table come first,
  // in sequence (table, value, value, ...), and values that only some series use branch off its end.
  // That way a fan-out never closes into a loop.
  const seriesNodes = [...byId.values()].filter((n) => n.kind === "series");
  const valuesOf = new Map<string, string[]>();
  for (const n of byId.values())
    if (n.kind === "variable") for (const t of n.parents) valuesOf.set(t, [...(valuesOf.get(t) ?? []), n.id]);
  for (const [table, values] of valuesOf) {
    const usersOf = (v: string) => seriesNodes.filter((sn) => sn.parents.includes(v)).map((sn) => sn.id);
    const all = new Set(values.flatMap(usersOf));
    const common = values.filter((v) => usersOf(v).length === all.size);
    let end = table;
    for (const v of common) {
      link(end, v);
      end = v;
    }
    const branches = new Map<string, string[]>();
    for (const v of values.filter((x) => !common.includes(x))) {
      const key = usersOf(v).sort().join("|");
      branches.set(key, [...(branches.get(key) ?? []), v]);
    }
    const reached = new Set<string>();
    for (const [key, chain] of branches) {
      let prev = end;
      for (const v of chain) {
        link(prev, v);
        prev = v;
      }
      for (const sid of key.split("|").filter(Boolean)) {
        link(prev, sid);
        reached.add(sid);
      }
    }
    // A series that only uses the common values hangs from the end of the trunk.
    for (const sid of all) if (!reached.has(sid)) link(end, sid);
  }

  // Operations along each station, from the root of every route.
  const parentsOf = new Map<string, string[]>();
  for (const e of edges) parentsOf.set(e.to, [...(parentsOf.get(e.to) ?? []), e.from]);
  const opsMemo = new Map<string, string[]>();
  const opsOf = (id: string): string[] => {
    const hit = opsMemo.get(id);
    if (hit) return hit;
    opsMemo.set(id, []);
    const out =
      byId.get(id)?.kind === "operation"
        ? [id.slice(3)]
        : [...new Set((parentsOf.get(id) ?? []).flatMap(opsOf))];
    opsMemo.set(id, out);
    return out;
  };
  for (const e of edges) e.ops = opsOf(e.from);

  const gnodes: GNode[] = [];
  for (const n of byId.values()) {
    const g: GNode = {
      id: n.id,
      kind: n.kind,
      label: n.label,
      ops: opsOf(n.id),
      cited: citedObs.has(n.id) || calcOf.has(n.id),
    };
    if (n.code !== undefined) g.code = n.code;
    if (
      d &&
      n.kind === "series" &&
      ![...citedObs.keys()].some((id) => id.startsWith(`obs:${n.id.slice(7)}@`))
    )
      g.quiet = true;
    if (n.period !== undefined) g.period = n.period;
    if (n.kind === "observation" && n.value !== undefined) {
      g.valueText = numPart(figure({ unit: n.unit ?? "", scale: n.scale ?? "" }, n.value));
      const hit = citedObs.get(n.id);
      if (hit) {
        g.ref = hit.ref;
        g.status = hit.failed ? "ko" : "ok";
      } else if (statuses?.has(n.id)) {
        g.status = statuses.get(n.id) as Status;
      }
    }
    if (n.kind === "calculation") {
      const k = comps.get(calcOf.get(n.id) ?? "");
      if (k) {
        g.ref = k.ref;
        g.valueText = ledger(k, cites).result;
        g.label = COMPUTATION_NAME[k.kind];
      } else if (n.value !== undefined) g.valueText = num(n.value);
    }
    gnodes.push(g);
  }

  const lines = assignLines(gnodes.flatMap((g) => (g.kind === "operation" ? [g.id.slice(3)] : [])));

  if (!d) {
    chainObservations(gnodes, edges);
    gnodes.push({ id: VERDICT_ID, kind: "verdict", label: "Veredicto", ops: [], cited: false, ghost: true });
    return { nodes: gnodes, edges, lines, final: null };
  }

  collapseRuns(gnodes, edges);
  chainObservations(gnodes, edges);

  const verdict = verdictOf(d.verdict);
  gnodes.push({ id: VERDICT_ID, kind: "verdict", label: VERDICT_LABEL[verdict], ops: [], cited: false });

  // What the verdict rests on: the calculations, and the cited figures no calculation consumed.
  const calcs = gnodes.filter((g) => g.kind === "calculation" && g.ref).map((g) => g.id);
  const consumed = new Set(edges.filter((e) => calcs.includes(e.to)).map((e) => e.from));
  const feeders = [...calcs, ...[...citedObs.keys()].filter((id) => !consumed.has(id))];
  if (feeders.length > 0) {
    for (const id of feeders) link(id, VERDICT_ID);
  } else {
    // No figure reaches the terminus: the routes just stop, drawn dotted, at their deepest stations.
    const hasChild = new Set(edges.map((e) => e.from));
    const loose = gnodes.filter((g) => g.id !== VERDICT_ID && !hasChild.has(g.id));
    const deepest = Math.max(-1, ...loose.map((g) => DEPTH.indexOf(g.kind)));
    for (const g of loose) if (DEPTH.indexOf(g.kind) === deepest) link(g.id, VERDICT_ID, true);
  }
  for (const e of edges) if (e.to === VERDICT_ID) e.ops = opsOf(e.from);
  return { nodes: gnodes, edges, lines, final: { verdict, headline: d.headline } };
}

/** Ids of every station on a route back from `id`, and the edges between them. */
export function routeBack(graph: Graph, id: string): { nodes: Set<string>; edges: Set<string> } {
  const nodes = new Set<string>([id]);
  const edges = new Set<string>();
  const stack = [id];
  while (stack.length > 0) {
    const cur = stack.pop() as string;
    for (const e of graph.edges) {
      if (e.to !== cur) continue;
      edges.add(`${e.from}>${e.to}`);
      if (!nodes.has(e.from)) {
        nodes.add(e.from);
        stack.push(e.from);
      }
    }
  }
  return { nodes, edges };
}

/** Citation and calculation refs whose route passes through `id`. */
export function refsThrough(graph: Graph, id: string): string[] {
  const out = new Set<string>();
  const seen = new Set<string>();
  const stack = [id];
  while (stack.length > 0) {
    const cur = stack.pop() as string;
    if (seen.has(cur)) continue;
    seen.add(cur);
    const n = graph.nodes.find((g) => g.id === cur);
    if (n?.ref) out.add(n.ref);
    // A later observation of the same series does not derive from an earlier one.
    for (const e of graph.edges) if (e.from === cur && !e.chain) stack.push(e.to);
  }
  return [...out];
}

/** Period a station sorts by: its own, or the first of a grouped run ("2025T4 a 2026T1"). */
const periodOf = (n: GNode): string => {
  const first = n.members?.[0];
  return (first ? (first.period ?? first.label) : (n.period ?? n.label)) ?? "";
};

/**
 * Lays the observations of each series along its line in chronological order (INE period labels of
 * one series sort as text: 2025T4 < 2026T1, 2025M09 < 2025M10): series, first, second... Instead of a
 * fan of side branches, which made maps wide and could run time backwards, a series is one column.
 * A cited stop with later stops below it sends its line to the result down a side lane (see the
 * layout), so that line never runs through the later stops as if they fed the result too.
 */
function chainObservations(nodes: GNode[], edges: GEdge[]): void {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const series of nodes.filter((n) => n.kind === "series")) {
    const kids = edges
      .filter((e) => e.from === series.id && byId.get(e.to)?.kind === "observation")
      .map((e) => byId.get(e.to) as GNode)
      .sort((a, b) => periodOf(a).localeCompare(periodOf(b)));
    for (let i = 1; i < kids.length; i++) {
      const prev = kids[i - 1] as GNode;
      const kid = kids[i] as GNode;
      const at = edges.findIndex((e) => e.from === series.id && e.to === kid.id);
      if (at >= 0) edges.splice(at, 1);
      edges.push({ from: prev.id, to: kid.id, ops: kid.ops, chain: true });
    }
  }
}

/**
 * Consecutive uncited observations of a series (a long series returns up to 16 periods) become one
 * range station, so the map stays readable. Edges that left the run towards a calculation become one
 * edge from the range station; cited observations keep their own stops and edges.
 */
function collapseRuns(nodes: GNode[], edges: GEdge[]): void {
  for (const series of nodes.filter((n) => n.kind === "series")) {
    // In time order (INE often lists the newest first), so a run reads oldest to newest, like the line.
    const kids = nodes
      .filter((n) => n.kind === "observation" && edges.some((e) => e.from === series.id && e.to === n.id))
      .sort((a, b) => periodOf(a).localeCompare(periodOf(b)));
    const runs: GNode[][] = [];
    let run: GNode[] = [];
    for (const o of kids) {
      if (o.cited) {
        runs.push(run);
        run = [];
      } else run.push(o);
    }
    runs.push(run);
    for (const members of runs) {
      if (members.length < RANGE_MIN) continue;
      const first = members[0] as GNode;
      const last = members[members.length - 1] as GNode;
      const ids = new Set(members.map((m) => m.id));
      const range: GNode = {
        id: `range:${series.id}:${first.period ?? first.label}`,
        kind: "observation",
        label: `${first.period ?? first.label} a ${last.period ?? last.label}`,
        period: `${first.period ?? first.label} a ${last.period ?? last.label}`,
        valueText: `+${members.length} datos`,
        ops: first.ops,
        cited: false,
        members,
      };
      const out = new Map<string, GEdge>();
      for (const e of edges) if (ids.has(e.from) && !out.has(e.to)) out.set(e.to, { ...e, from: range.id });
      const keep = edges.filter((e) => !ids.has(e.from) && !ids.has(e.to));
      edges.length = 0;
      edges.push(...keep, { from: series.id, to: range.id, ops: first.ops }, ...out.values());
      const at = nodes.indexOf(first);
      for (const m of members) nodes.splice(nodes.indexOf(m), 1);
      nodes.splice(Math.min(at, nodes.length), 0, range);
    }
  }
}
