/**
 * The agent explores through the INE MCP server and the notary verifies through the raw INE API.
 * A citation is only valid when both name the same period, so the labels they build must be equal.
 * Fixtures are recorded responses of both paths for the same observations.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { IneApiLedger } from "../src/adapters/driven/ine-api/index.js";
import { mapToolResult } from "../src/adapters/driven/ine-mcp/index.js";

const read = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf8");
const BASE = "https://servicios.ine.es/wstempus/js/ES";

const ledgerFor = (body: string) =>
  new IneApiLedger({
    baseUrl: BASE,
    fetch: (async () => new Response(body, { status: 200 })) as typeof fetch,
  });

describe.each([
  {
    name: "quarterly (EPA452434)",
    mcp: "step5.json",
    api: "ledger_EPA452434_date.json",
    code: "EPA452434",
    period: "2026T3",
  },
  {
    name: "annual (ENSD413)",
    mcp: "mcp_table_data_annual_ENSD413.json",
    api: "ledger_ENSD413_date.json",
    code: "ENSD413",
    period: "2025",
  },
])("MCP and raw API agree: $name", ({ mcp, api, code, period }) => {
  it("build the same period label, date, value, unit and scale", async () => {
    const fromMcp = mapToolResult("ine_select_multiple_table_data", {}, read(mcp), false).observations.find(
      (o) => o.period === period,
    );
    expect(fromMcp).toBeDefined();
    const entry = await ledgerFor(read(api)).lookup({ seriesCode: code, period, date: fromMcp?.date ?? "" });
    expect(entry?.observation).toMatchObject({
      seriesCode: fromMcp?.seriesCode,
      period: fromMcp?.period,
      date: fromMcp?.date,
      value: fromMcp?.value,
      unit: fromMcp?.unit,
      scale: fromMcp?.scale,
    });
  });

  it("and the ledger finds the observation from the period label alone", async () => {
    const entry = await ledgerFor(read(api)).lookup({ seriesCode: code, period });
    expect(entry?.observation.period).toBe(period);
  });
});

describe("MCP annual data", () => {
  it("skips the observation INE has no value for", () => {
    const o = mapToolResult(
      "ine_select_multiple_table_data",
      {},
      read("mcp_table_data_annual_ENSD413.json"),
      false,
    );
    expect(o.observations.map((x) => [x.period, x.value])).toEqual([["2025", 27]]);
  });
});
