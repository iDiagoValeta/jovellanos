/** Hand-written validation of the model's draft JSON (the application imports no schema library). */
import { isComputationKind } from "../domain/computations.js";
import type { Computation, ComputationKind, Verdict } from "../domain/dictamen.js";
import type { DraftCitation, DraftDictamen } from "../domain/draft.js";

export type ParsedDraft =
  | { readonly ok: true; readonly draft: DraftDictamen }
  | { readonly ok: false; readonly error: string };

/** A dictamen cites what the verdict needs; more than this is noise (and notary load). */
export const MAX_CITATIONS = 12;
export const MAX_COMPUTATIONS = 12;

const ARITY: Readonly<Record<ComputationKind, { min: number; max?: number; text: string }>> = {
  difference: { min: 2, max: 2, text: "exactly 2 inputs" },
  percent_change: { min: 2, max: 2, text: "exactly 2 inputs" },
  ratio: { min: 2, max: 2, text: "exactly 2 inputs" },
  sum: { min: 2, text: "at least 2 inputs" },
  mean: { min: 2, text: "at least 2 inputs" },
};

const VERDICTS: readonly string[] = ["justified", "unjustified", "misleading", "unverifiable"];

type Obj = Readonly<Record<string, unknown>>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";

function stripFences(text: string): string {
  const fenced = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/i.exec(text);
  return (fenced?.[1] ?? text).trim();
}

export function parseDraft(text: string): ParsedDraft {
  let raw: unknown;
  try {
    raw = JSON.parse(stripFences(text));
  } catch (e) {
    return { ok: false, error: `not valid JSON (${e instanceof Error ? e.message : "parse error"})` };
  }
  if (!isObj(raw)) return { ok: false, error: "the answer must be a JSON object" };

  const verdict = raw.verdict;
  if (!isStr(verdict) || !VERDICTS.includes(verdict)) {
    return { ok: false, error: `"verdict" must be one of ${VERDICTS.join(", ")}` };
  }
  if (!isStr(raw.headline) || raw.headline.trim() === "")
    return { ok: false, error: `"headline" must be a non-empty string` };
  if (!isStr(raw.reasoning) || raw.reasoning.trim() === "")
    return { ok: false, error: `"reasoning" must be a non-empty string` };

  const rawCitations = raw.citations ?? [];
  if (!Array.isArray(rawCitations)) return { ok: false, error: `"citations" must be an array` };
  if (rawCitations.length > MAX_CITATIONS) {
    return {
      ok: false,
      error: `"citations" has ${rawCitations.length} entries, the maximum is ${MAX_CITATIONS}: keep only the figures the verdict needs`,
    };
  }
  const citations: DraftCitation[] = [];
  for (const [i, c] of rawCitations.entries()) {
    const where = `citations[${i}]`;
    if (!isObj(c)) return { ok: false, error: `${where} must be an object` };
    if (!isStr(c.ref) || c.ref === "") return { ok: false, error: `${where}.ref must be a non-empty string` };
    if (!isStr(c.seriesCode) || c.seriesCode === "")
      return { ok: false, error: `${where}.seriesCode must be a non-empty string` };
    if (!isStr(c.period) || c.period === "")
      return { ok: false, error: `${where}.period must be a non-empty string` };
    if (typeof c.value !== "number" || !Number.isFinite(c.value))
      return { ok: false, error: `${where}.value must be a number` };
    if (c.date !== undefined && !isStr(c.date)) return { ok: false, error: `${where}.date must be a string` };
    if (c.note !== undefined && !isStr(c.note)) return { ok: false, error: `${where}.note must be a string` };
    citations.push({
      ref: c.ref,
      seriesCode: c.seriesCode.trim(),
      period: c.period.trim(),
      ...(c.date ? { date: c.date } : {}),
      value: c.value,
      note: c.note ?? "",
    });
  }

  const rawComputations = raw.computations ?? [];
  if (!Array.isArray(rawComputations)) return { ok: false, error: `"computations" must be an array` };
  if (rawComputations.length > MAX_COMPUTATIONS) {
    return {
      ok: false,
      error: `"computations" has ${rawComputations.length} entries, the maximum is ${MAX_COMPUTATIONS}`,
    };
  }
  const computations: Computation[] = [];
  for (const [i, k] of rawComputations.entries()) {
    const where = `computations[${i}]`;
    if (!isObj(k)) return { ok: false, error: `${where} must be an object` };
    if (!isStr(k.ref) || k.ref === "") return { ok: false, error: `${where}.ref must be a non-empty string` };
    if (!isComputationKind(k.kind))
      return { ok: false, error: `${where}.kind must be difference, percent_change, ratio, sum or mean` };
    if (!Array.isArray(k.inputs) || k.inputs.length === 0 || !k.inputs.every(isStr)) {
      return { ok: false, error: `${where}.inputs must be a non-empty array of citation refs` };
    }
    // Caught here, before the notary: the model gets a precise message and rewrites the draft.
    const needs = ARITY[k.kind];
    if (k.inputs.length < needs.min || (needs.max !== undefined && k.inputs.length > needs.max)) {
      return {
        ok: false,
        error: `${where} (${k.ref}) is a "${k.kind}" and needs ${needs.text} in "inputs", but has ${k.inputs.length}. List every operand as a citation ref (cite each observation you aggregate), or use a series that already holds the figure.`,
      };
    }
    const unknown = k.inputs.find((input) => !citations.some((c) => c.ref === input));
    if (unknown !== undefined)
      return { ok: false, error: `${where}.inputs has "${unknown}", which is not a ref of "citations"` };
    if (typeof k.result !== "number" || !Number.isFinite(k.result))
      return { ok: false, error: `${where}.result must be a number` };
    if (k.label !== undefined && !isStr(k.label))
      return { ok: false, error: `${where}.label must be a string` };
    computations.push({ ref: k.ref, kind: k.kind, inputs: k.inputs, result: k.result, label: k.label ?? "" });
  }

  const caveats = raw.caveats ?? [];
  if (!Array.isArray(caveats) || !caveats.every(isStr))
    return { ok: false, error: `"caveats" must be an array of strings` };

  const refs = [...citations.map((c) => c.ref), ...computations.map((k) => k.ref)];
  const duplicate = refs.find((r, i) => refs.indexOf(r) !== i);
  if (duplicate !== undefined) return { ok: false, error: `ref "${duplicate}" is used more than once` };

  return {
    ok: true,
    draft: {
      verdict: verdict as Verdict,
      headline: raw.headline.trim(),
      reasoning: raw.reasoning.trim(),
      citations,
      computations,
      caveats,
    },
  };
}
