/** The built-in `calcular` tool: the model never does arithmetic in its head. */
import { compute, isComputationKind } from "../domain/computations.js";
import { formatSpanish } from "../domain/spanish-numbers.js";
import type { ToolOutcome, ToolSpec } from "./ports/index.js";

export const CALCULATOR_TOOL = "calcular";

export const CALCULATOR_SPEC: ToolSpec = {
  name: CALCULATOR_TOOL,
  description:
    "Exact arithmetic over values returned by INE tools. kind: difference (b - a), percent_change ((b - a) / a * 100), ratio (a / b), sum, mean. Pass values in order. Always use this instead of computing yourself.",
  parameters: {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["difference", "percent_change", "ratio", "sum", "mean"] },
      values: { type: "array", items: { type: "number" } },
    },
    required: ["kind", "values"],
  },
};

const LABELS: Record<string, string> = {
  difference: "la diferencia",
  percent_change: "la variación porcentual",
  ratio: "el cociente",
  sum: "la suma",
  mean: "la media",
};

const NODE_LABELS: Record<string, string> = {
  difference: "Diferencia",
  percent_change: "Variación porcentual",
  ratio: "Cociente",
  sum: "Suma",
  mean: "Media",
};

/** Lets a successful calculation appear on the map as `calc:<n>`. */
export interface CalcTrace {
  readonly n: number;
  /** Id of the map node of the observation that has exactly this value, when there is one. */
  readonly parentOf: (value: number) => string | undefined;
}

export function runCalculator(args: Readonly<Record<string, unknown>>, trace?: CalcTrace): ToolOutcome {
  const { kind, values } = args;
  if (!isComputationKind(kind) || !Array.isArray(values) || !values.every((v) => typeof v === "number")) {
    return {
      content: 'Invalid arguments: "kind" must be a known kind and "values" an array of numbers.',
      observations: [],
      summary: "No he podido hacer el cálculo: argumentos no válidos",
      isError: true,
    };
  }
  const result = compute(kind, values as number[]);
  if (result === null) {
    return {
      content: `${kind} is undefined for ${JSON.stringify(values)} (wrong number of values or division by zero).`,
      observations: [],
      summary: "No he podido hacer el cálculo: operación no definida para esos valores",
      isError: true,
    };
  }
  const parents = trace ? [...new Set((values as number[]).flatMap((v) => trace.parentOf(v) ?? []))] : [];
  return {
    content: JSON.stringify({ kind, values, result }),
    observations: [],
    summary: `Calculo ${LABELS[kind]}: ${formatSpanish(result)}`,
    isError: false,
    // A calculation that descends from no observation on the map would float free: not drawn.
    ...(trace && parents.length > 0
      ? {
          nodes: [
            {
              id: `calc:${trace.n}`,
              kind: "calculation" as const,
              label: NODE_LABELS[kind] ?? kind,
              parents,
              value: result,
            },
          ],
        }
      : {}),
  };
}
