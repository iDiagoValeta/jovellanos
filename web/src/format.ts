import type { Citation, Computation, ComputationKind, ObjectionCode, Observation, Verdict } from "./types";

const MINUS = "−";
const NBSP = " ";

const plain = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 3, useGrouping: "always" });
const signed = new Intl.NumberFormat("es-ES", {
  maximumFractionDigits: 2,
  signDisplay: "exceptZero",
  useGrouping: "always",
});
const dateFmt = new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "long", year: "numeric" });

export const num = (n: number): string => plain.format(n).replace("-", MINUS);
export const signedNum = (n: number): string => signed.format(n).replace("-", MINUS);

/** Fixed number of decimals, so a count-up animation does not jitter. */
export function fixed(n: number, decimals: number): string {
  return new Intl.NumberFormat("es-ES", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: "always",
  })
    .format(n)
    .replace("-", MINUS);
}

export const longDate = (iso: string): string => dateFmt.format(new Date(iso));

const dayKey = (d: Date): string => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const weekdayFmt = new Intl.DateTimeFormat("es-ES", { weekday: "long", day: "numeric", month: "long" });

/** History group of a date: "Hoy", "Ayer", "Lunes, 23 de noviembre", or the full date in another year. */
export function dayLabel(date: Date, now = new Date()): string {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (dayKey(date) === dayKey(today)) return "Hoy";
  if (dayKey(date) === dayKey(yesterday)) return "Ayer";
  const text = date.getFullYear() === now.getFullYear() ? weekdayFmt.format(date) : dateFmt.format(date);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** How long to wait, for a Retry-After: "unos segundos", "3 minutos", "2 horas". */
export function waitText(seconds: number): string {
  if (seconds < 60) return "unos segundos";
  if (seconds < 3600) {
    const m = Math.ceil(seconds / 60);
    return m === 1 ? "1 minuto" : `${m} minutos`;
  }
  const h = Math.ceil(seconds / 3600);
  return h === 1 ? "1 hora" : `${h} horas`;
}

export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}${NBSP}s` : `${Math.floor(s / 60)}${NBSP}min ${s % 60}${NBSP}s`;
}

/** m:ss for timeline offsets and the elapsed counter. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Only https links from the server are rendered as links; anything else stays plain text. */
export function safeHttpsUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Verdicts
// ---------------------------------------------------------------------------

export const VERDICT_LABEL: Record<Verdict, string> = {
  justified: "Justificada",
  unjustified: "No justificada",
  misleading: "Matizable",
  unverifiable: "Sin datos en el INE",
};

/** The server may send a verdict this build does not know: treat it as "no data". */
export function verdictOf(value: unknown): Verdict {
  return typeof value === "string" && value in VERDICT_LABEL ? (value as Verdict) : "unverifiable";
}

export const COMPUTATION_NAME: Record<ComputationKind, string> = {
  difference: "Diferencia",
  percent_change: "Variación porcentual",
  ratio: "Cociente",
  sum: "Suma",
  mean: "Media",
};

export const OBJECTION_LABEL: Record<ObjectionCode, string> = {
  unseen_series: "La serie citada no figura entre las que se consultaron",
  value_mismatch: "El valor citado no coincide con el que publica el INE",
  not_found: "El INE no publica ese dato",
  bad_arithmetic: "Las operaciones no cuadran con las cifras citadas",
  ungrounded_number: "Una cifra del texto no tiene cita que la respalde",
  missing_citation: "Falta una cita para una cifra",
};

// ---------------------------------------------------------------------------
// Figures
// ---------------------------------------------------------------------------

const SCALE_FACTOR: Record<string, number> = {
  "": 1,
  unidades: 1,
  unidad: 1,
  miles: 1e3,
  millones: 1e6,
  "miles de millones": 1e9,
};

const PERCENT_UNITS = new Set(["tasas", "tasa", "porcentaje", "porcentajes", "%"]);

export interface Figure {
  /** Headline form: "10,18", "318.005", "3,5 millones". */
  big: string;
  unit: string;
  /** INE "Tasas" and "Porcentaje" are percentages: show "10,18 %" instead of the word. */
  percent: boolean;
  /** Exact form as INE publishes it when a scale applies: "3.500 miles". */
  exact: string | null;
}

/** Formats an observation, resolving INE's scale ("Miles" 3500 reads "3,5 millones"). */
export function figure(o: Pick<Observation, "unit" | "scale">, value: number, decimals?: number): Figure {
  const scale = (o.scale ?? "").trim().toLowerCase();
  const factor = SCALE_FACTOR[scale] ?? 1;
  const fmt = (n: number) => (decimals === undefined ? num(n) : fixed(n, decimals));
  const percent = PERCENT_UNITS.has(o.unit.trim().toLowerCase());
  if (factor === 1) return { big: fmt(value), unit: o.unit, percent, exact: null };
  const actual = value * factor;
  let big: string;
  if (Math.abs(actual) >= 1e9) big = `${fmt(actual / 1e9)}${NBSP}mil millones`;
  else if (Math.abs(actual) >= 1e6) big = `${fmt(actual / 1e6)}${NBSP}millones`;
  else big = fmt(actual);
  return { big, unit: o.unit, percent, exact: `${num(value)}${NBSP}${scale}` };
}

/** The number with its percent sign when it is a rate: "10,18 %", "318.005". */
export const numPart = (f: Figure): string => (f.percent ? `${f.big}${NBSP}%` : f.big);
/** The unit word to show next to the number; empty for rates, whose unit is the percent sign. */
export const unitPart = (f: Figure): string => (f.percent ? "" : f.unit);
/** Full inline form: "10,18 %", "318.005 Personas". */
export const showValue = (f: Figure): string => (f.percent ? numPart(f) : `${f.big}${NBSP}${f.unit}`);

export const withUnit = (c: Citation): string => showValue(figure(c.observation, c.observation.value));

/** Decimals needed to show a value without losing what INE published (max 2). */
export function decimalsOf(value: number): number {
  const s = String(Math.abs(value));
  const dot = s.indexOf(".");
  return dot < 0 ? 0 : Math.min(2, s.length - dot - 1);
}

/** Ledger text of a computation: "(9,87 → 10,18) = +3,14 %". */
export function ledger(k: Computation, byRef: Map<string, Citation>): { formula: string; result: string } {
  const values = k.inputs.map((ref) => byRef.get(ref)?.observation.value);
  const shown = values.map((v) => (v === undefined ? "?" : num(v)));
  const rawUnit = byRef.get(k.inputs[0] ?? "")?.observation.unit ?? "";
  // A gap between two rates is read in percentage points, not in "Tasas".
  const unit =
    k.kind === "difference" && PERCENT_UNITS.has(rawUnit.trim().toLowerCase()) ? "puntos" : rawUnit;
  switch (k.kind) {
    case "difference":
      return { formula: `(${shown.join(" → ")})`, result: `${signedNum(k.result)}${NBSP}${unit}`.trim() };
    case "percent_change":
      return { formula: `(${shown.join(" → ")})`, result: `${signedNum(k.result)}${NBSP}%` };
    case "ratio":
      return { formula: shown.join(" ÷ "), result: num(k.result) };
    case "sum":
      return { formula: shown.join(" + "), result: `${num(k.result)}${NBSP}${unit}`.trim() };
    case "mean":
      return { formula: `media de ${shown.join(", ")}`, result: `${num(k.result)}${NBSP}${unit}`.trim() };
  }
}

/**
 * Short name of an INE series: its names end in totals that say little ("Tasa de paro de la población.
 * Ambos sexos. Total Nacional. Total." reads "Tasa de paro de la población"). The full name stays in
 * the source details.
 */
export const shortName = (name: string): string =>
  name
    .replace(/\.\s*$/, "")
    .split(". ")
    .filter((part, i) => i === 0 || !/^(Total|Total Nacional|Ambos sexos)$/i.test(part.trim()))
    .join(". ");

/** Keeps "5 %" together: a percent sign alone at the start of a line is a typographic fault. */
export const tidy = (text: string): string => text.replace(/(\d) %/g, `$1${NBSP}%`);
