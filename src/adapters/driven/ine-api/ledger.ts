/**
 * StatisticsLedger over the raw INE JSON API (wstempus). This is the verification path: it is
 * deliberately independent from the INE MCP server the agent explores with.
 *
 * `DATOS_SERIE/{COD}?det=2` answers with the series name, unit and scale and, per observation,
 * the period label INE itself uses ("2026T3"), so a single request gives both the value and its
 * canonical metadata (no separate SERIE call is needed).
 */

import type { LedgerEntry, LedgerQuery, StatisticsLedger } from "../../../application/ports/index.js";
import type { Observation, SeriesPoint } from "../../../domain/dictamen.js";

export interface IneApiOptions {
  /** e.g. https://servicios.ine.es/wstempus/js/ES */
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
  /** Per request, ms. Default 10 s. */
  readonly timeoutMs?: number;
  /** Pause before the single retry, ms. Default 300. */
  readonly retryDelayMs?: number;
}

/** Observations scanned to find a period whose date cannot be derived from its label. */
const LOOKUP_WINDOW = 100;
const SERIES_CODE = /^[A-Za-z0-9_]{1,40}$/;

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

interface RawPoint {
  readonly period: string;
  readonly date: string;
  readonly value: number;
}

const madridDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid" });

/**
 * First day of the period an INE label names: "2026" -> 2026-01-01, "2026T3" -> 2026-07-01,
 * "2026M10" -> 2026-10-01, "2026S2" -> 2026-07-01. Other labels (weekly, daily, ...) give undefined.
 */
export function dateFromPeriod(period: string): string | undefined {
  const p = period.replace(/\s+/g, "").toUpperCase();
  const m = /^(\d{4})(?:(T)([1-4])|(M)(\d{1,2})|(S)([12]))?$/.exec(p);
  if (!m) return undefined;
  const year = m[1];
  let month: number;
  if (m[2]) month = (Number(m[3]) - 1) * 3 + 1;
  else if (m[4]) month = Number(m[5]);
  else if (m[6]) month = (Number(m[7]) - 1) * 6 + 1;
  else month = 1;
  if (month < 1 || month > 12) return undefined;
  return `${year}-${String(month).padStart(2, "0")}-01`;
}

export const normalisePeriod = (p: string): string => p.replace(/\s+/g, "").toUpperCase();

export class IneApiLedger implements StatisticsLedger {
  private readonly doFetch: typeof fetch;
  private readonly timeoutMs: number;
  private readonly retryDelayMs: number;

  constructor(private readonly options: IneApiOptions) {
    this.doFetch = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.retryDelayMs = options.retryDelayMs ?? 300;
  }

  async lookup(query: LedgerQuery, signal?: AbortSignal): Promise<LedgerEntry | null> {
    if (!SERIES_CODE.test(query.seriesCode)) return null;
    // The API is queried by date: the citation's, else the start of the period its label names.
    const isoDate = /^\d{4}-\d{2}-\d{2}$/.test(query.date ?? "") ? query.date : dateFromPeriod(query.period);
    const date = isoDate?.replaceAll("-", "");
    const apiUrl = this.seriesUrl(query.seriesCode, date ? `date=${date}` : `nult=${LOOKUP_WINDOW}`);
    const json = await this.getJson(apiUrl, signal);
    if (!isObj(json)) return null;

    const points = pointsOf(json);
    // With a date the API returns that one observation, whatever its period: the notary compares it
    // with the citation. Labels whose date cannot be derived are searched in a window by period.
    const point = date
      ? points[0]
      : points.find((p) => normalisePeriod(p.period) === normalisePeriod(query.period));
    if (!point) return null;

    const observation: Observation = {
      seriesCode: str(json.COD) || query.seriesCode,
      seriesName: str(json.Nombre).trim(),
      period: point.period,
      date: point.date,
      value: point.value,
      unit: isObj(json.Unidad) ? str(json.Unidad.Nombre).trim() : "",
      scale: isObj(json.Escala) ? str(json.Escala.Nombre).trim() : "",
      ...(query.tableId ? { tableId: query.tableId } : {}),
    };
    return { observation, apiUrl, ineUrl: this.ineUrl(observation.seriesCode, query.tableId) };
  }

  async history(seriesCode: string, n: number, signal?: AbortSignal): Promise<readonly SeriesPoint[]> {
    if (!SERIES_CODE.test(seriesCode)) return [];
    const count = Number.isFinite(n) ? Math.max(1, Math.min(100, Math.floor(n))) : 16;
    const json = await this.getJson(this.seriesUrl(seriesCode, `nult=${count}`), signal);
    if (!isObj(json)) return [];
    return pointsOf(json).sort((a, b) => a.date.localeCompare(b.date));
  }

  private seriesUrl(code: string, selector: string): string {
    return `${this.options.baseUrl}/DATOS_SERIE/${encodeURIComponent(code)}?${selector}&det=2`;
  }

  /** The table page when known, otherwise INE's own series page (both verified to resolve). */
  private ineUrl(code: string, tableId?: string): string {
    return tableId
      ? `https://www.ine.es/jaxiT3/Tabla.htm?t=${encodeURIComponent(tableId)}`
      : `https://www.ine.es/consul/serie.do?s=${encodeURIComponent(code)}&nult=${LOOKUP_WINDOW}`;
  }

  /**
   * GET and parse JSON. 404, an unparseable body, or a persistent 5xx (INE answers an unknown series
   * code with an HTML 500) mean "no such data" (undefined): the notary then objects, which is the safe
   * outcome. A network failure or timeout throws, so the run fails visibly. One retry on 5xx or
   * network errors.
   */
  private async getJson(url: string, signal?: AbortSignal): Promise<unknown> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, this.retryDelayMs));
      signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(this.timeoutMs);
      try {
        const res = await this.doFetch(url, {
          headers: { accept: "application/json" },
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        if (res.status === 404) return undefined;
        if (res.status >= 500) {
          lastError = undefined;
          continue;
        }
        if (!res.ok) return undefined;
        try {
          return JSON.parse(await res.text());
        } catch {
          return undefined;
        }
      } catch (e) {
        signal?.throwIfAborted();
        lastError = e;
      }
    }
    if (lastError !== undefined) {
      throw new Error(
        `INE API unreachable: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
      );
    }
    return undefined;
  }
}

function pointsOf(json: Json): RawPoint[] {
  const out: RawPoint[] = [];
  const data = Array.isArray(json.Data) ? json.Data : [];
  for (const d of data) {
    if (!isObj(d) || typeof d.Valor !== "number" || !Number.isFinite(d.Valor) || d.Secreto === true) continue;
    if (typeof d.Fecha !== "number") continue;
    const period = str(d.NombrePeriodo) || (typeof d.Anyo === "number" ? String(d.Anyo) : "");
    if (period === "") continue;
    out.push({ period, date: madridDate.format(new Date(d.Fecha)), value: d.Valor });
  }
  return out;
}
