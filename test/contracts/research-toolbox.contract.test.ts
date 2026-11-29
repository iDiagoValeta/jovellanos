import { readFileSync } from "node:fs";
import { IneMcpToolbox, mapToolResult } from "../../src/adapters/driven/ine-mcp/index.js";
import { FixtureResearchToolbox } from "../../src/adapters/driven/memory/index.js";
import { DATA_TOOL, describeResearchToolbox, FAILING_TOOL } from "./research-toolbox.contract.js";

// The recorded answers of the real INE MCP server for the operation, tables and table-data steps.
const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8");
const recorded = fixture("step5.json");
const operations = fixture("ine_step1_real.json");
const tables = fixture("ine_step2_real.json");
const TABLES_TOOL = "ine_select_multiple_tables";
const EPA = {
  id: "op:EPA",
  kind: "operation" as const,
  label: "Encuesta de Población Activa (EPA)",
  code: "EPA",
  parents: [],
};
// Step 1 returned EPA; listing its tables is the call that announces it.
const announceCase = {
  before: [[FAILING_TOOL, { params: { queries: ["EPA"] } }]] as const,
  call: [TABLES_TOOL, { params: { operations: [{ operation_id: "293", queries: ["paro"] }] } }] as const,
};
const specs = [DATA_TOOL, FAILING_TOOL].map((name) => ({
  name,
  description: `Tool ${name}`,
  parameters: { type: "object" },
}));

describeResearchToolbox(
  "memory double",
  () => {
    const dataOutcome = mapToolResult(DATA_TOOL, {}, recorded, false);
    return new FixtureResearchToolbox(
      specs,
      {
        [DATA_TOOL]: dataOutcome,
        [FAILING_TOOL]: {
          content: "boom",
          observations: [],
          summary: "La consulta ha fallado",
          isError: true,
        },
        [TABLES_TOOL]: {
          content: "tablas",
          observations: [],
          summary: "Busco tablas",
          isError: false,
          nodes: [EPA],
        },
      },
      { [TABLES_TOOL]: [EPA] },
    );
  },
  announceCase,
);

describeResearchToolbox(
  "ine-mcp adapter (scripted MCP session)",
  () =>
    new IneMcpToolbox({
      listTools: async () => specs,
      // The operation step fails without queries (the failing-tool case) and answers with them.
      callTool: async (name, args) =>
        name === DATA_TOOL
          ? { text: recorded, isError: false }
          : name === TABLES_TOOL
            ? { text: tables, isError: false }
            : name === FAILING_TOOL && args.params
              ? { text: operations, isError: false }
              : { text: "refused", isError: true },
      close: async () => {},
    }),
  announceCase,
);
