import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MAX_CONTENT_CHARS, mapToolResult, periodLabel } from "./outcome.js";
import { IneMcpToolbox, IneMcpToolboxFactory, type McpSession, splitCommand } from "./toolbox.js";

const fixture = (name: string) =>
  readFileSync(new URL(`../../../../test/fixtures/${name}`, import.meta.url), "utf8");
const step5 = fixture("step5.json");
const DATA = "ine_select_multiple_table_data";

describe("mapToolResult: table data", () => {
  const out = mapToolResult(DATA, { params: { requests: [{ table_id: "65334" }] } }, step5, false);

  it("parses every observation with unit, scale, table and period label", () => {
    expect(out.isError).toBe(false);
    expect(out.observations).toEqual([
      {
        seriesCode: "EPA452434",
        seriesName: "Tasa de paro de la población. Ambos sexos. Total Nacional. Total.",
        period: "2026T3",
        date: "2026-07-01",
        value: 10.18,
        unit: "Tasas",
        scale: "",
        tableId: "65334",
      },
      expect.objectContaining({ period: "2026T2", date: "2026-04-01", value: 9.87 }),
    ]);
  });

  it("summarises in Spanish", () => expect(out.summary).toBe("Extraigo 2 datos de EPA452434"));

  it("hands the model a compact text without the noise but with every value", () => {
    expect(out.content.length).toBeLessThan(step5.length);
    expect(out.content).toContain("10.18");
    expect(out.content).toContain("2026T3");
    expect(out.content).toContain("65334");
    expect(out.content).not.toContain("response_reminder");
    expect(out.content).not.toContain("applied_filters");
  });

  it("keeps the scale of a series that has one", () => {
    const withScale = step5.replace(
      '"Nombre": " ",\n            "Factor"',
      '"Nombre": "Miles",\n            "Factor"',
    );
    const o = mapToolResult(DATA, {}, withScale, false);
    expect(o.observations.map((x) => x.scale)).toEqual(["Miles", "Miles"]);
  });

  it("caps what the model sees but still records every observation", () => {
    const big = JSON.parse(step5);
    const series = big.results[0].results[0];
    series.Data = Array.from({ length: 600 }, (_, i) => ({
      Fecha: "2020-01-01T00:00:00.000+01:00",
      Periodo: { Nombre: "M1" },
      Anyo: 1900 + (i % 100),
      Valor: i,
    }));
    const o = mapToolResult(DATA, {}, JSON.stringify(big), false);
    expect(o.observations).toHaveLength(600);
    expect(o.content.length).toBeLessThanOrEqual(MAX_CONTENT_CHARS + 100);
    expect(o.content).toContain("series_omitidas");
  });

  it("skips observations without a numeric value", () => {
    const nulls = step5.replace('"Valor": 10.18', '"Valor": null');
    expect(mapToolResult(DATA, {}, nulls, false).observations.map((o) => o.period)).toEqual(["2026T2"]);
  });
});

describe("periodLabel", () => {
  it("builds INE labels for quarterly, monthly, semestral and annual data", () => {
    expect([
      periodLabel(2026, "T3"),
      periodLabel(2025, "M10"),
      periodLabel(2025, "S1"),
      periodLabel(2011, "A"),
    ]).toEqual(["2026T3", "2025M10", "2025S1", "2011"]);
  });

  it("gives a period INE names by its start date the label the raw API uses for it", () => {
    // Real ECP data: quarters named "1 de octubre de" with code "IV". The raw API, queried by date
    // (as the notary does), labels the same observation "2026T4".
    const ecp = fixture("mcp_table_data_quarterly_ECP320.json");
    const o = mapToolResult(DATA, {}, ecp, false);
    expect(o.observations.map((x) => [x.period, x.date])).toEqual([
      ["2026T4", "2026-10-01"],
      ["2026T3", "2026-07-01"],
      ["2026T2", "2026-04-01"],
    ]);
    expect(o.content).toContain('"periodo":"2026T4"');
    expect(o.content).not.toContain("de octubre");
  });

  it("keeps INE's own wording for a dated period it cannot map, never a glued label", () => {
    const ecp = JSON.parse(fixture("mcp_table_data_quarterly_ECP320.json"));
    // Weekly-style codes do not match the start month of any quarter, semester or month.
    for (const d of ecp.results[0].results[0].Data) d.Periodo.Codigo = "SEM23";
    const o = mapToolResult(DATA, {}, JSON.stringify(ecp), false);
    expect(o.observations[0]?.period).toBe("1 de octubre de 2026");
  });

  it("reads the period of the flat shape the server sends with det=0", () => {
    // Real EPA387796 output with det=0: "T3_Periodo": "T3" and no Periodo object. The bench saw two
    // quarters labelled "2026", one of them lost from the case file.
    const o = mapToolResult(DATA, {}, fixture("mcp_table_data_det0_EPA387796.json"), false);
    expect(o.observations.map((x) => x.period)).toEqual(["2026T3", "2026T2"]);
  });

  it("labels points sent with no period name by the table's periodicity, else by their dates", () => {
    const flat = JSON.parse(fixture("mcp_table_data_det0_EPA387796.json"));
    for (const d of flat.results[0].results[0].Data) delete d.T3_Periodo;
    const text = JSON.stringify(flat);
    // Inferred from the dates: July and April starts are quarters.
    expect(mapToolResult(DATA, {}, text, false).observations.map((x) => x.period)).toEqual([
      "2026T3",
      "2026T2",
    ]);
    // A lone January point is ambiguous by itself; the tables step said the table is monthly (1).
    const one = JSON.parse(text);
    one.results[0].results[0].Data = [
      { ...one.results[0].results[0].Data[0], Fecha: "2020-01-01T00:00:00.000+01:00", Anyo: 2020 },
    ];
    const lone = JSON.stringify(one);
    expect(mapToolResult(DATA, {}, lone, false).observations[0]?.period).toBe("2020");
    const monthly = mapToolResult(DATA, {}, lone, false, new Map(), new Map([["65109", 1]]));
    expect(monthly.observations[0]?.period).toBe("2020M01");
  });

  it("learns table periodicities when the tables are listed", () => {
    const periods = new Map<string, number>();
    const listing = JSON.stringify({
      results_by_operation: [{ tables: [{ Id: 65109, Nombre: "Ocupados", FK_Periodicidad: 3 }] }],
    });
    mapToolResult("ine_select_multiple_tables", {}, listing, false, new Map(), periods);
    expect(periods.get("65109")).toBe(3);
  });

  it("tells semesters from quarters by the start months of the whole series", () => {
    const semesters = [
      {
        Fecha: "2026-01-01T00:00:00.000+01:00",
        Periodo: { Codigo: "I", Nombre: "1 de enero de" },
        Anyo: 2026,
        Valor: 1,
      },
      {
        Fecha: "2026-07-01T00:00:00.000+02:00",
        Periodo: { Codigo: "II", Nombre: "1 de julio de" },
        Anyo: 2026,
        Valor: 2,
      },
    ];
    const ecp = JSON.parse(fixture("mcp_table_data_quarterly_ECP320.json"));
    ecp.results[0].results[0].Data = semesters;
    const o = mapToolResult(DATA, {}, JSON.stringify(ecp), false);
    expect(o.observations.map((x) => x.period)).toEqual(["2026S1", "2026S2"]);
  });
});

describe("mapToolResult: the other steps", () => {
  it("names the search and the table", () => {
    const names = new Map<string, string>();
    const tables = JSON.stringify({
      results_by_operation: [
        {
          tables: [
            { Id: 65334, Nombre: "Tasas de paro por distintos grupos de edad, sexo y comunidad autónoma" },
          ],
        },
      ],
    });
    expect(
      mapToolResult("ine_select_operation", { params: { queries: ["paro", "EPA"] } }, "{}", false).summary,
    ).toBe("Busco la operación estadística: paro, EPA");
    expect(
      mapToolResult(
        "ine_select_multiple_tables",
        { params: { operations: [{ operation_id: "EPA", queries: ["tasas de paro"] }] } },
        tables,
        false,
        names,
      ).summary,
    ).toBe("Busco tablas: tasas de paro");
    expect(
      mapToolResult(
        "ine_select_multiple_table_groups",
        { params: { requests: [{ table_id: "65334" }] } },
        "{}",
        false,
        names,
      ).summary,
    ).toBe("Abro la tabla 65334: Tasas de paro por distintos grupos de edad, sexo y comunidad autónoma");
    expect(
      mapToolResult(
        "ine_select_multiple_values",
        {
          params: {
            requests: [
              { table_id: "65334", group_id: "1" },
              { table_id: "65334", group_id: "2" },
            ],
          },
        },
        "{}",
        false,
      ).summary,
    ).toBe("Selecciono los valores de la tabla 65334");
  });

  it("passes the value-selection result through, truncated", () => {
    const o = mapToolResult("ine_select_multiple_values", {}, fixture("step4.json"), false);
    expect(o.content).toContain("Ambos sexos");
  });

  it("turns a refused step into an error the model sees", () => {
    const refused = JSON.stringify({
      results_by_table: [{ table_id: "1", error: "BLOCKED: Cannot execute step 3 without step 2" }],
    });
    const o = mapToolResult("ine_select_multiple_table_groups", {}, refused, false);
    expect(o.isError).toBe(true);
    expect(o.content).toContain("BLOCKED");
    expect(o.summary).toContain("rechaza");
  });

  it("maps an MCP error result", () => {
    const o = mapToolResult("ine_select_operation", {}, "boom", true);
    expect(o).toMatchObject({ isError: true, content: "boom", observations: [] });
  });

  it("drops the usage guide and matching noise from search results, keeps what picks a table", () => {
    const raw = JSON.stringify(
      {
        usage_rules: "x".repeat(5000),
        total_operations: 166,
        queries: ["paro"],
        operations: [
          {
            Id: 293,
            Cod_IOE: "30308",
            Nombre: "EPA",
            Descripcion: "d".repeat(2000),
            matched_terms: ["paro"],
          },
        ],
      },
      null,
      2,
    );
    const o = mapToolResult("ine_select_operation", {}, raw, false);
    expect(o.content).not.toContain("usage_rules");
    expect(o.content).not.toContain("matched_terms");
    expect(o.content).not.toContain("Cod_IOE");
    expect(o.content).not.toContain("\n");
    expect(o.content).toContain('"Nombre":"EPA"');
    expect(o.content.length).toBeLessThan(700);
  });

  it("keeps ids, names and update dates of real search, group and value results", () => {
    const step2 = mapToolResult("ine_select_multiple_tables", {}, fixture("ine_step2_real.json"), false);
    expect(step2.content).toContain('"Id":14506');
    expect(step2.content).toContain("Tasas de paro por distintos grupos de edad, sexo y comunidad autónoma");
    expect(step2.content).toContain("Ultima_Modificacion");
    expect(step2.content).toContain('"Codigo":"NAC-CCAA"');
    expect(step2.content).not.toContain("matched_terms");

    const step3 = mapToolResult(
      "ine_select_multiple_table_groups",
      {},
      fixture("ine_step3_real.json"),
      false,
    );
    expect(step3.content).toContain('"Id":132609');
    expect(step3.content).toContain('"Nombre":"Sexo"');
    expect(step3.content).toContain('"Id":132610');
    expect(step3.content).toContain("Step 4");

    const step4 = mapToolResult("ine_select_multiple_values", {}, fixture("ine_step4_real.json"), false);
    const values = JSON.parse(step4.content).results.flatMap(
      (r: { selected_values: unknown[] }) => r.selected_values,
    );
    expect(values.length).toBeGreaterThan(0);
    for (const v of values)
      expect(v).toMatchObject({ Id: expect.any(Number), FK_Variable: expect.any(Number) });
    expect(step4.content).toContain('"Nombre":"Ambos sexos"');

    const step1 = mapToolResult("ine_select_operation", {}, fixture("ine_step1_real.json"), false);
    expect(step1.content).not.toContain("usage_rules");
    expect(step1.content.length).toBeLessThan(fixture("ine_step1_real.json").length / 2);
    expect(step1.content).toContain("Encuesta de Población Activa");
  });

  it("sends the data step as compact JSON that fits 9 series x 13 periods", () => {
    const raw = tableOf(9, 13, "serie");
    const o = mapToolResult(DATA, {}, JSON.stringify(raw), false);
    expect(o.content).not.toContain("\n");
    expect(o.content).not.toContain("series_omitidas");
    expect(o.observations).toHaveLength(9 * 13);
    expect(o.content.match(/"valor"/g)).toHaveLength(9 * 13);
  });

  it("says which series it dropped, whole series only, when the data step is too long", () => {
    const raw = tableOf(9, 13, "serie con un nombre larguísimo ".repeat(40));
    const o = mapToolResult(DATA, {}, JSON.stringify(raw), false);
    expect(o.content.length).toBeLessThanOrEqual(MAX_CONTENT_CHARS);
    const shown = JSON.parse(o.content) as {
      resultados: { series: { codigo: string; datos: unknown[] }[] }[];
      series_omitidas: string[];
      aviso: string;
    };
    const kept = shown.resultados.flatMap((b) => b.series);
    expect(shown.series_omitidas.length).toBeGreaterThan(0);
    expect(kept.length + shown.series_omitidas.length).toBe(9);
    for (const k of kept) expect(k.datos).toHaveLength(13);
    expect(shown.series_omitidas).toContain("S8");
    expect(shown.series_omitidas.some((c) => kept.some((k) => k.codigo === c))).toBe(false);
    expect(shown.aviso).toContain("no se muestran");
    // Every observation is still recorded for the case file.
    expect(o.observations).toHaveLength(9 * 13);
  });

  it("truncates long raw text", () => {
    const o = mapToolResult("ine_select_operation", {}, "x".repeat(50_000), false);
    expect(o.content.length).toBeLessThan(MAX_CONTENT_CHARS + 100);
  });
});

/** A table-data answer with `n` series of `m` quarterly observations each. */
function tableOf(n: number, m: number, name: string) {
  return {
    results: [
      {
        table_id: "1",
        source: { table: { id: "1", name: "t" }, operation: { id: "1", name: "o" } },
        results: Array.from({ length: n }, (_, i) => ({
          COD: `S${i}`,
          Nombre: `${name} ${i}`,
          Unidad: { Nombre: "Tasas" },
          Escala: { Nombre: " " },
          Data: Array.from({ length: m }, (_, j) => ({
            Fecha: "2026-01-01T00:00:00.000+01:00",
            Periodo: { Nombre: `T${(j % 4) + 1}` },
            Anyo: 2024 + Math.floor(j / 4),
            Valor: 10 + j + i / 100,
          })),
        })),
      },
    ],
  };
}

const session = (over: Partial<McpSession> = {}): McpSession => ({
  listTools: async () => [{ name: DATA, description: "d", parameters: {} }],
  callTool: async () => ({ text: step5, isError: false }),
  close: async () => {},
  ...over,
});

describe("IneMcpToolbox", () => {
  it("lists tools and maps results", async () => {
    const tb = new IneMcpToolbox(session());
    expect((await tb.listTools()).map((t) => t.name)).toEqual([DATA]);
    expect((await tb.call(DATA, {})).observations).toHaveLength(2);
  });

  it("turns a throwing tool into an error outcome, never an exception", async () => {
    const tb = new IneMcpToolbox(
      session({
        callTool: async () => {
          throw new Error("pipe closed");
        },
      }),
    );
    const o = await tb.call(DATA, {});
    expect(o).toMatchObject({ isError: true });
    expect(o.summary).toContain("pipe closed");
  });

  it("times out a hung call", async () => {
    const tb = new IneMcpToolbox(
      session({
        callTool: (_n, _a, signal) =>
          new Promise((_, rej) => signal?.addEventListener("abort", () => rej(new Error("aborted")))),
      }),
      20,
    );
    const o = await tb.call(DATA, {});
    expect(o.isError).toBe(true);
    expect(o.summary).toContain("tiempo de espera");
  });

  it("rethrows when the run itself was aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const real = session({
      callTool: async (_n, _a, signal) => {
        signal?.throwIfAborted();
        return { text: "{}", isError: false };
      },
    });
    await expect(new IneMcpToolbox(real).call(DATA, {}, controller.signal)).rejects.toThrow();
  });

  it("closes the session without throwing", async () => {
    await expect(
      new IneMcpToolbox(
        session({
          close: async () => {
            throw new Error("already dead");
          },
        }),
      ).close(),
    ).resolves.toBeUndefined();
  });
});

describe("IneMcpToolboxFactory", () => {
  it("opens one session per call", async () => {
    let opened = 0;
    const factory = new IneMcpToolboxFactory({ command: "x" }, async () => {
      opened += 1;
      return session();
    });
    await factory.open();
    await factory.open();
    expect(opened).toBe(2);
  });

  it("reports a server that does not start", async () => {
    const factory = new IneMcpToolboxFactory({ command: "x" }, async () => {
      throw new Error("spawn uvx ENOENT");
    });
    await expect(factory.open()).rejects.toThrow("Could not start the INE MCP server: spawn uvx ENOENT");
  });
});

describe("splitCommand", () => {
  it("splits the default command into command and args", () => {
    expect(
      splitCommand(
        "uvx --from git+https://github.com/es-ine/mcp@814f02bc307bb71631ceb96404156ddbdcb76e4e ine-mcp",
      ),
    ).toEqual({
      command: "uvx",
      args: [
        "--from",
        "git+https://github.com/es-ine/mcp@814f02bc307bb71631ceb96404156ddbdcb76e4e",
        "ine-mcp",
      ],
    });
  });
  it("rejects an empty command", () => expect(() => splitCommand("  ")).toThrow("empty"));
});
