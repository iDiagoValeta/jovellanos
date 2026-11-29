/**
 * Maps raw results of the official INE MCP server (es-ine/mcp) to what the application needs:
 * text for the model (compacted, capped), the observations it contained, a Spanish trail line.
 */

import type { ToolOutcome } from "../../../application/ports/index.js";
import type { Observation } from "../../../domain/dictamen.js";

/** Characters of tool output handed to the model. */
export const MAX_CONTENT_CHARS = 12_000;

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

export function truncate(text: string, max = MAX_CONTENT_CHARS): string {
  return text.length <= max
    ? text
    : `${text.slice(0, max)}\n[... salida truncada: ${text.length - max} caracteres más]`;
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Params object every INE MCP tool takes. */
function paramsOf(args: Readonly<Record<string, unknown>>): Json {
  return isObj(args.params) ? args.params : {};
}

function queriesOf(items: unknown[]): string[] {
  return items.flatMap((i) => (typeof i === "string" ? [i] : isObj(i) ? arr(i.queries).map(str) : []));
}

/** "2026T3", "2026M10", "2026S1"; an annual period (no sub-year label) is just the year. */
export function periodLabel(year: unknown, periodName: unknown): string {
  const y = str(year);
  const name = str(periodName).trim();
  // Annual data come as "A" and INE labels them with the bare year ("2011").
  return name === "" || name === "A" ? y : `${y}${name}`;
}

/** A short INE period name ("T3", "M10", "S1", "A") that `periodLabel` can glue to the year. */
const SHORT_PERIOD = /^(?:A|[TMS]\d{1,2})?$/;
const ROMAN: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4 };

interface RawPeriod {
  readonly year: string;
  readonly code: string;
  readonly name: string;
  /** ISO date of the start of the period. */
  readonly date: string;
}

/**
 * Period labels of one series. Some operations (the Estadística Continua de Población) name their
 * quarters by a date ("1 de octubre de", code "IV"), and gluing that to the year gave
 * "20261 de octubre de"; the raw API, queried by date as the notary does, calls the same observation
 * "2026T4". Such names get the standard label when the code and start month of every dated point of
 * the series agree on one frequency (so a lone "I" in January is told from a semester by its
 * siblings); otherwise INE's own wording, "1 de octubre de 2026", as the raw API writes it.
 */
function seriesPeriods(points: readonly RawPeriod[], periodicity?: number): string[] {
  const dated = points.filter((p) => !SHORT_PERIOD.test(p.name));
  const month = (p: RawPeriod) => Number(p.date.slice(5, 7));
  const unnamed = unnamedLabel(
    points.filter((p) => p.name === ""),
    month,
    periodicity,
  );
  const fits = (n: (p: RawPeriod) => number | undefined, start: (k: number) => number) =>
    dated.every((p) => {
      const k = n(p);
      return k !== undefined && month(p) === start(k);
    });
  const roman = (max: number) => (p: RawPeriod) => {
    const k = ROMAN[p.code.trim().toUpperCase()];
    return k !== undefined && k <= max ? k : undefined;
  };
  const numeric = (p: RawPeriod) => {
    const k = /^\d{1,2}$/.test(p.code.trim()) ? Number(p.code) : undefined;
    return k !== undefined && k >= 1 && k <= 12 ? k : undefined;
  };
  const standard: ((p: RawPeriod) => string) | undefined =
    dated.length === 0
      ? undefined
      : fits(roman(4), (k) => (k - 1) * 3 + 1)
        ? (p) => `${p.year}T${roman(4)(p)}`
        : fits(roman(2), (k) => (k - 1) * 6 + 1)
          ? (p) => `${p.year}S${roman(2)(p)}`
          : fits(numeric, (k) => k)
            ? (p) => `${p.year}M${String(numeric(p)).padStart(2, "0")}`
            : undefined;
  return points.map((p) =>
    p.name === ""
      ? unnamed(p)
      : SHORT_PERIOD.test(p.name)
        ? periodLabel(p.year, p.name)
        : (standard?.(p) ?? `${p.name} ${p.year}`.replace(/\s+/g, " ").trim()),
  );
}

/** Months per period of INE's table periodicities (`FK_Periodicidad`): monthly, quarterly, ... */
const PERIOD_MONTHS: Readonly<Record<number, number>> = { 1: 1, 3: 3, 6: 6, 12: 12 };

/**
 * Labels for points INE sent without a period name. Some data results leave it out for monthly and
 * quarterly series, and the bare year then labelled three quarters "2026": the case file kept one of
 * them and the map and the citations disagreed. The frequency comes from the table's periodicity
 * when the tables step listed it, else from the start months of the series (a sub-annual series has
 * a start month other than January, or two points in one year); the label is the raw API's.
 */
function unnamedLabel(
  points: readonly RawPeriod[],
  month: (p: RawPeriod) => number,
  periodicity?: number,
): (p: RawPeriod) => string {
  const months = new Set(points.map(month));
  const years = points.map((p) => p.year);
  const subAnnual = [...months].some((m) => m !== 1) || new Set(years).size < years.length;
  const step =
    (periodicity !== undefined ? PERIOD_MONTHS[periodicity] : undefined) ??
    (!subAnnual
      ? 12
      : [...months].every((m) => m === 1 || m === 7)
        ? 6
        : [...months].every((m) => (m - 1) % 3 === 0)
          ? 3
          : 1);
  return (p) => {
    const m = month(p);
    if (step === 12 || !(m >= 1 && m <= 12) || (m - 1) % step !== 0) return p.year;
    const k = (m - 1) / step + 1;
    return step === 3
      ? `${p.year}T${k}`
      : step === 6
        ? `${p.year}S${k}`
        : `${p.year}M${String(m).padStart(2, "0")}`;
  };
}

/** INE returns "2026-07-01T00:00:00.000+02:00": the date part is the (local) start of the period. */
function isoDate(fecha: unknown): string {
  return str(fecha).slice(0, 10);
}

interface TableData {
  readonly observations: Observation[];
  readonly compact: string;
  readonly counts: { readonly code: string; readonly n: number }[];
}

/** Parses `ine_select_multiple_table_data`: every series and observation, minus the noise. */
export function parseTableData(raw: unknown, periodicities: TablePeriods = new Map()): TableData | undefined {
  if (!isObj(raw)) return undefined;
  const observations: Observation[] = [];
  const counts: { code: string; n: number }[] = [];
  const blocks: Json[] = [];
  for (const block of arr(raw.results)) {
    if (!isObj(block)) continue;
    const source = isObj(block.source) ? block.source : {};
    const table = isObj(source.table) ? source.table : {};
    const operation = isObj(source.operation) ? source.operation : {};
    const tableId = str(table.id) || str(block.table_id);
    const series: Json[] = [];
    for (const s of arr(block.results)) {
      if (!isObj(s)) continue;
      const code = str(s.COD);
      if (code === "") continue;
      const unit = isObj(s.Unidad) ? str(s.Unidad.Nombre).trim() : "";
      const scale = isObj(s.Escala) ? str(s.Escala.Nombre).trim() : "";
      const name = str(s.Nombre).trim();
      const data: Json[] = [];
      const points: { raw: RawPeriod; value: number }[] = [];
      for (const d of arr(s.Data)) {
        if (!isObj(d) || typeof d.Valor !== "number" || !Number.isFinite(d.Valor)) continue;
        const p = isObj(d.Periodo) ? d.Periodo : {};
        // With det=0 the server flattens the period to "T3_Periodo": "T3" (no Periodo object).
        const name = str(p.Nombre).trim() || str(d.T3_Periodo).trim();
        points.push({
          raw: { year: str(d.Anyo), code: str(p.Codigo), name, date: isoDate(d.Fecha) },
          value: d.Valor,
        });
      }
      const periods = seriesPeriods(
        points.map((p) => p.raw),
        periodicities.get(tableId),
      );
      for (const [i, { raw, value }] of points.entries()) {
        const period = periods[i] ?? "";
        const date = raw.date;
        if (period === "" || date === "") continue;
        observations.push({
          seriesCode: code,
          seriesName: name,
          period,
          date,
          value,
          unit,
          scale,
          ...(tableId ? { tableId } : {}),
        });
        data.push({ periodo: period, fecha: date, valor: value });
      }
      counts.push({ code, n: data.length });
      series.push({ codigo: code, nombre: name, unidad: unit, escala: scale || undefined, datos: data });
    }
    blocks.push({
      operacion: str(operation.name) ? `${str(operation.name)} (${str(operation.id)})` : undefined,
      tabla: str(table.name) ? `${str(table.name)} (${tableId})` : tableId || undefined,
      url: str(table.url) || undefined,
      series,
    });
  }
  return { observations, compact: fitToBudget(blocks, MAX_CONTENT_CHARS), counts };
}

/**
 * Compact JSON for the model. When it does not fit, whole series are dropped from the end (never
 * half a series, which would read as if INE had no later data) and the result says which ones, so
 * the model can ask for them again instead of assuming they do not exist.
 */
function fitToBudget(blocks: Json[], max: number): string {
  const render = (b: Json[], dropped: string[]): string =>
    JSON.stringify({
      resultados: b,
      ...(dropped.length
        ? {
            series_omitidas: dropped,
            aviso:
              "Salida demasiado larga: estas series no se muestran. Pídelas en otra llamada, con menos series o menos periodos.",
          }
        : {}),
    });
  const whole = render(blocks, []);
  if (whole.length <= max) return whole;
  const kept = blocks.map((b) => ({ ...b, series: [...arr(b.series)] }));
  const dropped: string[] = [];
  while (render(kept, dropped).length > max) {
    // The last series of the last block that still has one.
    const block = [...kept].reverse().find((b) => b.series.length > 0);
    const gone = block?.series.pop();
    if (!gone) break;
    dropped.push(isObj(gone) ? str(gone.codigo) : "?");
  }
  return render(kept, dropped);
}

const SERVER_ERROR = "El servidor del INE ha devuelto un error";

/** Table names seen in `ine_select_multiple_tables`, to name the table when it is opened. */
export type TableNames = Map<string, string>;
/** Table periodicities (`FK_Periodicidad`) seen in `ine_select_multiple_tables`, by table id. */
export type TablePeriods = Map<string, number>;

/**
 * The server refuses out-of-order steps with a normal result carrying an `error` field (not an MCP
 * error); it is surfaced as an error so the model corrects course.
 */
function serverError(json: unknown): string | undefined {
  if (!isObj(json)) return undefined;
  if (str(json.error)) return str(json.error);
  for (const key of ["results_by_table", "results_by_operation", "results"]) {
    for (const r of arr(json[key])) if (isObj(r) && str(r.error)) return str(r.error);
  }
  return undefined;
}

export function mapToolResult(
  tool: string,
  args: Readonly<Record<string, unknown>>,
  text: string,
  isError: boolean,
  names: TableNames = new Map(),
  periodicities: TablePeriods = new Map(),
): ToolOutcome {
  if (isError) {
    return {
      content: truncate(text),
      observations: [],
      summary: `${SERVER_ERROR} en «${tool}»`,
      isError: true,
    };
  }
  const params = paramsOf(args);
  const json = parse(text);
  const refused = serverError(json);
  if (refused !== undefined) {
    return {
      content: truncate(text),
      observations: [],
      summary: `El INE rechaza este paso de «${tool}»: ${refused.length > 90 ? `${refused.slice(0, 87)}...` : refused}`,
      isError: true,
    };
  }

  switch (tool) {
    case "ine_select_operation": {
      const q = queriesOf(arr(params.queries));
      return ok(
        text,
        q.length ? `Busco la operación estadística: ${q.join(", ")}` : "Busco la operación estadística",
        json,
      );
    }
    case "ine_select_multiple_tables": {
      const q = queriesOf(arr(params.operations));
      learnTableNames(json, names, periodicities);
      return ok(text, q.length ? `Busco tablas: ${q.join(", ")}` : "Busco tablas del INE", json);
    }
    case "ine_select_multiple_table_groups": {
      const ids = arr(params.requests).flatMap((r) => (isObj(r) ? [str(r.table_id)] : []));
      return ok(
        text,
        `Abro ${ids.length === 1 ? "la tabla" : "las tablas"} ${ids.join(", ")}${tableName(ids, names)}`,
        json,
      );
    }
    case "ine_select_multiple_values": {
      const ids = [...new Set(arr(params.requests).flatMap((r) => (isObj(r) ? [str(r.table_id)] : [])))];
      return ok(text, `Selecciono los valores de la tabla ${ids.join(", ")}`, json);
    }
    case "ine_select_multiple_table_data": {
      const data = parseTableData(json, periodicities);
      if (!data) return ok(text, "Extraigo datos de la tabla");
      const parts = data.counts.slice(0, 3).map((c) => `${c.n} ${c.n === 1 ? "dato" : "datos"} de ${c.code}`);
      const more = data.counts.length > 3 ? ` y ${data.counts.length - 3} series más` : "";
      return {
        content: truncate(data.compact),
        observations: data.observations,
        summary: parts.length ? `Extraigo ${parts.join(", ")}${more}` : "La tabla no devuelve datos",
        isError: false,
      };
    }
    default:
      return ok(text, `Consulto «${tool}»`);
  }
}

function ok(text: string, summary: string, json?: unknown): ToolOutcome {
  return {
    content: truncate(json === undefined ? text : compactJson(json, text)),
    observations: [],
    summary,
    isError: false,
  };
}

/**
 * Fields of the search steps that only cost tokens: the server's usage guide (the system prompt
 * already teaches the flow, and it repeats on every later turn), echoes of the request, matching
 * metadata and internal foreign keys. Nothing the model needs to choose a table or a value.
 */
const NOISE_KEYS = new Set([
  "usage_rules",
  "matched_terms",
  "matched_in_name",
  "matched_only_in_description",
  "filter_mode",
  "queries",
  "Cod_IOE",
  "FK_Publicacion",
  "FK_Periodo_ini",
  "response_reminder",
]);
const MAX_DESCRIPTION_CHARS = 400;

function prune(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(prune);
  if (!isObj(value)) return value;
  const out: Json = {};
  for (const [k, v] of Object.entries(value)) {
    if (NOISE_KEYS.has(k)) continue;
    // Operation descriptions run to thousands of characters; the opening says what the operation is.
    out[k] = k === "Descripcion" && typeof v === "string" ? truncate(v, MAX_DESCRIPTION_CHARS) : prune(v);
  }
  return out;
}

/** Compact JSON without the noise; falls back to the raw text when it is not JSON. */
function compactJson(json: unknown, text: string): string {
  return isObj(json) ? JSON.stringify(prune(json)) : text;
}

function learnTableNames(json: unknown, names: TableNames, periodicities: TablePeriods): void {
  if (!isObj(json)) return;
  for (const op of arr(json.results_by_operation)) {
    if (!isObj(op)) continue;
    for (const t of arr(op.tables)) {
      if (isObj(t) && str(t.Id) && str(t.Nombre)) names.set(str(t.Id), str(t.Nombre));
      if (isObj(t) && str(t.Id) && typeof t.FK_Periodicidad === "number")
        periodicities.set(str(t.Id), t.FK_Periodicidad);
    }
  }
}

/** ": Tasas de paro por…" when the table was seen in a search; empty otherwise. */
function tableName(ids: string[], names: TableNames): string {
  const name = ids.length === 1 ? names.get(ids[0] ?? "") : undefined;
  if (!name) return "";
  return `: ${name.length > 70 ? `${name.slice(0, 67)}...` : name}`;
}
