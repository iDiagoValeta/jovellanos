import type { ComputationKind } from "./dictamen.js";

/**
 * Exact arithmetic over observation values. Returns null when the operation is undefined for
 * the operands (wrong arity, division by zero, no operands).
 * Conventions: difference = b - a, percent_change = (b - a) / a * 100, ratio = a / b,
 * with operands in the order given.
 */
export function compute(kind: ComputationKind, values: readonly number[]): number | null {
  const [a, b] = values;
  let result: number;
  switch (kind) {
    case "difference":
      if (values.length !== 2 || a === undefined || b === undefined) return null;
      result = b - a;
      break;
    case "percent_change":
      if (values.length !== 2 || a === undefined || b === undefined || a === 0) return null;
      result = ((b - a) / a) * 100;
      break;
    case "ratio":
      if (values.length !== 2 || a === undefined || b === undefined || b === 0) return null;
      result = a / b;
      break;
    case "sum":
      if (values.length === 0) return null;
      result = values.reduce((acc, v) => acc + v, 0);
      break;
    case "mean":
      if (values.length === 0) return null;
      result = values.reduce((acc, v) => acc + v, 0) / values.length;
      break;
  }
  // 12 significant digits drop binary float noise (10.18 - 9.87 is 0.30999999999999872).
  return Number.isFinite(result) ? Number(result.toPrecision(12)) : null;
}

export const COMPUTATION_KINDS: readonly ComputationKind[] = [
  "difference",
  "percent_change",
  "ratio",
  "sum",
  "mean",
];

export function isComputationKind(value: unknown): value is ComputationKind {
  return typeof value === "string" && (COMPUTATION_KINDS as readonly string[]).includes(value);
}
