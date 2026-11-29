/**
 * The notary: deterministic checks that keep a figure from reaching the reader unless it traces
 * to an INE observation. Pure: the application fetches the ledger observations and hands them in.
 */
import { compute } from "./computations.js";
import type { Computation, ComputationKind, NotaryObjection, Observation, Verdict } from "./dictamen.js";
import type { CaseFile, DraftDictamen } from "./draft.js";
import { extractNumbers, formatSpanish, type MentionedNumber, scaleMultiplier } from "./spanish-numbers.js";

export interface NotaryInput {
  /** The claim as the user wrote it: figures quoted from it are not asserted, so they are grounded. */
  readonly claim?: string;
  readonly draft: DraftDictamen;
  readonly caseFile: CaseFile;
  /** Observation re-fetched from the raw INE API per citation ref; null when INE has none. */
  readonly ledger: ReadonlyMap<string, Observation | null>;
}

export interface NotaryReport {
  readonly objections: readonly NotaryObjection[];
  /** Every computation that could be recomputed, with the exact result in place of the model's. */
  readonly computations: readonly Computation[];
  /** True when every figure in `text` is a citation value, computation result or claim figure. */
  readonly isGrounded: (text: string) => boolean;
}

/** Relative tolerance for "the same value": absorbs float noise only, never a real difference. */
const RELATIVE_EPSILON = 1e-9;

export function closeEnough(a: number, b: number): boolean {
  return Math.abs(a - b) <= RELATIVE_EPSILON * Math.max(Math.abs(a), Math.abs(b));
}

/** Decimals shown by a number as JavaScript prints it: 4.5 -> 1, 10 -> 0. */
export function shownDecimals(n: number): number {
  const s = String(n);
  const exp = /e(-?\d+)$/.exec(s);
  const mantissa = s.replace(/e.*$/, "");
  const frac = mantissa.includes(".") ? mantissa.length - mantissa.indexOf(".") - 1 : 0;
  return Math.max(0, frac - (exp ? Number(exp[1]) : 0));
}

const VERDICTS_NEEDING_CITATIONS: readonly Verdict[] = ["justified", "unjustified", "misleading"];

const normalisePeriod = (p: string): string => p.replace(/\s+/g, "").toUpperCase();

interface Operand {
  readonly value: number;
  readonly scale: string;
  /** Unknown ("") when neither the ledger nor the case file has the observation. */
  readonly unit: string;
  /** Series and period the ledger confirmed; absent when the ledger did not vouch for the citation. */
  readonly seriesCode?: string;
  readonly period?: string;
}

/**
 * Position in time of a standard INE period label: "2026T3", "2025M10", "2025S1", "2011". The
 * frequency tells comparable labels apart (a quarter is not compared with a month). Other labels
 * give undefined.
 */
export function periodOrder(period: string): { frequency: string; index: number } | undefined {
  const m = /^(\d{4})(?:([TMS])(\d{1,2}))?$/.exec(normalisePeriod(period));
  if (!m) return undefined;
  const year = Number(m[1]);
  if (!m[2]) return { frequency: "A", index: year };
  const n = Number(m[3]);
  const max = m[2] === "T" ? 4 : m[2] === "S" ? 2 : 12;
  return n >= 1 && n <= max ? { frequency: m[2], index: year * 12 + n } : undefined;
}

export function notarize({ claim = "", draft, caseFile, ledger }: NotaryInput): NotaryReport {
  const objections: NotaryObjection[] = [];

  if (VERDICTS_NEEDING_CITATIONS.includes(draft.verdict) && draft.citations.length === 0) {
    objections.push({
      code: "missing_citation",
      detail: `Verdict "${draft.verdict}" needs at least one citation.`,
    });
  }

  // Verified value, scale and unit per ref: the ledger's when it has the observation, else the draft's.
  const operands = new Map<string, Operand>();

  for (const c of draft.citations) {
    const label = `${c.seriesCode} ${c.period}`;
    if (!caseFile.hasSeries(c.seriesCode)) {
      objections.push({
        code: "unseen_series",
        ref: c.ref,
        detail: `Series ${c.seriesCode} never appeared in the INE results of this investigation. Cite only series the INE tools returned.`,
      });
    }
    let fetched = ledger.get(c.ref) ?? null;
    if (fetched === null) {
      objections.push({
        code: "not_found",
        ref: c.ref,
        detail: `The INE API has no observation for ${label}.`,
      });
    } else if (
      fetched.seriesCode !== c.seriesCode ||
      normalisePeriod(fetched.period) !== normalisePeriod(c.period)
    ) {
      // The ledger answered about another series or period: its value says nothing about the citation.
      objections.push({
        code: "not_found",
        ref: c.ref,
        detail: `Cited ${label} but the INE API returned ${fetched.seriesCode} ${fetched.period}.`,
      });
      fetched = null;
    } else if (!closeEnough(fetched.value, c.value)) {
      objections.push({
        code: "value_mismatch",
        ref: c.ref,
        detail: `Cited ${c.value} for ${label} but the INE API returns ${fetched.value}.`,
      });
    }
    const known = fetched ?? caseFile.find(c.seriesCode, c.period);
    operands.set(c.ref, {
      value: fetched?.value ?? c.value,
      scale: known?.scale ?? "",
      unit: known?.unit ?? "",
      ...(fetched ? { seriesCode: fetched.seriesCode, period: fetched.period } : {}),
    });
  }

  const computations: Computation[] = [];
  for (const k of draft.computations) {
    const inputs: Operand[] = [];
    let complete = true;
    for (const input of k.inputs) {
      const operand = operands.get(input);
      if (operand === undefined) {
        objections.push({
          code: "bad_arithmetic",
          ref: k.ref,
          detail: `Computation ${k.ref} uses unknown citation ${input}.`,
        });
        complete = false;
      } else inputs.push(operand);
    }
    if (!complete) continue;
    const known = inputs.filter((o) => o.unit !== "");
    if (known.some((o) => o.unit !== known[0]?.unit || o.scale !== known[0]?.scale)) {
      objections.push({
        code: "bad_arithmetic",
        ref: k.ref,
        detail: `Computation ${k.ref} mixes inputs with different unit or scale (${known.map((o) => `${o.unit}/${o.scale || "none"}`).join(", ")}).`,
      });
      continue;
    }
    // A change of one series over time runs from the earlier period to the later one. Reversed
    // inputs flip the sign, and a reversed change would let a fall word stand over a rise.
    const [first, second] = inputs;
    if (CHANGE_KINDS.includes(k.kind) && inputs.length === 2 && first && second) {
      const a = first.period === undefined ? undefined : periodOrder(first.period);
      const b = second.period === undefined ? undefined : periodOrder(second.period);
      if (
        first.seriesCode !== undefined &&
        first.seriesCode === second.seriesCode &&
        a &&
        b &&
        a.frequency === b.frequency &&
        a.index > b.index
      ) {
        objections.push({
          code: "bad_arithmetic",
          ref: k.ref,
          detail: `Computation ${k.ref} (${k.kind}) runs ${first.seriesCode} from ${first.period} back to ${second.period}: a change over time takes the earlier period first. If the sign then contradicts the wording, the wording or the verdict is wrong.`,
        });
      }
    }
    const exact = compute(
      k.kind,
      inputs.map((o) => o.value),
    );
    if (exact === null) {
      objections.push({
        code: "bad_arithmetic",
        ref: k.ref,
        detail: `Computation ${k.ref} (${k.kind} over ${k.inputs.length} inputs) is undefined for the cited values.`,
      });
      continue;
    }
    const tolerance = 0.5 * 10 ** -shownDecimals(k.result) + RELATIVE_EPSILON * Math.abs(exact);
    if (!Number.isFinite(k.result) || Math.abs(k.result - exact) > tolerance) {
      objections.push({
        code: "bad_arithmetic",
        ref: k.ref,
        detail: `Computation ${k.ref} (${k.kind}) states ${k.result} but the exact result is ${exact}.`,
      });
    }
    computations.push({ ...k, result: exact });
  }

  // Grounding targets: every figure the reader may legitimately see in the text.
  const targets: Target[] = [];
  const level = (value: number): Target => ({ value, change: false });
  for (const operand of operands.values()) {
    targets.push(level(operand.value), level(operand.value * scaleMultiplier(operand.scale)));
  }
  for (const k of [...draft.computations, ...computations]) {
    targets.push({ value: k.result, change: CHANGE_KINDS.includes(k.kind) });
  }
  // Figures of the claim are quoted, not asserted ("lejos del 5 % de la afirmación").
  for (const m of extractNumbers(claim)) {
    for (const { value } of m.readings) targets.push(level((m.negative ? -value : value) * m.multiplier));
  }

  // A bare year (no year context) is grounded when it is the year of a cited observation's period
  // ("Nacimientos 2025" next to a 2025 citation) or appears in the claim (already a target above).
  // Anything else stays checked exactly: "2000 euros" still needs a matching target.
  const citedYears = new Set<number>();
  for (const c of draft.citations) {
    // Only an observation that exists (ledger or case file) vouches for a year, never the model's label.
    const seen = ledger.get(c.ref) ?? caseFile.find(c.seriesCode, c.period);
    for (const y of seen?.period.match(/(?<!\d)(?:19|20)\d{2}(?!\d)/g) ?? []) citedYears.add(Number(y));
  }
  const grounded = (m: MentionedNumber): boolean =>
    matches(m, targets) || (m.bareYear === true && citedYears.has(Number(m.raw)));
  const isGrounded = (text: string): boolean => extractNumbers(text).every(grounded);

  // Every reader-facing string the model writes must be grounded, not just the headline.
  const texts: { where: string; text: string }[] = [
    { where: "headline", text: draft.headline },
    { where: "reasoning", text: draft.reasoning },
    ...draft.caveats.map((text, i) => ({ where: `caveats[${i}]`, text })),
    ...draft.citations.map((c) => ({ where: `note of ${c.ref}`, text: c.note })),
    ...draft.computations.map((k) => ({ where: `label of ${k.ref}`, text: k.label })),
  ];
  for (const { where, text } of texts) {
    for (const m of extractNumbers(text)) {
      if (!grounded(m)) {
        objections.push({
          code: "ungrounded_number",
          detail:
            m.direction && matches(undirected(m), targets)
              ? `The ${where} mentions "${m.raw}" as a ${m.direction === "up" ? "rise" : "fall"}, but the value it matches has the opposite sign: check the order of the computation inputs or the wording.`
              : `The ${where} mentions "${m.raw}${m.multiplier > 1 ? ` (x${m.multiplier})` : ""}", which matches no citation value or computation result.`,
        });
      }
    }
  }

  return { objections, computations, isGrounded };
}

/** The same mention without the direction its context gives it. */
function undirected({ direction: _, ...rest }: MentionedNumber): MentionedNumber {
  return rest;
}

/** A figure the reader may see; `change` marks a difference or percent change, whose sign is a direction. */
export interface Target {
  readonly value: number;
  readonly change: boolean;
}

export const CHANGE_KINDS: readonly ComputationKind[] = ["difference", "percent_change"];

/**
 * A mention is grounded when it matches a target within the rounding it shows. A scaled mention
 * ("3,5 millones") is compared scaled only; an explicit minus needs a negative target; an
 * unsigned mention may match the magnitude ("bajó un 3,2 %" for -3.2), unless the text gives it
 * a direction: a rise never matches a negative value, and a fall never matches a positive change.
 */
export function matches(m: MentionedNumber, targets: readonly Target[]): boolean {
  return m.readings.some(({ value, decimals }) => {
    const shown = (m.negative ? -value : value) * m.multiplier;
    const step = 0.5 * 10 ** -decimals * m.multiplier;
    return targets.some(({ value: t, change }) => {
      if (m.direction === "up" && t < 0) return false;
      if (m.direction === "down" && change && t > 0) return false;
      const target = m.negative ? t : Math.abs(t);
      return Math.abs(shown - target) <= step + RELATIVE_EPSILON * Math.abs(target);
    });
  });
}

/** Spanish "code, period = value" line the reader sees in the notary feed. */
export function describeObservation(seriesCode: string, period: string, value: number): string {
  return `${seriesCode}, ${period} = ${formatSpanish(value)}`;
}

/** A dictamen that still has objections after repair cannot keep a verdict that rests on them. */
export function settleVerdict(verdict: Verdict, objections: readonly NotaryObjection[]): Verdict {
  return objections.length > 0 ? "unverifiable" : verdict;
}
