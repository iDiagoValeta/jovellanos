/**
 * Behaviour every StatisticsLedger must have, over one shared dataset: the last 16 quarters of
 * EPA452434 as INE published them (test/fixtures/ledger_EPA452434_nult16.json).
 */
import { describe, expect, it } from "vitest";
import type { StatisticsLedger } from "../../src/application/ports/index.js";
import type { SeriesPoint } from "../../src/domain/dictamen.js";

export const SERIES = "EPA452434";
export const NAME = "Tasa de paro de la población. Ambos sexos. Total Nacional. Total.";
export const TABLE = "65334";

export function describeStatisticsLedger(
  name: string,
  make: (dataset: readonly SeriesPoint[]) => StatisticsLedger,
  /** The 16 quarters, oldest first. */
  dataset: readonly SeriesPoint[],
): void {
  const last = dataset.at(-1);
  const previous = dataset.at(-2);
  if (!last || !previous) throw new Error("the contract needs at least two points");

  describe(`StatisticsLedger contract: ${name}`, () => {
    it("looks up one observation by period and date", async () => {
      const entry = await make(dataset).lookup({
        seriesCode: SERIES,
        period: previous.period,
        date: previous.date,
        tableId: TABLE,
      });
      expect(entry?.observation).toMatchObject({
        seriesCode: SERIES,
        seriesName: NAME,
        period: previous.period,
        date: previous.date,
        value: previous.value,
        unit: "Tasas",
        scale: "",
        tableId: TABLE,
      });
    });

    it("finds an observation from the period label alone", async () => {
      const entry = await make(dataset).lookup({ seriesCode: SERIES, period: last.period });
      expect(entry?.observation).toMatchObject({ period: last.period, value: last.value });
    });

    it("links to the raw API and to INE", async () => {
      const entry = await make(dataset).lookup({
        seriesCode: SERIES,
        period: last.period,
        date: last.date,
        tableId: TABLE,
      });
      expect(entry?.apiUrl).toMatch(/^https:\/\/.+\/DATOS_SERIE\/EPA452434\?/);
      expect(entry?.ineUrl).toMatch(/^https:\/\/www\.ine\.es\//);
    });

    it("has no observation for a period INE does not publish", async () => {
      expect(
        await make(dataset).lookup({ seriesCode: SERIES, period: "1999T1", date: "1999-01-01" }),
      ).toBeNull();
    });

    it("has no observation for an unknown series", async () => {
      expect(
        await make(dataset).lookup({ seriesCode: "NOPE999", period: last.period, date: last.date }),
      ).toBeNull();
    });

    it("returns the history oldest first, ending at the latest observation", async () => {
      const points = await make(dataset).history(SERIES, 16);
      expect(points).toEqual(dataset);
      const dates = points.map((p) => p.date);
      expect([...dates].sort()).toEqual(dates);
    });

    it("returns only the last n points when asked for fewer", async () => {
      const points = await make(dataset).history(SERIES, 4);
      expect(points).toEqual(dataset.slice(-4));
    });

    it("returns what exists when asked for more than exists", async () => {
      expect(await make(dataset).history(SERIES, 50)).toEqual(dataset);
    });

    it("has an empty history for an unknown series", async () => {
      expect(await make(dataset).history("NOPE999", 16)).toEqual([]);
    });
  });
}
