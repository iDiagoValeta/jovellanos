/**
 * Wire types of the HTTP API. They mirror src/domain/dictamen.ts, src/domain/thread.ts and the event unions in
 * src/application/ports/index.ts. They are duplicated on purpose: web/ is its own package and
 * must not import server code. Keep both in sync when the contract changes.
 */

export type Verdict = "justified" | "unjustified" | "misleading" | "unverifiable";

export interface Observation {
  seriesCode: string;
  seriesName: string;
  period: string;
  date: string;
  value: number;
  unit: string;
  /** Scale INE attaches to the value, e.g. "Unidades", "Miles", "Millones". */
  scale: string;
  tableId?: string;
}

/** One raw INE observation of a series, used to draw its history. */
export interface SeriesPoint {
  period: string;
  date: string;
  value: number;
}

export interface Citation {
  ref: string;
  observation: Observation;
  apiUrl: string;
  ineUrl: string;
  note: string;
  /** Last raw observations of the series (about 12 to 24), when the backend adds them. */
  series?: SeriesPoint[];
}

export type ComputationKind = "difference" | "percent_change" | "ratio" | "sum" | "mean";

export interface Computation {
  ref: string;
  kind: ComputationKind;
  inputs: string[];
  result: number;
  label: string;
}

export type ObjectionCode =
  | "unseen_series"
  | "value_mismatch"
  | "not_found"
  | "bad_arithmetic"
  | "ungrounded_number"
  | "missing_citation";

export interface NotaryObjection {
  code: ObjectionCode;
  ref?: string;
  detail: string;
}

export type TraceNodeKind = "operation" | "table" | "variable" | "series" | "observation" | "calculation";

/**
 * One station of the trace map, as INE returned it. Ids: "op:EPA", "table:65334", "var:65334:454",
 * "series:EPA452434", "obs:EPA452434@2026T3", "calc:1". `parents` are the ids it descends from.
 */
export interface TraceNode {
  id: string;
  kind: TraceNodeKind;
  label: string;
  code?: string;
  parents: string[];
  value?: number;
  unit?: string;
  scale?: string;
  period?: string;
}

export interface TrailStep {
  at: string;
  kind: "tool_call" | "tool_result" | "note";
  summary: string;
  tool?: string;
  /** Nodes first discovered in this step (never repeated within a dictamen). */
  nodes?: TraceNode[];
}

export interface Dictamen {
  id: string;
  claim: string;
  verdict: Verdict;
  headline: string;
  reasoning: string;
  citations: Citation[];
  computations: Computation[];
  caveats: string[];
  trail: TrailStep[];
  objections: NotaryObjection[];
  model: string;
  createdAt: string;
  durationMs: number;
}

/** Mirrors src/domain/thread.ts. */
export type TurnIntent = "discuss" | "verify" | "out_of_scope";

export interface ThreadSource {
  /** Thread-wide reference the reply cites ("c3"). */
  ref: string;
  dictamenId: string;
  localRef: string;
  claim: string;
  observation: Observation;
  apiUrl: string;
  ineUrl: string;
}

export interface ThreadCalculation {
  ref: string;
  dictamenId: string;
  localRef: string;
  claim: string;
  kind: ComputationKind;
  result: number;
  label: string;
  inputs: string[];
}

export interface Turn {
  id: string;
  threadId: string;
  seq: number;
  question: string;
  intent: TurnIntent;
  createdAt: string;
  reply?: string;
  sources?: ThreadSource[];
  calculations?: ThreadCalculation[];
  notices?: string[];
  multiple?: boolean;
  claim?: string;
  dictamenId?: string;
  model: string;
  durationMs: number;
}

export type TurnView = Turn & { dictamen?: Dictamen; dictamenState?: "done" | "running" | "missing" };

export interface ThreadView {
  /** The dictamen this thread continues. */
  dictamenId: string;
  id: string;
  root: Dictamen;
  turns: TurnView[];
  pending: { id: string; question: string } | null;
}

export type TurnEvent =
  | { type: "started"; id: string; threadId: string; question: string; at: string }
  | { type: "classified"; id: string; intent: TurnIntent; claim?: string; at: string }
  | { type: "checking"; id: string; ok: boolean; summary: string; at: string }
  | { type: "final"; id: string; turn: Turn }
  | { type: "error"; id: string; message: string; at: string };

export type ProgressEvent =
  | { type: "started"; id: string; claim: string; at: string }
  | { type: "trail"; id: string; step: TrailStep }
  | { type: "drafted"; id: string; verdict: Verdict; at: string }
  | { type: "notary"; id: string; ref: string; ok: boolean; summary: string; at: string }
  | { type: "final"; id: string; dictamen: Dictamen }
  | { type: "error"; id: string; message: string; at: string };
