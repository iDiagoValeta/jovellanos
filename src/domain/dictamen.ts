/**
 * Core vocabulary of Jovellanos. Pure types: no runtime dependencies.
 * A Dictamen is the published outcome of verifying one claim against INE data.
 */

export type Verdict = "justified" | "unjustified" | "misleading" | "unverifiable";

/** One INE observation: the atomic, citable fact. */
export interface Observation {
  /** INE series code, e.g. "EPA452434". */
  readonly seriesCode: string;
  /** Series name as INE publishes it, e.g. "Tasa de paro de la población. Ambos sexos. Total Nacional. Total." */
  readonly seriesName: string;
  /** Period label as INE publishes it, e.g. "2026T3", "2025", "2026M10". */
  readonly period: string;
  /** ISO date INE attaches to the observation (start of the period). */
  readonly date: string;
  readonly value: number;
  /** Unit as INE publishes it, e.g. "Tasas", "Personas", "Euros". */
  readonly unit: string;
  /**
   * Scale INE attaches to the value, trimmed: "" for none, "Miles", "Millones", ... A value of
   * 3500 with scale "Miles" means 3.5 million.
   */
  readonly scale: string;
  /** INE table id when known, e.g. "65334". */
  readonly tableId?: string;
}

/** A figure the dictamen relies on, with its provenance and notary status. */
export interface Citation {
  /** Stable reference used by computations and by the reasoning text, e.g. "c1". */
  readonly ref: string;
  readonly observation: Observation;
  /** Raw INE API URL that returns this exact observation. */
  readonly apiUrl: string;
  /** Human INEbase page for the table or series. */
  readonly ineUrl: string;
  /** What this figure shows in the context of the claim (Spanish). */
  readonly note: string;
  /**
   * Recent history of the cited series, oldest first, straight from the raw INE API, for the
   * reader's chart. Absent when it could not be fetched; never required for a verdict.
   */
  readonly series?: readonly SeriesPoint[];
}

export interface SeriesPoint {
  readonly period: string;
  /** ISO date of the observation. */
  readonly date: string;
  readonly value: number;
}

export type ComputationKind = "difference" | "percent_change" | "ratio" | "sum" | "mean";

/** Deterministic arithmetic over cited figures, recomputed by the notary. */
export interface Computation {
  readonly ref: string;
  readonly kind: ComputationKind;
  /** Citation refs used as operands, in order. */
  readonly inputs: readonly string[];
  readonly result: number;
  /** Plain-language description (Spanish), e.g. "Variación del paro entre 2019T4 y 2026T3". */
  readonly label: string;
}

export interface NotaryObjection {
  readonly code:
    | "unseen_series"
    | "value_mismatch"
    | "not_found"
    | "bad_arithmetic"
    | "ungrounded_number"
    | "missing_citation";
  readonly ref?: string;
  /** English, for logs and for the repair prompt. */
  readonly detail: string;
}

export type TraceNodeKind = "operation" | "table" | "variable" | "series" | "observation" | "calculation";

/**
 * A station of the map the reader watches grow: one thing the agent reached on its way through INE.
 * Nodes come only from what INE actually returned (tool results) or from the calculator, never from
 * the model's own text.
 */
export interface TraceNode {
  /**
   * Stable id within one dictamen. Formats: operation `op:<Codigo>` ("op:EPA"), table
   * `table:<Id>` ("table:65334"), variable `var:<tableId>:<valueId>` ("var:65334:454"), series
   * `series:<COD>`, observation `obs:<COD>@<period>` ("obs:EPA452434@2026T3"), calculation
   * `calc:<n>` ("calc:1").
   */
  readonly id: string;
  readonly kind: TraceNodeKind;
  /** Short Spanish label as INE names it, e.g. "Sexo: Ambos sexos", "2026T3". */
  readonly label: string;
  /** INE code shown in mono: operation code, table id, series code, period. */
  readonly code?: string;
  /**
   * Ids of the nodes this one descends from (the map edges). Operations have none; table: the
   * operation; variable: the table; series: the table plus the chosen variables that appear in its
   * name; observation: the series; calculation: the observations it used, when known.
   */
  readonly parents: readonly string[];
  /** Observation and calculation nodes only. */
  readonly value?: number;
  readonly unit?: string;
  readonly scale?: string;
  readonly period?: string;
}

/** One step of the visible investigation trail. */
export interface TrailStep {
  readonly at: string;
  readonly kind: "tool_call" | "tool_result" | "note";
  /** Short Spanish line for the reader, e.g. "Consulto la Encuesta de Población Activa". */
  readonly summary: string;
  readonly tool?: string;
  /** Nodes first discovered in this step (never repeated across the steps of one dictamen). */
  readonly nodes?: readonly TraceNode[];
}

export interface Dictamen {
  readonly id: string;
  readonly claim: string;
  readonly verdict: Verdict;
  /** One-sentence ruling in Spanish. */
  readonly headline: string;
  /** Reasoning in Spanish; references figures as [c1], [k1]. */
  readonly reasoning: string;
  readonly citations: readonly Citation[];
  readonly computations: readonly Computation[];
  /** Methodological caveats in Spanish (definitions, breaks in series, provisional data). */
  readonly caveats: readonly string[];
  readonly trail: readonly TrailStep[];
  /** Objections the notary raised and could not clear (non-empty only when downgraded). */
  readonly objections: readonly NotaryObjection[];
  readonly model: string;
  readonly createdAt: string;
  readonly durationMs: number;
}
