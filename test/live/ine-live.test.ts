/**
 * Smoke test against the live INE services (MCP server over uvx + raw API). Skipped unless
 * LIVE=1: it needs network and uv, and takes a minute the first time (uvx builds the server).
 *   LIVE=1 pnpm exec vitest run test/live
 */
import { describe, expect, it } from "vitest";
import { IneApiLedger } from "../../src/adapters/driven/ine-api/index.js";
import {
  connectIneMcp,
  IneMcpToolboxFactory,
  mapToolResult,
} from "../../src/adapters/driven/ine-mcp/index.js";

const COMMAND =
  "uvx --from git+https://github.com/es-ine/mcp@814f02bc307bb71631ceb96404156ddbdcb76e4e ine-mcp";

describe.skipIf(!process.env.LIVE)("live INE", () => {
  it("explores with the MCP toolbox and the ledger confirms the same observation", async () => {
    const toolbox = await new IneMcpToolboxFactory({ command: COMMAND, callTimeoutMs: 120_000 }).open();
    try {
      const tools = await toolbox.listTools();
      console.log("tools:", tools.map((t) => t.name).join(", "));

      const steps: [string, Record<string, unknown>][] = [
        ["ine_select_operation", { params: { queries: ["EPA"] } }],
        [
          "ine_select_multiple_tables",
          {
            params: { operations: [{ operation_id: "EPA", queries: ["tasas de paro comunidad"] }], top_n: 3 },
          },
        ],
        ["ine_select_multiple_table_groups", { params: { requests: [{ table_id: "65334" }] } }],
        [
          "ine_select_multiple_values",
          {
            params: {
              requests: [
                { table_id: "65334", group_id: "133219" },
                { table_id: "65334", group_id: "133220", queries: ["total nacional"] },
                { table_id: "65334", group_id: "133221", queries: ["total"] },
              ],
            },
          },
        ],
        [
          "ine_select_multiple_table_data",
          {
            params: { requests: [{ table_id: "65334", tv: ["18:454", "349:16473", "356:15668"], nult: 2 }] },
          },
        ],
      ];
      let last = await toolbox.call(steps[0]?.[0] ?? "", steps[0]?.[1] ?? {});
      console.log("1.", last.summary, last.isError, last.content.length);
      for (const [name, args] of steps.slice(1)) {
        last = await toolbox.call(name, args);
        console.log(
          `${name}:`,
          last.summary,
          "| isError:",
          last.isError,
          "| chars:",
          last.content.length,
          "| obs:",
          last.observations.length,
        );
        expect(last.isError).toBe(false);
      }
      const obs = last.observations[0];
      expect(obs?.seriesCode).toBe("EPA452434");
      console.log("first observation:", JSON.stringify(obs));

      const ledger = new IneApiLedger({ baseUrl: "https://servicios.ine.es/wstempus/js/ES" });
      const entry = await ledger.lookup({
        seriesCode: obs?.seriesCode ?? "",
        period: obs?.period ?? "",
        date: obs?.date ?? "",
        tableId: obs?.tableId ?? "",
      });
      console.log("ledger entry:", JSON.stringify(entry));
      expect(entry?.observation.value).toBe(obs?.value);
      expect(entry?.observation.period).toBe(obs?.period);
      const history = await ledger.history("EPA452434", 16);
      console.log("history:", history.length, "points,", history[0]?.period, "->", history.at(-1)?.period);
      expect(history).toHaveLength(16);
    } finally {
      await toolbox.close();
    }
  }, 300_000);

  it("an annual series gets the same period label from the MCP server and the raw API", async () => {
    const session = await connectIneMcp(COMMAND);
    try {
      const call = async (name: string, args: Record<string, unknown>) =>
        JSON.parse((await session.callTool(name, args)).text);
      await call("ine_select_operation", { params: { queries: ["divorcios"] } });
      await call("ine_select_multiple_tables", {
        params: { operations: [{ operation_id: "66", queries: ["total nacional"] }], top_n: 5 },
      });
      await call("ine_select_multiple_table_groups", { params: { requests: [{ table_id: "20273" }] } });
      await call("ine_select_multiple_values", {
        params: {
          requests: [
            { table_id: "20273", group_id: "81066", queries: ["total"] },
            { table_id: "20273", group_id: "81068", queries: ["total"] },
          ],
        },
      });
      const data = await session.callTool("ine_select_multiple_table_data", {
        params: { requests: [{ table_id: "20273", tv: ["754:15668", "756:16420"], nult: 2 }] },
      });
      const obs = mapToolResult("ine_select_multiple_table_data", {}, data.text, false).observations[0];
      console.log("annual MCP observation:", JSON.stringify(obs));
      expect(obs?.period).toMatch(/^\d{4}$/);
      const ledger = new IneApiLedger({ baseUrl: "https://servicios.ine.es/wstempus/js/ES" });
      const entry = await ledger.lookup({ seriesCode: obs?.seriesCode ?? "", period: obs?.period ?? "" });
      console.log("annual ledger entry:", JSON.stringify(entry?.observation));
      expect(entry?.observation).toMatchObject({ period: obs?.period, value: obs?.value, date: obs?.date });
    } finally {
      await session.close();
    }
  }, 300_000);
});
