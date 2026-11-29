/** Test data derived from recorded real INE responses in test/fixtures/. */
import { readFileSync } from "node:fs";
import type { LedgerEntry } from "../../src/application/ports/index.js";
import type { Observation } from "../../src/domain/dictamen.js";

interface McpDatum {
  Fecha: string;
  Anyo: number;
  Periodo: { Nombre: string };
  Valor: number;
}

interface Step5 {
  results: {
    source: { table: { id: string } };
    results: {
      COD: string;
      Nombre: string;
      Unidad: { Nombre: string };
      Escala: { Nombre: string };
      Data: McpDatum[];
    }[];
  }[];
}

function load<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8")) as T;
}

/** The two EPA unemployment-rate observations the INE MCP returned (2026T3 and 2026T2). */
export function mcpObservations(): { t3: Observation; t2: Observation; raw: unknown } {
  const raw = load<Step5>("step5.json");
  const block = raw.results[0];
  const series = block?.results[0];
  if (!block || !series) throw new Error("step5 fixture is empty");
  const toObservation = (d: McpDatum): Observation => ({
    seriesCode: series.COD,
    seriesName: series.Nombre.trim(),
    period: `${d.Anyo}${d.Periodo.Nombre}`,
    date: d.Fecha.slice(0, 10),
    value: d.Valor,
    unit: series.Unidad.Nombre,
    scale: series.Escala.Nombre.trim(),
    tableId: block.source.table.id,
  });
  const [t3, t2] = series.Data.map(toObservation);
  if (!t3 || !t2) throw new Error("step5 fixture needs two observations");
  return { t3, t2, raw };
}

/** What the raw API returns for EPA452434 at 2026T3, as a ledger entry. */
export function ledgerEntry(observation: Observation, overrides: Partial<Observation> = {}): LedgerEntry {
  const meta = load<{ Id: number }>("serie_EPA452434.json");
  return {
    observation: { ...observation, ...overrides },
    apiUrl: `https://servicios.ine.es/wstempus/js/ES/DATOS_SERIE/${observation.seriesCode}?date=${observation.date.replaceAll("-", "")}`,
    ineUrl: `https://www.ine.es/jaxiT3/Tabla.htm?t=${observation.tableId ?? meta.Id}`,
  };
}

/** Value the raw API fixture holds for the 2026-07-01 observation. */
export function rawApiValue(): number {
  const raw = load<{ Data: { Valor: number }[] }>("datos_serie_EPA452434.json");
  return raw.Data[0]?.Valor ?? Number.NaN;
}
