import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ToolOutcome } from "../../../application/ports/index.js";
import { IneMcpToolbox, type McpSession } from "./toolbox.js";
import { MAX_OBSERVATIONS_PER_SERIES, MAX_SERIES_PER_STEP } from "./trace.js";

const fixture = (name: string) =>
  readFileSync(new URL(`../../../../test/fixtures/${name}`, import.meta.url), "utf8");

/**
 * The EPA flow with the recorded real answers. The recorded search and groups answers were taken
 * for other tables of the same operation, so they are re-keyed to table 65334 (the one of the
 * recorded values and data); names and shapes are INE's.
 */
const EPA_TABLE = "Tasas de paro por distintos grupos de edad, sexo y comunidad autónoma";
const step3 = JSON.stringify({
  ...JSON.parse(fixture("ine_step3_real.json")),
  results_by_table: [
    {
      table_id: "65334",
      selected_variables: [
        { Id: 133219, Nombre: "Sexo" },
        { Id: 133220, Nombre: "Comunidades y Ciudades Autónomas" },
        { Id: 133221, Nombre: "Edad" },
      ],
    },
  ],
});
const answers: Record<string, string> = {
  ine_select_operation: fixture("ine_step1_real.json"),
  ine_select_multiple_tables: fixture("ine_step2_real.json").replaceAll("14506", "65334"),
  ine_select_multiple_table_groups: step3,
  ine_select_multiple_values: fixture("step4.json"),
  ine_select_multiple_table_data: fixture("step5.json"),
};

/** The recorded flow; `data` replaces the answer of the data step. */
const toolbox = (data?: string) =>
  new IneMcpToolbox({
    listTools: async () => [],
    callTool: async (name) => ({
      text: (name === "ine_select_multiple_table_data" ? data : undefined) ?? answers[name] ?? "{}",
      isError: false,
    }),
    close: async () => {},
  } satisfies McpSession);

const OP = { params: { operations: [{ operation_id: "293", queries: ["tasas de paro"] }] } };
const GROUPS = { params: { requests: [{ table_id: "65334" }] } };
const VALUES = {
  params: {
    requests: [
      { table_id: "65334", group_id: "133219" },
      { table_id: "65334", group_id: "133220", queries: ["total nacional"] },
      { table_id: "65334", group_id: "133221", queries: ["total"] },
    ],
  },
};
const DATA = (tv: string[]) => ({ params: { requests: [{ table_id: "65334", tv, nult: 2 }] } });
const TV = ["18:454", "349:16473", "356:15668"];

async function epaFlow(tb = toolbox()): Promise<Record<string, ToolOutcome>> {
  const out: Record<string, ToolOutcome> = {};
  out.op = await tb.call("ine_select_operation", { params: { queries: ["tasa de paro", "EPA"] } });
  out.tables = await tb.call("ine_select_multiple_tables", OP);
  out.groups = await tb.call("ine_select_multiple_table_groups", GROUPS);
  out.values = await tb.call("ine_select_multiple_values", VALUES);
  out.data = await tb.call("ine_select_multiple_table_data", DATA(TV));
  return out;
}

describe("INE MCP trace nodes (recorded EPA 65334 flow)", () => {
  it("draws nothing when the operations are only searched", async () => {
    expect((await epaFlow()).op?.nodes).toBeUndefined();
  });

  it("opens the operation when its tables are listed, labelled as step 1 named it", async () => {
    expect((await epaFlow()).tables?.nodes).toEqual([
      {
        id: "op:EPA",
        kind: "operation",
        label: "Encuesta de Población Activa (EPA)",
        code: "EPA",
        parents: [],
      },
    ]);
  });

  it("opens the table when its groups are requested, labelled as step 2 listed it", async () => {
    expect((await epaFlow()).groups?.nodes).toEqual([
      { id: "table:65334", kind: "table", label: EPA_TABLE, code: "65334", parents: ["op:EPA"] },
    ]);
  });

  it("waits for step 5 to draw the values the agent used", async () => {
    expect((await epaFlow()).values?.nodes).toBeUndefined();
    const nodes = (await epaFlow()).data?.nodes ?? [];
    expect(nodes.filter((n) => n.kind === "variable")).toEqual([
      { id: "var:65334:454", kind: "variable", label: "Sexo: Ambos sexos", parents: ["table:65334"] },
      {
        id: "var:65334:16473",
        kind: "variable",
        label: "Comunidades y Ciudades Autónomas: Total Nacional",
        parents: ["table:65334"],
      },
      { id: "var:65334:15668", kind: "variable", label: "Edad: Total", parents: ["table:65334"] },
    ]);
  });

  it("draws the series under the table and the chosen values found in its name, then its observations", async () => {
    const nodes = (await epaFlow()).data?.nodes ?? [];
    expect(nodes.find((n) => n.kind === "series")).toEqual({
      id: "series:EPA452434",
      kind: "series",
      label: "Tasa de paro de la población. Ambos sexos. Total Nacional. Total.",
      code: "EPA452434",
      parents: ["table:65334", "var:65334:454", "var:65334:16473", "var:65334:15668"],
    });
    expect(nodes.filter((n) => n.kind === "observation")).toEqual([
      {
        id: "obs:EPA452434@2026T3",
        kind: "observation",
        label: "2026T3",
        code: "2026T3",
        parents: ["series:EPA452434"],
        value: 10.18,
        unit: "Tasas",
        scale: "",
        period: "2026T3",
      },
      expect.objectContaining({ id: "obs:EPA452434@2026T2", value: 9.87, parents: ["series:EPA452434"] }),
    ]);
  });

  it("emits every node once per session", async () => {
    const tb = toolbox();
    const first = await epaFlow(tb);
    const again = await tb.call("ine_select_multiple_table_data", DATA(TV));
    expect(first.data?.nodes?.length).toBe(6);
    expect(again.nodes).toBeUndefined();
    expect((await tb.call("ine_select_multiple_table_groups", GROUPS)).nodes).toBeUndefined();
  });

  it("never turns a value INE did not return into a node", async () => {
    const tb = toolbox();
    await epaFlow(tb);
    const fresh = toolbox();
    for (const [name, args] of [
      ["ine_select_operation", {}],
      ["ine_select_multiple_tables", OP],
      ["ine_select_multiple_table_groups", GROUPS],
      ["ine_select_multiple_values", VALUES],
    ] as const)
      await fresh.call(name, args);
    // 999:1 was never listed in step 4: the model invented it.
    const out = await fresh.call("ine_select_multiple_table_data", DATA(["18:454", "999:1"]));
    const ids = (out.nodes ?? []).map((n) => n.id);
    expect(ids).toContain("var:65334:454");
    expect(ids.some((id) => id.includes("999"))).toBe(false);
  });

  it("hangs a table INE never listed from the operation its data names, never from nothing", async () => {
    const tb = toolbox();
    const groups = await tb.call("ine_select_multiple_table_groups", GROUPS);
    expect(groups.nodes).toBeUndefined();
    // Step 5 names its table and its operation (by INE id: step 1 never ran, so its code is unknown).
    const data = await tb.call("ine_select_multiple_table_data", DATA(TV));
    expect(data.nodes?.slice(0, 2)).toEqual([
      {
        id: "op:293",
        kind: "operation",
        label: "Encuesta de Población Activa (EPA)",
        code: "293",
        parents: [],
      },
      { id: "table:65334", kind: "table", label: EPA_TABLE, code: "65334", parents: ["op:293"] },
    ]);
  });

  it("roots the tables of a refused tables step at the operation step 1 named", async () => {
    // Births in the bench: "No tables found for operation 31", then the agent opens a table it knows.
    const refused = JSON.stringify({ error: "No tables found for operation 31" });
    const tb = new IneMcpToolbox({
      listTools: async () => [],
      callTool: async (name) => ({
        text: name === "ine_select_multiple_tables" ? refused : (answers[name] ?? "{}"),
        isError: false,
      }),
      close: async () => {},
    });
    await tb.call("ine_select_operation", {});
    expect((await tb.call("ine_select_multiple_tables", OP)).isError).toBe(true);
    expect((await tb.call("ine_select_multiple_table_groups", GROUPS)).nodes).toBeUndefined();
    await tb.call("ine_select_multiple_values", VALUES);
    const nodes = (await tb.call("ine_select_multiple_table_data", DATA(TV))).nodes ?? [];
    expect(nodes.slice(0, 2)).toEqual([
      {
        id: "op:EPA",
        kind: "operation",
        label: "Encuesta de Población Activa (EPA)",
        code: "EPA",
        parents: [],
      },
      { id: "table:65334", kind: "table", label: EPA_TABLE, code: "65334", parents: ["op:EPA"] },
    ]);
    // Everything climbs to the operation.
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const rooted = (id: string): boolean => {
      const n = byId.get(id);
      return n?.kind === "operation" || (n?.parents.some(rooted) ?? false);
    };
    expect(nodes.every((n) => rooted(n.id))).toBe(true);
  });

  it("announces the chosen operation when its tables are requested, before the slow result", async () => {
    const tb = toolbox();
    await tb.call("ine_select_operation", {});
    expect(tb.announce("ine_select_multiple_tables", OP)).toEqual([
      {
        id: "op:EPA",
        kind: "operation",
        label: "Encuesta de Población Activa (EPA)",
        code: "EPA",
        parents: [],
      },
    ]);
    // Not again in the result, nor for an operation step 1 never returned.
    expect((await tb.call("ine_select_multiple_tables", OP)).nodes).toBeUndefined();
    expect(
      tb.announce("ine_select_multiple_tables", { params: { operations: [{ operation_id: "31" }] } }),
    ).toEqual([]);
    expect(tb.announce("ine_select_multiple_table_groups", GROUPS)).toEqual([]);
  });

  it("draws nothing for a refused step", async () => {
    const tb = new IneMcpToolbox({
      listTools: async () => [],
      callTool: async () => ({
        text: JSON.stringify({
          results_by_table: [{ table_id: "65334", error: "BLOCKED: Cannot execute step 3" }],
        }),
        isError: false,
      }),
      close: async () => {},
    });
    const out = await tb.call("ine_select_multiple_table_groups", GROUPS);
    expect(out.isError).toBe(true);
    expect(out.nodes).toBeUndefined();
  });

  it("links a variable to a series only on an exact segment of its name", async () => {
    // Same data, but the series is for men in a region: "Total Nacional" and "Total" are not in its name.
    const other = JSON.parse(answers.ine_select_multiple_table_data ?? "{}");
    other.results[0].results[0].Nombre =
      "Tasa de paro de la población. Hombres. Total Nacional. 16 a 24 años.";
    const tb = toolbox(JSON.stringify(other));
    for (const [name, args] of [
      ["ine_select_operation", {}],
      ["ine_select_multiple_tables", OP],
      ["ine_select_multiple_table_groups", GROUPS],
      ["ine_select_multiple_values", VALUES],
    ] as const)
      await tb.call(name, args);
    const out = await tb.call("ine_select_multiple_table_data", DATA(TV));
    const series = out.nodes?.find((n) => n.kind === "series");
    expect(series?.parents).toEqual(["table:65334", "var:65334:16473"]);
  });

  it("caps series per data step and observations per series, but keeps every observation in the case file", async () => {
    const big = JSON.parse(answers.ine_select_multiple_table_data ?? "{}");
    const one = big.results[0].results[0];
    const point = (i: number) => ({
      Fecha: "2020-01-01T00:00:00.000+01:00",
      Periodo: { Nombre: "M1" },
      Anyo: 1900 + i,
      Valor: i,
    });
    big.results[0].results = Array.from({ length: 20 }, (_, i) => ({
      ...one,
      COD: `S${i}`,
      Nombre: `Serie ${i}`,
      Data: Array.from({ length: 30 }, (_, j) => point(j)),
    }));
    const out = await toolbox(JSON.stringify(big)).call("ine_select_multiple_table_data", DATA(TV));
    expect(out.observations).toHaveLength(20 * 30);
    const nodes = out.nodes ?? [];
    expect(nodes.filter((n) => n.kind === "series")).toHaveLength(MAX_SERIES_PER_STEP);
    expect(nodes.filter((n) => n.kind === "observation")).toHaveLength(
      MAX_SERIES_PER_STEP * MAX_OBSERVATIONS_PER_SERIES,
    );
    expect(nodes.some((n) => n.id.startsWith("obs:S12@") || n.id.startsWith("series:S12"))).toBe(false);
  });
});
