/**
 * The offline demo (`JOVELLANOS_OFFLINE=1`): a reasoning model, toolbox and ledger that replay one
 * investigation about the Spanish unemployment rate, using real figures recorded from INE
 * (EPA452434, table 65334). It answers every claim with the same story and says so; it exists to
 * run the whole app without network or API key. The notary still runs for real against this ledger.
 */

import type {
  ChatMessage,
  LedgerEntry,
  LedgerQuery,
  ModelTurn,
  ReasoningModel,
  ResearchToolbox,
  ResearchToolboxFactory,
  StatisticsLedger,
  ToolOutcome,
  ToolSpec,
} from "../../../application/ports/index.js";
import { CLASSIFY_PROMPT, DISCUSS_PROMPT } from "../../../application/prompts.js";
import type { SeriesPoint, TraceNode } from "../../../domain/dictamen.js";
import { toolCall } from "./scripted-reasoning-model.js";

const SERIES = "EPA452434";
const NAME = "Tasa de paro de la población. Ambos sexos. Total Nacional. Total.";
const TABLE = "65334";

/** Last 16 quarters as INE published them: [period, ISO date, value]. */
const HISTORY: readonly (readonly [string, string, number])[] = [
  ["2022T4", "2022-10-01", 12.99],
  ["2023T1", "2023-01-01", 13.38],
  ["2023T2", "2023-04-01", 11.67],
  ["2023T3", "2023-07-01", 11.89],
  ["2023T4", "2023-10-01", 11.8],
  ["2024T1", "2024-01-01", 12.29],
  ["2024T2", "2024-04-01", 11.27],
  ["2024T3", "2024-07-01", 11.21],
  ["2024T4", "2024-10-01", 10.61],
  ["2025T1", "2025-01-01", 11.36],
  ["2025T2", "2025-04-01", 10.29],
  ["2025T3", "2025-07-01", 10.45],
  ["2025T4", "2025-10-01", 9.93],
  ["2026T1", "2026-01-01", 10.83],
  ["2026T2", "2026-04-01", 9.87],
  ["2026T3", "2026-07-01", 10.18],
];

/** The two newest observations, newest first as the INE MCP returns them. */
const LATEST = HISTORY.slice(-2).reverse();

const observation = (period: string, date: string, value: number) => ({
  seriesCode: SERIES,
  seriesName: NAME,
  period,
  date,
  value,
  unit: "Tasas",
  scale: "",
  tableId: TABLE,
});
const OP = { id: "op:EPA", label: "Encuesta de Población Activa (EPA)" };
const TABLE_LABEL = "Tasas de paro por distintos grupos de edad, sexo y comunidad autónoma";
const VARIABLES: readonly [string, string][] = [
  ["454", "Sexo: Ambos sexos"],
  ["16473", "Comunidad autónoma: Total Nacional"],
  ["15668", "Edad: Total"],
];

/** The nodes the real INE MCP adapter reports for this flow, so the offline map looks like a live one. */
const NODES: Readonly<Record<string, readonly TraceNode[]>> = {
  ine_select_multiple_tables: [{ id: OP.id, kind: "operation", label: OP.label, code: "EPA", parents: [] }],
  ine_select_multiple_table_groups: [
    { id: `table:${TABLE}`, kind: "table", label: TABLE_LABEL, code: TABLE, parents: [OP.id] },
  ],
  ine_select_multiple_table_data: [
    ...VARIABLES.map(
      ([id, label]): TraceNode => ({
        id: `var:${TABLE}:${id}`,
        kind: "variable",
        label,
        parents: [`table:${TABLE}`],
      }),
    ),
    {
      id: `series:${SERIES}`,
      kind: "series",
      label: NAME,
      code: SERIES,
      parents: [`table:${TABLE}`, ...VARIABLES.map(([id]) => `var:${TABLE}:${id}`)],
    },
    ...LATEST.map(
      ([period, , value]): TraceNode => ({
        id: `obs:${SERIES}@${period}`,
        kind: "observation",
        label: period,
        code: period,
        parents: [`series:${SERIES}`],
        value,
        unit: "Tasas",
        scale: "",
        period,
      }),
    ),
  ],
};

const pause = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve());

const STEPS: readonly { tool: string; outcome: ToolOutcome }[] = [
  {
    tool: "ine_select_operation",
    outcome: step("Busco la operación estadística: paro, EPA", "EPA: Encuesta de Población Activa (293)"),
  },
  {
    tool: "ine_select_multiple_tables",
    outcome: step(
      "Busco tablas: tasas de paro",
      `${TABLE}: Tasas de paro por distintos grupos de edad, sexo y comunidad autónoma`,
      "ine_select_multiple_tables",
    ),
  },
  {
    tool: "ine_select_multiple_table_groups",
    outcome: step(
      `Abro la tabla ${TABLE}: Tasas de paro por distintos grupos de edad, sexo y comunidad autónoma`,
      "variables: Sexo, Comunidad, Edad",
      "ine_select_multiple_table_groups",
    ),
  },
  {
    tool: "ine_select_multiple_values",
    outcome: step(`Selecciono los valores de la tabla ${TABLE}`, "Ambos sexos; Total Nacional; Total"),
  },
  {
    tool: "ine_select_multiple_table_data",
    outcome: {
      content: JSON.stringify({
        serie: SERIES,
        nombre: NAME,
        unidad: "Tasas",
        datos: LATEST.map(([p, f, v]) => ({ periodo: p, fecha: f, valor: v })),
      }),
      observations: LATEST.map(([p, f, v]) => observation(p, f, v)),
      summary: `Extraigo 2 datos de ${SERIES}`,
      isError: false,
      nodes: NODES.ine_select_multiple_table_data ?? [],
    },
  },
];

function step(summary: string, content: string, tool?: string): ToolOutcome {
  const nodes = tool ? NODES[tool] : undefined;
  return { content, observations: [], summary, isError: false, ...(nodes ? { nodes } : {}) };
}

const DRAFT = {
  verdict: "justified",
  headline: "Demostración sin conexión: la tasa de paro del INE en 2026T3 es del 10,18 %",
  reasoning:
    "Esto es una demostración sin conexión con datos reales del INE, no un análisis de tu afirmación. La tasa de paro fue 10,18 en 2026T3 [c1] y 9,87 en 2026T2 [c2], es decir, 0,31 puntos más [k1].",
  citations: [
    {
      ref: "c1",
      seriesCode: SERIES,
      period: "2026T3",
      date: "2026-07-01",
      value: 10.18,
      note: "Tasa de paro del último trimestre publicado.",
    },
    {
      ref: "c2",
      seriesCode: SERIES,
      period: "2026T2",
      date: "2026-04-01",
      value: 9.87,
      note: "Tasa de paro del trimestre anterior.",
    },
  ],
  computations: [
    {
      ref: "k1",
      kind: "difference",
      inputs: ["c2", "c1"],
      result: 0.31,
      label: "Variación trimestral de la tasa de paro (puntos)",
    },
  ],
  caveats: ["Respuesta de demostración: con el modelo real, el análisis depende de tu afirmación."],
};

/**
 * A conversation follow-up in the demo: a region or an explicit "comprueba" is verified (the same
 * recorded investigation runs again), a recipe or the weather is out of scope, anything else is
 * discussed over the figures the first dictamen verified.
 */
function classify(messages: readonly ChatMessage[]): { intent: string; claim: string; multiple: boolean } {
  const last = messages.findLast((m) => m.role === "user")?.content ?? "";
  const message = (/Reader's new message: ([\s\S]*)$/.exec(last)?.[1] ?? "").toLowerCase();
  if (/andaluc|comprueba|¿y en /.test(message))
    return { intent: "verify", claim: "El paro en Andalucía ha bajado del 10 % este año", multiple: false };
  if (/receta|f[uú]tbol|tiempo hará/.test(message))
    return { intent: "out_of_scope", claim: "", multiple: false };
  return { intent: "discuss", claim: "", multiple: false };
}

/** The demo's discuss reply: only figures of the demo dictamen (c1, c2, k1), as the real one must. */
const DISCUSS_REPLY = [
  "Esto es una demostración sin conexión: con el modelo real, la respuesta razonaría sobre tu pregunta. Lo comprobado en esta conversación es que la tasa de paro fue del 10,18 % en el tercer trimestre de 2026 [c1], frente al 9,87 % del trimestre anterior [c2]: 0,31 puntos más [k1].",
  "Eso no basta para decir si se vive mejor o peor. Una tasa de paro no recoge los salarios reales, los precios, el coste de la vivienda ni la desigualdad, y el INE no mide directamente «vivir mejor»: publica indicadores que cubren cada uno un aspecto.",
  "Puedes pedirme que compruebe alguno de ellos, por ejemplo la evolución de los precios.",
].join("\n\n");

/**
 * Token usage the demo reports for every turn, so the token cap and the spend accounting run in
 * the offline demo too: about 8 turns and 33 000 tokens per verification.
 */
export const OFFLINE_DEMO_USAGE = { inputTokens: 4000, cachedInputTokens: 3000, outputTokens: 150 } as const;

export class OfflineDemoModel implements ReasoningModel {
  readonly name = "offline-demo";

  constructor(private readonly delayMs = 0) {}

  async complete(request: { messages: readonly ChatMessage[]; json?: boolean }): Promise<ModelTurn> {
    await pause(this.delayMs);
    return { ...this.turn(request), usage: OFFLINE_DEMO_USAGE };
  }

  private turn(request: { messages: readonly ChatMessage[]; json?: boolean }): ModelTurn {
    const system = request.messages[0]?.content;
    if (system === CLASSIFY_PROMPT)
      return { content: JSON.stringify(classify(request.messages)), toolCalls: [] };
    if (system === DISCUSS_PROMPT) return { content: DISCUSS_REPLY, toolCalls: [] };
    if (request.json) return { content: JSON.stringify(DRAFT), toolCalls: [] };
    const results = request.messages.filter((m) => m.role === "tool").length;
    const next = STEPS[results];
    if (next) return { content: "", toolCalls: [toolCall(`demo-${results}`, next.tool, { params: {} })] };
    if (results === STEPS.length) {
      return {
        content: "",
        toolCalls: [toolCall("demo-calc", "calcular", { kind: "difference", values: [9.87, 10.18] })],
      };
    }
    return { content: "Tengo lo necesario para redactar el dictamen.", toolCalls: [] };
  }
}

class OfflineDemoToolbox implements ResearchToolbox {
  private announced = false;

  constructor(private readonly delayMs: number) {}

  /** Like the adapter: the operation is drawn when its tables are requested, before they arrive. */
  announce(name: string): readonly TraceNode[] {
    if (name !== "ine_select_multiple_tables" || this.announced) return [];
    this.announced = true;
    return NODES.ine_select_multiple_tables ?? [];
  }

  async listTools(): Promise<readonly ToolSpec[]> {
    return STEPS.map((s) => ({
      name: s.tool,
      description: "Offline demo of an INE MCP tool",
      parameters: { type: "object" },
    }));
  }

  async call(name: string): Promise<ToolOutcome> {
    await pause(this.delayMs);
    const step = STEPS.find((s) => s.tool === name);
    if (!step)
      return {
        content: `Unknown tool ${name}`,
        observations: [],
        summary: `Herramienta desconocida «${name}»`,
        isError: true,
      };
    if (name === "ine_select_multiple_tables" && this.announced) {
      const { nodes: _, ...rest } = step.outcome;
      return rest;
    }
    return step.outcome;
  }

  async close(): Promise<void> {}
}

export class OfflineDemoToolboxFactory implements ResearchToolboxFactory {
  constructor(private readonly delayMs = 0) {}

  async open(): Promise<ResearchToolbox> {
    return new OfflineDemoToolbox(this.delayMs);
  }
}

export class OfflineDemoLedger implements StatisticsLedger {
  async lookup(q: LedgerQuery): Promise<LedgerEntry | null> {
    const hit = HISTORY.find(([p]) => p === q.period);
    if (q.seriesCode !== SERIES || !hit) return null;
    return {
      observation: observation(hit[0], hit[1], hit[2]),
      apiUrl: `https://servicios.ine.es/wstempus/js/ES/DATOS_SERIE/${SERIES}?date=${hit[1].replaceAll("-", "")}&det=2`,
      ineUrl: `https://www.ine.es/jaxiT3/Tabla.htm?t=${TABLE}`,
    };
  }

  async history(seriesCode: string, n: number): Promise<readonly SeriesPoint[]> {
    if (seriesCode !== SERIES) return [];
    return HISTORY.slice(-n).map(([period, date, value]) => ({ period, date, value }));
  }
}
