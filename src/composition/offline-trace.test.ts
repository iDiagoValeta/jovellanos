import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { IneMcpToolbox } from "../adapters/driven/ine-mcp/index.js";
import { OfflineDemoToolboxFactory } from "../adapters/driven/memory/index.js";

const fixture = (name: string) =>
  readFileSync(new URL(`../../test/fixtures/${name}`, import.meta.url), "utf8");

const TOOLS = [
  "ine_select_operation",
  "ine_select_multiple_tables",
  "ine_select_multiple_table_groups",
  "ine_select_multiple_values",
  "ine_select_multiple_table_data",
] as const;

/** The recorded EPA 65334 flow, with the variable names the demo script labels. */
const answers: Record<string, string> = {
  ine_select_operation: fixture("ine_step1_real.json"),
  ine_select_multiple_tables: fixture("ine_step2_real.json").replaceAll("14506", "65334"),
  ine_select_multiple_table_groups: JSON.stringify({
    results_by_table: [
      {
        table_id: "65334",
        selected_variables: [
          { Id: 133219, Nombre: "Sexo" },
          { Id: 133220, Nombre: "Comunidad autónoma" },
          { Id: 133221, Nombre: "Edad" },
        ],
      },
    ],
  }),
  ine_select_multiple_values: fixture("step4.json"),
  ine_select_multiple_table_data: fixture("step5.json"),
};

const args: Record<string, Record<string, unknown>> = {
  ine_select_multiple_tables: { params: { operations: [{ operation_id: "293" }] } },
  ine_select_multiple_table_groups: { params: { requests: [{ table_id: "65334" }] } },
  ine_select_multiple_table_data: {
    params: { requests: [{ table_id: "65334", tv: ["18:454", "349:16473", "356:15668"] }] },
  },
};

describe("offline demo nodes", () => {
  it("are what the real INE MCP adapter reports for the recorded flow", async () => {
    const real = new IneMcpToolbox({
      listTools: async () => [],
      callTool: async (name) => ({ text: answers[name] ?? "{}", isError: false }),
      close: async () => {},
    });
    const demo = await new OfflineDemoToolboxFactory().open();
    for (const tool of TOOLS) {
      const fromDemo = (await demo.call(tool, {})).nodes;
      const fromAdapter = (await real.call(tool, args[tool] ?? {})).nodes;
      expect(fromDemo, tool).toEqual(fromAdapter);
    }
  });
});
