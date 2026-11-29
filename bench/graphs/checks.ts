/**
 * Structural checks of one investigation map, pure so each can be unit-tested on crafted graphs.
 * Two inputs: the node set the core emitted (`Dictamen.trail[].nodes`, the contract in
 * docs/architecture.md, "Trace map") and the graph the reader is shown (`buildGraph` in
 * web/src/trace/graph.ts, which adds cited figures the trail missed, collapses uncited runs and
 * draws the verdict terminus). A finding names its check, who it hurts and the ids involved.
 */
import type { Dictamen, TraceNode } from "../../src/domain/dictamen.js";
import { COMPUTATION_NAME } from "../../web/src/format.js";
import { buildGraph, type Graph, VERDICT_ID } from "../../web/src/trace/graph.js";
import type { Dictamen as WebDictamen, TraceNode as WebTraceNode } from "../../web/src/types.js";
import type { TimelineEvent, ToolResult } from "./record.js";

export type Severity = "blocker" | "major" | "minor" | "info";
/**
 * data: what the agent cited or concluded; graph: how nodes and edges are built; live: the growing
 * map; layout: how the map is drawn on screen (gallery.ts, from visual.ts).
 */
export type Group = "data" | "graph" | "live" | "layout";

export interface Finding {
  readonly check: string;
  readonly group: Group;
  readonly severity: Severity;
  readonly detail: string;
  readonly ids?: readonly string[];
}

/** Caps of the contract (src/adapters/driven/ine-mcp/trace.ts, src/application/verify-claim.ts). */
export const CAPS = { seriesPerStep: 12, obsPerSeries: 16, nodes: 150 } as const;

const PREFIX: Record<TraceNode["kind"], string> = {
  operation: "op:",
  table: "table:",
  variable: "var:",
  series: "series:",
  observation: "obs:",
  calculation: "calc:",
};

const obsIdOf = (seriesCode: string, period: string): string => `obs:${seriesCode}@${period}`;

export interface StepNodes {
  /** Index of the trail step, and its tool. */
  readonly step: number;
  readonly tool?: string;
  /** "note" for the cited figures VerifyClaim places after the notary, outside the caps. */
  readonly kind?: string;
  readonly nodes: readonly TraceNode[];
}

export function stepsOf(d: Pick<Dictamen, "trail">): StepNodes[] {
  return d.trail.flatMap((s, step) =>
    s.nodes && s.nodes.length > 0
      ? [{ step, ...(s.tool ? { tool: s.tool } : {}), kind: s.kind, nodes: s.nodes }]
      : [],
  );
}

export const nodesOf = (d: Pick<Dictamen, "trail">): TraceNode[] => stepsOf(d).flatMap((s) => s.nodes);

/** The map the reader sees for a finished dictamen. */
export const graphOf = (d: Dictamen): Graph =>
  buildGraph({ nodes: nodesOf(d) as unknown as WebTraceNode[], dictamen: d as unknown as WebDictamen });

// ---------------------------------------------------------------------------
// Node set (the contract)
// ---------------------------------------------------------------------------

export function checkIds(nodes: readonly TraceNode[]): Finding[] {
  const out: Finding[] = [];
  const seen = new Map<string, number>();
  for (const n of nodes) seen.set(n.id, (seen.get(n.id) ?? 0) + 1);
  const dup = [...seen].filter(([, k]) => k > 1).map(([id]) => id);
  if (dup.length > 0)
    out.push({
      check: "duplicate-id",
      group: "graph",
      severity: "blocker",
      detail: `${dup.length} id(s) emitted more than once`,
      ids: dup,
    });
  const wrong = nodes.filter((n) => !n.id.startsWith(PREFIX[n.kind]));
  if (wrong.length > 0)
    out.push({
      check: "kind-prefix",
      group: "graph",
      severity: "major",
      detail: wrong.map((n) => `${n.id} is a ${n.kind}`).join("; "),
      ids: wrong.map((n) => n.id),
    });
  const opsWithParents = nodes.filter((n) => n.kind === "operation" && n.parents.length > 0);
  if (opsWithParents.length > 0)
    out.push({
      check: "operation-has-parents",
      group: "graph",
      severity: "major",
      detail: "an operation must start a line",
      ids: opsWithParents.map((n) => n.id),
    });
  return out;
}

/** Every parent exists and was emitted before (or with) its child: the live map never points at nothing. */
export function checkParents(steps: readonly StepNodes[]): Finding[] {
  const all = new Map(steps.flatMap((s) => s.nodes.map((n) => [n.id, s.step] as const)));
  const missing: string[] = [];
  const late: string[] = [];
  for (const s of steps)
    for (const n of s.nodes)
      for (const p of n.parents) {
        const at = all.get(p);
        if (at === undefined) missing.push(`${n.id} -> ${p}`);
        else if (at > s.step) late.push(`${n.id} -> ${p}`);
      }
  const out: Finding[] = [];
  if (missing.length > 0)
    out.push({
      check: "parent-missing",
      group: "graph",
      severity: "major",
      detail: missing.join("; "),
      ids: missing,
    });
  if (late.length > 0)
    out.push({
      check: "parent-after-child",
      group: "graph",
      severity: "minor",
      detail: late.join("; "),
      ids: late,
    });
  return out;
}

/** Ids on a cycle of the parent relation (empty when acyclic). */
export function cycleIds(edges: ReadonlyMap<string, readonly string[]>): string[] {
  const state = new Map<string, 1 | 2>();
  const onCycle = new Set<string>();
  const stack: string[] = [];
  const visit = (id: string): void => {
    state.set(id, 1);
    stack.push(id);
    for (const next of edges.get(id) ?? []) {
      const st = state.get(next);
      if (st === 1) for (const x of stack.slice(stack.indexOf(next))) onCycle.add(x);
      else if (st === undefined) visit(next);
    }
    stack.pop();
    state.set(id, 2);
  };
  for (const id of edges.keys()) if (!state.has(id)) visit(id);
  return [...onCycle];
}

export function checkCycles(nodes: readonly TraceNode[]): Finding[] {
  const ids = cycleIds(new Map(nodes.map((n) => [n.id, n.parents])));
  return ids.length > 0
    ? [
        {
          check: "cycle",
          group: "graph",
          severity: "blocker",
          detail: "the parent relation has a cycle",
          ids,
        },
      ]
    : [];
}

/** Every node climbs to an operation through its parents; anything else floats free on the map. */
export function checkReachable(nodes: readonly TraceNode[]): Finding[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const memo = new Map<string, boolean>();
  const rooted = (id: string, path: Set<string>): boolean => {
    const hit = memo.get(id);
    if (hit !== undefined) return hit;
    const n = byId.get(id);
    if (!n || path.has(id)) return false;
    path.add(id);
    const ok = n.kind === "operation" || n.parents.some((p) => rooted(p, path));
    path.delete(id);
    memo.set(id, ok);
    return ok;
  };
  const loose = nodes.filter((n) => !rooted(n.id, new Set()));
  if (loose.length === 0) return [];
  const kinds = [...new Set(loose.map((n) => n.kind))].join(", ");
  return [
    {
      check: "unrooted-node",
      group: "graph",
      severity: "major",
      detail: `${loose.length} node(s) (${kinds}) reach no operation`,
      ids: loose.map((n) => n.id),
    },
  ];
}

export function checkCaps(steps: readonly StepNodes[]): Finding[] {
  const out: Finding[] = [];
  // The cited figures VerifyClaim places after the notary (a note step) are outside the caps.
  const capped = steps.filter((s) => s.kind !== "note");
  const total = capped.reduce((k, s) => k + s.nodes.length, 0);
  if (total > CAPS.nodes)
    out.push({
      check: "cap-nodes",
      group: "graph",
      severity: "major",
      detail: `${total} nodes > ${CAPS.nodes}`,
    });
  else if (total === CAPS.nodes)
    out.push({
      check: "cap-nodes-hit",
      group: "graph",
      severity: "info",
      detail: `exactly ${CAPS.nodes} nodes: later ones were dropped`,
    });
  for (const s of steps) {
    const series = s.nodes.filter((n) => n.kind === "series");
    if (series.length > CAPS.seriesPerStep)
      out.push({
        check: "cap-series",
        group: "graph",
        severity: "major",
        detail: `step ${s.step}: ${series.length} series > ${CAPS.seriesPerStep}`,
      });
  }
  const perSeries = new Map<string, number>();
  for (const n of capped.flatMap((s) => s.nodes))
    if (n.kind === "observation") {
      const sid = n.parents[0] ?? "?";
      perSeries.set(sid, (perSeries.get(sid) ?? 0) + 1);
    }
  const over = [...perSeries].filter(([, k]) => k > CAPS.obsPerSeries);
  if (over.length > 0)
    out.push({
      check: "cap-observations",
      group: "graph",
      severity: "major",
      detail: over.map(([sid, k]) => `${sid}: ${k}`).join("; "),
      ids: over.map(([sid]) => sid),
    });
  return out;
}

const RAW_JSON = /^\s*[[{]|":\s*/;
const CODE_ONLY = /^[A-Z]{2,}[A-Z0-9_]*\d+$|^\d+$/;

export function checkLabels(nodes: readonly TraceNode[]): Finding[] {
  const empty = nodes.filter((n) => n.label.trim() === "");
  const json = nodes.filter((n) => RAW_JSON.test(n.label));
  // A period label is the observation's name; any other station named only by a code says nothing.
  const codes = nodes.filter(
    (n) =>
      n.kind !== "observation" &&
      n.label.trim() !== "" &&
      (n.label === n.code || CODE_ONLY.test(n.label.trim())),
  );
  const long = nodes.filter((n) => n.label.length > 140);
  const out: Finding[] = [];
  if (empty.length > 0)
    out.push({
      check: "label-empty",
      group: "graph",
      severity: "major",
      detail: `${empty.length} empty label(s)`,
      ids: empty.map((n) => n.id),
    });
  if (json.length > 0)
    out.push({
      check: "label-raw-json",
      group: "graph",
      severity: "major",
      detail: json.map((n) => n.label.slice(0, 60)).join(" | "),
      ids: json.map((n) => n.id),
    });
  if (codes.length > 0)
    out.push({
      check: "label-code-only",
      group: "graph",
      severity: "minor",
      detail: codes.map((n) => `${n.id}="${n.label}"`).join("; "),
      ids: codes.map((n) => n.id),
    });
  if (long.length > 0)
    out.push({
      check: "label-long",
      group: "graph",
      severity: "minor",
      detail: `${long.length} label(s) over 140 characters (longest ${Math.max(...long.map((n) => n.label.length))})`,
      ids: long.map((n) => n.id),
    });
  return out;
}

/** "2026T3" -> [2026, 7]; "2025M10" -> [2025, 10]; "2025S2" -> [2025, 7]; "2025" -> [2025, 0]. */
export function periodKey(period: string): [number, number] | null {
  const m = /^(\d{4})(?:(T|M|S)(\d{1,2}))?$/.exec(period);
  if (!m) return null;
  const year = Number(m[1]);
  if (!m[2]) return [year, 0];
  const n = Number(m[3]);
  const month = m[2] === "T" ? (n - 1) * 3 + 1 : m[2] === "S" ? (n - 1) * 6 + 1 : n;
  const max = m[2] === "T" ? 4 : m[2] === "S" ? 2 : 12;
  return n >= 1 && n <= max ? [year, month] : null;
}

/**
 * Periods are well formed, one frequency per series, and their text order (the order graph.ts lays
 * a series out in) is their time order.
 */
export function checkPeriods(nodes: readonly TraceNode[]): Finding[] {
  const obs = nodes.filter((n) => n.kind === "observation");
  const bad = obs.filter((n) => periodKey(n.period ?? n.label) === null);
  const out: Finding[] = [];
  if (bad.length > 0)
    out.push({
      check: "period-malformed",
      group: "graph",
      severity: "minor",
      detail: [...new Set(bad.map((n) => n.period ?? n.label))].join(", "),
      ids: bad.map((n) => n.id),
    });
  const bySeries = new Map<string, TraceNode[]>();
  for (const n of obs) bySeries.set(n.parents[0] ?? "?", [...(bySeries.get(n.parents[0] ?? "?") ?? []), n]);
  const mixed: string[] = [];
  const disordered: string[] = [];
  for (const [sid, list] of bySeries) {
    const periods = list.map((n) => n.period ?? n.label);
    const freqs = new Set(periods.map((p) => /^\d{4}([TMS])?/.exec(p)?.[1] ?? "A"));
    if (freqs.size > 1) mixed.push(sid);
    const keyed = periods.filter((p) => periodKey(p) !== null);
    const byText = [...keyed].sort((a, b) => a.localeCompare(b));
    const byTime = [...keyed].sort((a, b) => {
      const [ya, ma] = periodKey(a) as [number, number];
      const [yb, mb] = periodKey(b) as [number, number];
      return ya - yb || ma - mb;
    });
    if (byText.join() !== byTime.join()) disordered.push(sid);
  }
  if (mixed.length > 0)
    out.push({
      check: "period-mixed-frequency",
      group: "graph",
      severity: "minor",
      detail: "one series mixes frequencies",
      ids: mixed,
    });
  if (disordered.length > 0)
    out.push({
      check: "period-text-order",
      group: "graph",
      severity: "major",
      detail: "text order of the periods is not their time order: the line runs time backwards",
      ids: disordered,
    });
  return out;
}

/** The same figure twice (same series name and period under two codes) and series with mixed units. */
export function checkObservations(nodes: readonly TraceNode[]): Finding[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out: Finding[] = [];
  const seen = new Map<string, string[]>();
  for (const n of nodes) {
    if (n.kind !== "observation") continue;
    const s = byId.get(n.parents[0] ?? "");
    if (!s) continue;
    const key = `${s.label.trim().toLowerCase()}@${n.period ?? n.label}`;
    seen.set(key, [...(seen.get(key) ?? []), n.id]);
  }
  const dups = [...seen.values()].filter((ids) => ids.length > 1);
  if (dups.length > 0)
    out.push({
      check: "duplicate-observation",
      group: "data",
      severity: "minor",
      detail: `${dups.length} figure(s) drawn twice from series with the same name: ${dups.map((d) => d.join(" = ")).join("; ")}`,
      ids: dups.flat(),
    });
  const units = new Map<string, Set<string>>();
  for (const n of nodes)
    if (n.kind === "observation") {
      const sid = n.parents[0] ?? "?";
      units.set(sid, (units.get(sid) ?? new Set()).add(`${n.unit ?? ""}|${n.scale ?? ""}`));
    }
  const mixed = [...units].filter(([, u]) => u.size > 1).map(([sid]) => sid);
  if (mixed.length > 0)
    out.push({
      check: "series-mixed-units",
      group: "data",
      severity: "minor",
      detail: "one series with several units or scales",
      ids: mixed,
    });
  return out;
}

/** Text of the tool results that mention a series code (the model saw that series). */
function seriesBlock(toolResults: readonly ToolResult[], code: string): string | undefined {
  for (const r of toolResults) {
    const at = r.content.indexOf(`"codigo":"${code}"`);
    if (at < 0) continue;
    const end = r.content.indexOf('"codigo":"', at + 10);
    return r.content.slice(at, end < 0 ? undefined : end);
  }
  return undefined;
}

/**
 * Nodes come from tool results: every operation code, table id, chosen value, series and period on
 * the map appears in the tool output the model read. A miss means the map shows something INE
 * returned but the adapter dropped from the model's view (budget), or something INE never returned.
 */
export function checkProvenance(nodes: readonly TraceNode[], toolResults: readonly ToolResult[]): Finding[] {
  const text = toolResults.map((r) => r.content).join("\n");
  const unseen: string[] = [];
  const unseenObs: string[] = [];
  for (const n of nodes) {
    switch (n.kind) {
      case "operation":
      case "table":
        if (n.code && !text.includes(n.code)) unseen.push(n.id);
        break;
      case "variable": {
        const value = n.label.includes(": ") ? n.label.slice(n.label.indexOf(": ") + 2) : n.label;
        if (!text.includes(value)) unseen.push(n.id);
        break;
      }
      case "series":
        if (!seriesBlock(toolResults, n.code ?? "")) unseen.push(n.id);
        break;
      case "observation": {
        const code = n.parents[0]?.slice("series:".length) ?? "";
        const block = seriesBlock(toolResults, code);
        if (block && !block.includes(`"${n.period ?? n.label}"`)) unseenObs.push(n.id);
        break;
      }
      case "calculation":
        break;
    }
  }
  const out: Finding[] = [];
  if (unseen.length > 0)
    out.push({
      check: "node-not-in-tool-output",
      group: "graph",
      severity: "minor",
      detail: `${unseen.length} station(s) absent from the tool output the model read (dropped by the 12 000-character budget or never returned)`,
      ids: unseen,
    });
  if (unseenObs.length > 0)
    out.push({
      check: "observation-not-in-tool-output",
      group: "graph",
      severity: "minor",
      detail: `${unseenObs.length} observation(s) whose period is missing from their series block`,
      ids: unseenObs,
    });
  return out;
}

// ---------------------------------------------------------------------------
// Citations and calculations against the node set
// ---------------------------------------------------------------------------

export function checkCitations(d: Dictamen, nodes: readonly TraceNode[]): Finding[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const off: string[] = [];
  const offSeries: string[] = [];
  const mismatch: string[] = [];
  for (const c of d.citations) {
    const o = c.observation;
    const id = obsIdOf(o.seriesCode, o.period);
    const n = byId.get(id);
    if (!n) {
      off.push(`${c.ref}=${id}`);
      if (!byId.has(`series:${o.seriesCode}`)) offSeries.push(`${c.ref}=series:${o.seriesCode}`);
    } else if (n.value !== o.value || (n.period ?? n.label) !== o.period)
      mismatch.push(`${c.ref}: map ${n.value} @ ${n.period}, cited ${o.value} @ ${o.period}`);
  }
  const out: Finding[] = [];
  if (off.length > 0)
    out.push({
      check: "citation-off-trail",
      group: "graph",
      severity: "major",
      detail: `${off.length}/${d.citations.length} cited figure(s) not among the trail nodes; the web adds them after the verdict (${off.join(", ")})`,
      ids: off,
    });
  if (offSeries.length > 0)
    out.push({
      check: "citation-series-off-trail",
      group: "graph",
      severity: "major",
      detail: `cited series never drawn during the investigation: ${offSeries.join(", ")}`,
      ids: offSeries,
    });
  if (mismatch.length > 0)
    out.push({
      check: "citation-value-mismatch",
      group: "data",
      severity: "blocker",
      detail: mismatch.join("; "),
      ids: mismatch,
    });
  return out;
}

const close = (a: number, b: number): boolean =>
  Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/**
 * The calculation stations of the finished map (`buildGraph`): one per computation of the dictamen,
 * fed by exactly its cited inputs, and nothing else; the calculator calls of the trail only matter
 * live. Live effects are reported too: a computation no live station announced, a live station whose
 * sign flips at the end, calculator calls the dictamen does not use.
 */
export function checkCalculations(
  d: Dictamen,
  nodes: readonly TraceNode[],
  g: Graph = buildGraph({ nodes: nodes as unknown as WebTraceNode[], dictamen: d as unknown as WebDictamen }),
): Finding[] {
  const trailCalcs = new Map(nodes.filter((n) => n.kind === "calculation").map((n) => [n.id, n]));
  const cites = new Map(d.citations.map((c) => [c.ref, c]));
  const stations = g.nodes.filter((n) => n.kind === "calculation");
  const misnumbered: string[] = [];
  const flipped: string[] = [];
  const parents: string[] = [];
  const undrawn: string[] = [];
  const unannounced: string[] = [];
  const mixedUnits: string[] = [];
  for (const k of d.computations) {
    const inputs = k.inputs.flatMap((ref) => {
      const o = cites.get(ref)?.observation;
      return o ? [obsIdOf(o.seriesCode, o.period)] : [];
    });
    const units = new Set(
      k.inputs.flatMap((ref) => {
        const o = cites.get(ref)?.observation;
        return o ? [`${o.unit}|${o.scale}`] : [];
      }),
    );
    if (units.size > 1) mixedUnits.push(`${k.ref} (${[...units].join(" vs ")})`);
    const mine = stations.filter((n) => n.ref === k.ref);
    if (mine.length !== 1) {
      if (mine.length === 0) undrawn.push(k.ref);
      else misnumbered.push(`${k.ref} drawn ${mine.length} times`);
      continue;
    }
    const station = mine[0] as (typeof stations)[number];
    const live = trailCalcs.get(station.id);
    if (!live) unannounced.push(k.ref);
    else if (live.value !== undefined && !close(live.value, k.result) && close(-live.value, k.result))
      flipped.push(`${k.ref}=${k.result} drawn live as ${station.id}=${live.value}`);
    else if (live.value === undefined || !close(live.value, k.result))
      misnumbered.push(`${k.ref}=${k.result} on the live station ${station.id}=${live.value}`);
    const want = [...new Set(inputs)].sort().join(",");
    const got = [...new Set(g.edges.filter((e) => e.to === station.id).map((e) => e.from))].sort().join(",");
    if (want !== got) parents.push(`${station.id} (${k.ref}): fed by [${got}], inputs [${want}]`);
  }
  // Independent of refs and ids: the drawn calculations, read as (operation, the observations whose
  // lines enter them), must be exactly the dictamen's computations read the same way from their
  // inputs. Nothing here relies on how graph.ts pairs a station with a computation.
  const signature = (name: string, obs: readonly string[]) => `${name}(${[...obs].sort().join(",")})`;
  const drawnSigs = stations
    .map((n) =>
      signature(
        n.label,
        g.edges.filter((e) => e.to === n.id && e.from.startsWith("obs:")).map((e) => e.from),
      ),
    )
    .sort();
  const wantSigs = d.computations
    .map((k) =>
      signature(
        COMPUTATION_NAME[k.kind],
        k.inputs.flatMap((ref) => {
          const o = cites.get(ref)?.observation;
          return o ? [obsIdOf(o.seriesCode, o.period)] : [];
        }),
      ),
    )
    .sort();
  const independent =
    drawnSigs.join(";") === wantSigs.join(";")
      ? []
      : [`drawn [${drawnSigs.join("; ")}] vs computations [${wantSigs.join("; ")}]`];
  // A calculation station with no computation behind it, or one that is not a computation at all.
  const stray = stations
    .filter((n) => !n.ref || !d.computations.some((k) => k.ref === n.ref))
    .map((n) => n.id);
  const kept = new Set(stations.map((n) => n.id));
  const unused = [...trailCalcs.keys()].filter((id) => !kept.has(id));
  const out: Finding[] = [];
  if (misnumbered.length > 0)
    out.push({
      check: "calc-misnumbered",
      group: "graph",
      severity: "blocker",
      detail: `a computation drawn twice, or over a live station of another value: ${misnumbered.join("; ")}`,
      ids: misnumbered,
    });
  if (parents.length > 0)
    out.push({
      check: "calc-parents-not-inputs",
      group: "graph",
      severity: "blocker",
      detail: parents.join("; "),
      ids: parents,
    });
  if (independent.length > 0)
    out.push({
      check: "calc-drawn-vs-computations",
      group: "graph",
      severity: "blocker",
      detail: independent.join("; "),
      ids: independent,
    });
  if (stray.length > 0)
    out.push({
      check: "calc-stray-station",
      group: "graph",
      severity: "blocker",
      detail: `calculation station(s) on the finished map that are no computation of the dictamen: ${stray.join(", ")}`,
      ids: stray,
    });
  if (undrawn.length > 0)
    out.push({
      check: "calc-not-drawn",
      group: "graph",
      severity: "major",
      detail: `computation(s) with no station on the finished map: ${undrawn.join(", ")}`,
      ids: undrawn,
    });
  if (flipped.length > 0)
    out.push({
      check: "calc-sign-flips",
      group: "live",
      severity: "minor",
      detail: `the draft reversed the inputs: the live station shows one sign and the final map the other: ${flipped.join("; ")}`,
      ids: flipped,
    });
  if (unannounced.length > 0)
    out.push({
      check: "calc-not-on-trail",
      group: "live",
      severity: "minor",
      detail: `computation(s) no live calculator station announced; they appear with the verdict: ${unannounced.join(", ")}`,
      ids: unannounced,
    });
  if (unused.length > 0)
    out.push({
      check: "calc-uncited",
      group: "live",
      severity: "info",
      detail: `calculator node(s) drawn live that the dictamen does not use (dropped from the finished map): ${unused.join(", ")}`,
      ids: unused,
    });
  if (mixedUnits.length > 0)
    out.push({
      check: "calc-mixed-units",
      group: "data",
      severity: "major",
      detail: mixedUnits.join("; "),
      ids: mixedUnits,
    });
  return out;
}

// ---------------------------------------------------------------------------
// The graph the reader is shown
// ---------------------------------------------------------------------------

export function checkGraph(g: Graph, d: Dictamen, trailIds: ReadonlySet<string>): Finding[] {
  const out: Finding[] = [];
  const ids = new Set(g.nodes.map((n) => n.id));
  const dangling = g.edges.filter((e) => !ids.has(e.from) || !ids.has(e.to)).map((e) => `${e.from}>${e.to}`);
  if (dangling.length > 0)
    out.push({
      check: "graph-dangling-edge",
      group: "graph",
      severity: "blocker",
      detail: dangling.join("; "),
      ids: dangling,
    });
  const kids = new Map<string, string[]>();
  for (const e of g.edges) kids.set(e.from, [...(kids.get(e.from) ?? []), e.to]);
  const cyc = cycleIds(kids);
  if (cyc.length > 0)
    out.push({
      check: "graph-cycle",
      group: "graph",
      severity: "blocker",
      detail: "cycle in the drawn map",
      ids: cyc,
    });

  // Everything hangs from an operation: a line that starts anywhere else has no name.
  const reached = new Set<string>();
  const stack = g.nodes.filter((n) => n.kind === "operation").map((n) => n.id);
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (reached.has(id)) continue;
    reached.add(id);
    stack.push(...(kids.get(id) ?? []));
  }
  const loose = g.nodes.filter((n) => !reached.has(n.id) && n.id !== VERDICT_ID);
  if (loose.length > 0)
    out.push({
      check: "graph-line-without-operation",
      group: "graph",
      severity: "major",
      detail: `${loose.length} station(s) on a line that starts at no operation (${[...new Set(loose.map((n) => n.kind))].join(", ")})`,
      ids: loose.map((n) => n.id),
    });

  // An operation, table or chosen value no line leaves: a station that leads nowhere.
  const deadEnds = g.nodes.filter(
    (n) => (n.kind === "operation" || n.kind === "table" || n.kind === "variable") && !kids.has(n.id),
  );
  if (deadEnds.length > 0)
    out.push({
      check: "graph-dead-end",
      group: "graph",
      severity: "minor",
      detail: `${deadEnds.length} station(s) no line leaves: ${deadEnds.map((n) => n.id).join(", ")}`,
      ids: deadEnds.map((n) => n.id),
    });

  // Every series and figure the agent consulted is on the finished map, as a station or inside a
  // range: an uncited figure may contradict the verdict, and the reader must be able to find it.
  const shown = new Set(g.nodes.flatMap((n) => [n.id, ...(n.members ?? []).map((m) => m.id)]));
  const dropped = [...trailIds].filter(
    (id) => (id.startsWith("series:") || id.startsWith("obs:")) && !shown.has(id),
  );
  if (dropped.length > 0)
    out.push({
      check: "consulted-figure-not-drawn",
      group: "graph",
      severity: "blocker",
      detail: `${dropped.length} consulted series or figure(s) missing from the finished map: ${dropped.slice(0, 8).join(", ")}`,
      ids: dropped,
    });

  // The stops of a series follow time down its column, as the drawn chain edges link them.
  const byNode = new Map(g.nodes.map((n) => [n.id, n]));
  const span = (n: (typeof g.nodes)[number]): [string, string] => {
    const ps = n.members ? n.members.map((m) => m.period ?? m.label) : [n.period ?? n.label];
    return [ps[0] ?? "", ps[ps.length - 1] ?? ""];
  };
  const key = (p: string): number => {
    const k = periodKey(p);
    return k ? k[0] * 100 + k[1] : Number.NaN;
  };
  const backwards = g.edges
    .filter((e) => e.chain)
    .filter((e) => {
      const a = byNode.get(e.from);
      const b = byNode.get(e.to);
      return a && b && key(span(a)[1]) >= key(span(b)[0]);
    })
    .map((e) => `${e.from}>${e.to}`);
  if (backwards.length > 0)
    out.push({
      check: "drawn-series-runs-back-in-time",
      group: "graph",
      severity: "major",
      detail: `${backwards.length} line segment(s) of a series going from a later period to an earlier one: ${backwards.slice(0, 4).join(", ")}`,
      ids: backwards,
    });

  // A cited figure that feeds a calculation or the verdict while later stops of its series follow it
  // in the column: its line has to run past those later stops, so they seem to feed the result too
  // (unless the next stop feeds the same result).
  const feeds = (id: string): Set<string> =>
    new Set(
      g.edges
        .filter((e) => e.from === id && !e.chain && (e.to === VERDICT_ID || e.to.startsWith("calc:")))
        .map((e) => e.to),
    );
  const through = g.nodes.filter((n) => {
    if (!n.cited) return false;
    const mine = feeds(n.id);
    const next = g.edges.find((e) => e.chain && e.from === n.id)?.to;
    return mine.size > 0 && next !== undefined && [...mine].some((t) => !feeds(next).has(t));
  });
  if (through.length > 0)
    out.push({
      check: "feeder-before-later-stops",
      group: "graph",
      severity: "info",
      detail: `${through.length} cited figure(s) followed by later stops of their series: the layout must send their line to the result down a side lane (the visual pass measures lines through stations): ${through.map((n) => n.id).join(", ")}`,
      ids: through.map((n) => n.id),
    });

  // Every cited figure reaches the verdict terminus.
  const toVerdict = new Set<string>([VERDICT_ID]);
  const parents = new Map<string, string[]>();
  for (const e of g.edges) parents.set(e.to, [...(parents.get(e.to) ?? []), e.from]);
  const up = [VERDICT_ID];
  while (up.length > 0) {
    const id = up.pop() as string;
    for (const p of parents.get(id) ?? [])
      if (!toVerdict.has(p)) {
        toVerdict.add(p);
        up.push(p);
      }
  }
  // A citation of a series the investigation never returned is left off the map on purpose (the
  // notary objected to it; citation-series-off-trail reports it).
  const unseen = new Set(d.objections.flatMap((o) => (o.code === "unseen_series" && o.ref ? [o.ref] : [])));
  const stranded = d.citations
    .filter((c) => !unseen.has(c.ref))
    .map((c) => obsIdOf(c.observation.seriesCode, c.observation.period))
    .filter((id) => !toVerdict.has(id));
  if (stranded.length > 0)
    out.push({
      check: "cited-not-reaching-verdict",
      group: "graph",
      severity: "major",
      detail: stranded.join(", "),
      ids: stranded,
    });

  const synthetic = g.nodes.filter(
    (n) => n.id !== VERDICT_ID && !n.id.startsWith("range:") && !trailIds.has(n.id),
  );
  const placeholder = synthetic.filter((n) => n.kind === "table");
  if (placeholder.length > 0)
    out.push({
      check: "graph-placeholder-table",
      group: "graph",
      severity: "major",
      detail: `table station(s) the web invented to hang a cited figure from, named only "Tabla <id>": ${placeholder.map((n) => n.id).join(", ")}`,
      ids: placeholder.map((n) => n.id),
    });

  const real = g.nodes.filter((n) => n.id !== VERDICT_ID);
  if (real.length === 0)
    out.push({
      check: "map-empty",
      group: "graph",
      severity: d.citations.length > 0 ? "major" : "minor",
      detail: "no station besides the verdict",
    });
  else if (real.length < 3)
    out.push({
      check: "map-tiny",
      group: "graph",
      severity: "minor",
      detail: `${real.length} station(s) only`,
    });
  if (g.edges.some((e) => e.dashed))
    out.push({
      check: "verdict-unfed",
      group: "graph",
      severity: "info",
      detail: "no figure reaches the verdict: dotted endings",
    });
  return out;
}

// ---------------------------------------------------------------------------
// Live growth
// ---------------------------------------------------------------------------

export interface LiveMetrics {
  /** Started to the first trail event that carried a node. */
  readonly firstNodeMs: number | null;
  /** Longest stretch without a new node, from start to the final event. */
  readonly maxNodeGapMs: number;
  /** Longest stretch without any event. */
  readonly maxEventGapMs: number;
  /** Final event time minus the last node's time: the map stands still while drafting and notarising. */
  readonly tailMs: number;
  readonly totalMs: number;
}

export function liveMetrics(timeline: readonly TimelineEvent[]): LiveMetrics {
  const end = timeline.find((e) => e.type === "final" || e.type === "error")?.t ?? timeline.at(-1)?.t ?? 0;
  const nodeTimes = timeline.filter((e) => e.type === "trail" && (e.nodes?.length ?? 0) > 0).map((e) => e.t);
  const marks = [0, ...nodeTimes, end];
  let maxNodeGapMs = 0;
  for (let i = 1; i < marks.length; i++)
    maxNodeGapMs = Math.max(maxNodeGapMs, (marks[i] as number) - (marks[i - 1] as number));
  const times = [0, ...timeline.map((e) => e.t)];
  let maxEventGapMs = 0;
  for (let i = 1; i < times.length; i++)
    maxEventGapMs = Math.max(maxEventGapMs, (times[i] as number) - (times[i - 1] as number));
  return {
    firstNodeMs: nodeTimes[0] ?? null,
    maxNodeGapMs,
    maxEventGapMs,
    tailMs: end - (nodeTimes.at(-1) ?? 0),
    totalMs: end,
  };
}

/** Thresholds for the live findings, in milliseconds. */
export const LIVE_LIMITS = { firstNode: 15_000, nodeGap: 20_000, eventGap: 15_000 } as const;

export function checkLive(timeline: readonly TimelineEvent[], finalNodes: readonly TraceNode[]): Finding[] {
  const out: Finding[] = [];
  const labels = new Map<string, string>();
  const relabelled: string[] = [];
  const repeated: string[] = [];
  for (const e of timeline)
    for (const n of e.nodes ?? []) {
      const before = labels.get(n.id);
      if (before !== undefined) {
        repeated.push(n.id);
        if (before !== n.label) relabelled.push(`${n.id}: "${before}" -> "${n.label}"`);
      }
      labels.set(n.id, n.label);
    }
  if (repeated.length > 0)
    out.push({
      check: "live-repeated-node",
      group: "live",
      severity: "major",
      detail: `${repeated.length} node(s) sent twice`,
      ids: repeated,
    });
  if (relabelled.length > 0)
    out.push({
      check: "live-relabelled",
      group: "live",
      severity: "major",
      detail: relabelled.join("; "),
      ids: relabelled,
    });
  const finalIds = new Set(finalNodes.map((n) => n.id));
  const lost = [...labels.keys()].filter((id) => !finalIds.has(id));
  const unseen = [...finalIds].filter((id) => !labels.has(id));
  if (lost.length > 0 || unseen.length > 0)
    out.push({
      check: "live-differs-from-permalink",
      group: "live",
      severity: "major",
      detail: `${lost.length} node(s) shown live but not in the saved trail, ${unseen.length} saved but never streamed`,
      ids: [...lost, ...unseen],
    });
  const m = liveMetrics(timeline);
  if (m.firstNodeMs === null && timeline.some((e) => e.type === "final"))
    out.push({
      check: "live-no-node",
      group: "live",
      severity: "minor",
      detail: "the map never grew during the run",
    });
  else if (m.firstNodeMs !== null && m.firstNodeMs > LIVE_LIMITS.firstNode)
    out.push({
      check: "live-slow-first-node",
      group: "live",
      severity: "minor",
      detail: `first station after ${(m.firstNodeMs / 1000).toFixed(1)} s`,
    });
  if (m.maxNodeGapMs > LIVE_LIMITS.nodeGap)
    out.push({
      check: "live-node-gap",
      group: "live",
      severity: "minor",
      detail: `${(m.maxNodeGapMs / 1000).toFixed(1)} s without a new station`,
    });
  if (m.maxEventGapMs > LIVE_LIMITS.eventGap)
    out.push({
      check: "live-event-gap",
      group: "live",
      severity: "minor",
      detail: `${(m.maxEventGapMs / 1000).toFixed(1)} s without any event`,
    });
  return out;
}

// ---------------------------------------------------------------------------
// Everything for one record
// ---------------------------------------------------------------------------

export interface StructuralResult {
  readonly findings: Finding[];
  readonly live: LiveMetrics;
  readonly counts: Record<string, number>;
}

export function checkRecord(
  d: Dictamen,
  timeline: readonly TimelineEvent[],
  toolResults: readonly ToolResult[],
): StructuralResult {
  const steps = stepsOf(d);
  const nodes = steps.flatMap((s) => s.nodes);
  const g = graphOf(d);
  const counts: Record<string, number> = {
    nodes: nodes.length,
    graphNodes: g.nodes.length,
    graphEdges: g.edges.length,
  };
  for (const n of nodes) counts[n.kind] = (counts[n.kind] ?? 0) + 1;
  counts.ranges = g.nodes.filter((n) => n.members).length;
  counts.citations = d.citations.length;
  counts.computations = d.computations.length;
  return {
    findings: [
      ...checkIds(nodes),
      ...checkParents(steps),
      ...checkCycles(nodes),
      ...checkReachable(nodes),
      ...checkCaps(steps),
      ...checkLabels(nodes),
      ...checkPeriods(nodes),
      ...checkObservations(nodes),
      ...checkProvenance(nodes, toolResults),
      ...checkCitations(d, nodes),
      ...checkCalculations(d, nodes),
      ...checkGraph(g, d, new Set(nodes.map((n) => n.id))),
      ...checkLive(timeline, nodes),
    ],
    live: liveMetrics(timeline),
    counts,
  };
}
