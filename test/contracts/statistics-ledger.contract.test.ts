import { readFileSync } from "node:fs";
import { IneApiLedger } from "../../src/adapters/driven/ine-api/index.js";
import { FixtureStatisticsLedger } from "../../src/adapters/driven/memory/index.js";
import type { LedgerEntry } from "../../src/application/ports/index.js";
import type { SeriesPoint } from "../../src/domain/dictamen.js";
import { describeStatisticsLedger, NAME, SERIES, TABLE } from "./statistics-ledger.contract.js";

const BASE = "https://servicios.ine.es/wstempus/js/ES";
const raw = JSON.parse(
  readFileSync(new URL("../fixtures/ledger_EPA452434_nult16.json", import.meta.url), "utf8"),
) as {
  Data: { Fecha: number; Valor: number; NombrePeriodo: string }[];
};

/** The 16 quarters the recorded API response holds, oldest first (dates as Madrid calendar days). */
const madrid = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid" });
const dataset: readonly SeriesPoint[] = raw.Data.map((d) => ({
  period: d.NombrePeriodo,
  date: madrid.format(new Date(d.Fecha)),
  value: d.Valor,
})).sort((a, b) => a.date.localeCompare(b.date));

describeStatisticsLedger(
  "memory double",
  (points) => {
    const entries: LedgerEntry[] = points.map((p) => ({
      observation: {
        seriesCode: SERIES,
        seriesName: NAME,
        period: p.period,
        date: p.date,
        value: p.value,
        unit: "Tasas",
        scale: "",
        tableId: TABLE,
      },
      apiUrl: `${BASE}/DATOS_SERIE/${SERIES}?date=${p.date.replaceAll("-", "")}&det=2`,
      ineUrl: `https://www.ine.es/jaxiT3/Tabla.htm?t=${TABLE}`,
    }));
    return new FixtureStatisticsLedger(entries, { [SERIES]: points });
  },
  dataset,
);

/** A stand-in for servicios.ine.es that answers from the recorded response, like the real API. */
const recordedApi = (async (input: string | URL | Request) => {
  const url = new URL(String(input));
  const code = url.pathname.split("/").at(-1);
  if (code !== SERIES) return new Response("<html>500</html>", { status: 500 });
  const date = url.searchParams.get("date");
  const nult = url.searchParams.get("nult");
  const byDate = [...raw.Data].sort((a, b) => a.Fecha - b.Fecha);
  let data = byDate;
  if (date) data = byDate.filter((d) => madrid.format(new Date(d.Fecha)).replaceAll("-", "") === date);
  else if (nult) data = byDate.slice(-Number(nult));
  // Reversed on purpose: the adapter, not the API, must put the history oldest first.
  return new Response(JSON.stringify({ ...raw, Data: [...data].reverse() }), { status: 200 });
}) as typeof fetch;

describeStatisticsLedger(
  "ine-api adapter (recorded responses through an injected fetch)",
  () => new IneApiLedger({ baseUrl: BASE, fetch: recordedApi, retryDelayMs: 1 }),
  dataset,
);
