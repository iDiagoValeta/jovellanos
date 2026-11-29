/**
 * Numeric grounding of a discuss reply. It is stricter than the notary's grounding of a dictamen,
 * because a discuss reply only restates what the thread already verified:
 * 1. every figure carries its reference right after it ("10,18 % [c1]", nothing but words between)
 *    and matches THAT reference's value within the rounding it shows, with the notary's own matching
 *    (`matches`: Spanish formats, INE scale, sign and rise/fall direction);
 * 2. a figure written next to "euros" or "%" must come from a reference with that unit;
 * 3. quantities spelled in words ("veinticinco por ciento", "uno de cada cuatro", "dos millones y
 *    medio", "un tercio") are never accepted: a verified figure is written in digits with its reference;
 * 4. every year it names, with or without "en"/"desde", is the year of a verified period.
 * A rate's denominator ("por cada mil defunciones", "por 100.000 habitantes") is part of a unit, not
 * a quantity, but only when a verified figure of the thread is published in that unit; then it is
 * neither a figure nor a quantity in words. Figures of the claims or of the reader's message are not
 * verified figures. The notary itself is untouched: this module only reuses its matching.
 * A figure-free reply (the fallback when a reply with figures cannot be grounded) must also hold no
 * number at all: no digits, no number word, no vague quantity ("miles", "la mitad"); verified years
 * are allowed.
 */
import { CHANGE_KINDS, matches, type Target } from "./notary.js";
import { extractNumbers, type MentionedNumber, scaleMultiplier } from "./spanish-numbers.js";
import type { ThreadCalculation, ThreadFigures, ThreadSource } from "./thread.js";

export type GroundingReason =
  | "no_reference"
  | "wrong_reference"
  | "wrong_unit"
  | "spelled_quantity"
  | "unverified_year"
  | "figure_in_figure_free";

export interface GroundingProblem {
  /** The text at fault, as written. */
  readonly raw: string;
  readonly reason: GroundingReason;
  /** The reference it was checked against, for wrong_reference and wrong_unit. */
  readonly ref?: string;
  /** For no_reference and wrong_reference: the verified figure it equals, if one does (repair hint only). */
  readonly equals?: string;
}

export interface ThreadGrounding {
  /** Every reason a text fails; empty when it is grounded. */
  problems(text: string): GroundingProblem[];
  /** Every reason a text that must state no figure fails: the problems above plus any number in it. */
  figureFreeProblems(text: string): GroundingProblem[];
  isGrounded(text: string): boolean;
  /** True when this mention (of a reader's message) equals some verified figure of the thread. */
  isVerifiedFigure(mention: MentionedNumber): boolean;
}

const REF = /\[([ck]\d+)\]/giu;
/** A run of references right where a figure's reference must be: "[c1]", "[c1] [c2]", "[c1], [k1]". */
const REF_RUN = /^\s*((?:\[[ck]\d+\](?:\s*,?\s*)?)+)/iu;
/** The end of a sentence: a stop followed by space or the end of the text. */
const SENTENCE_END = /[.!?…;](?=\s|$)|\n/u;
/** How far after a figure its reference may stand ("10,18 % en el tercer trimestre de 2026 [c1]"). */
const REF_REACH = 90;
const YEAR = /(?<![\d.,])(?:19|20)\d{2}(?![\d]|[.,]\d)/gu;
const CODES = /\b[A-Z]{2,}\d+\b/g;
const EUROS_AFTER = /^\s*(?:(?:mil\s+)?mill[oó]n(?:es)?\s+de\s+|mil\s+|miles\s+de\s+)?(?:euros?\b|€)/iu;
const PERCENT_AFTER = /^\s*%/u;
const RATE_UNIT = /^(?:tasas?|porcentajes?|%|tanto por ciento)$/iu;

const CARDINAL =
  "un|una|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|trece|catorce|quince|dieci\\p{L}+|veinte|veinti\\p{L}+|treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa|cien|ciento|\\p{L}+cient[oa]s|mil|mill[oó]n|millones";
const QUANTITY_NOUN =
  "puntos?|%|millones|mill[oó]n|mil|miles|euros?|personas|parados|ocupados|habitantes|nacimientos|defunciones|veces|j[oó]venes|trabajadores|hogares";
/** Quantities written in words. Counts of things ("dos indicadores", "hace diez años") are not caught. */
const SPELLED: readonly RegExp[] = [
  /(?<!\p{L})por\s*ciento(?!\p{L})/giu,
  /(?<!\p{L})de\s+cada(?!\p{L})/giu,
  /(?<!\p{L})(?:y|e)\s+medio(?!\p{L})/giu,
  /(?<!\p{L})(?:medio|media)\s+(?:mill[oó]n|docena|punto)(?!\p{L})/giu,
  /(?<!\p{L})(?:un|una|dos|tres|cuatro)\s+(?:tercio|cuarto|quinto|sexto|d[eé]cimo)s?(?!\p{L})/giu,
  /(?<!\p{L})(?:tercera|cuarta|quinta)\s+parte(?!\p{L})/giu,
  new RegExp(
    `(?<!\\p{L})(?<!\\d[\\d.,]*\\s*(?:mil\\s+)?)(?:${CARDINAL})(?:\\s+y\\s+(?:${CARDINAL}))?\\s+(?:\\p{L}+\\s+)?(?:${QUANTITY_NOUN})(?!\\p{L})`,
    "giu",
  ),
];

/**
 * A rate's denominator: "por mil habitantes", "por cada 1.000 defunciones", "por cada 100.000
 * habitantes". Per hundred is left out: that is a percentage, written with "%".
 */
const DENOMINATOR =
  /(?<!\p{L})por\s+(?:cada\s+)?(cien\s+mil|100[.\s]?000|mil|1[.\s]?000)(?![\p{L}\d]|[.,]\d)/giu;
const denominatorOf = (word: string): number =>
  /^cien/iu.test(word) ? 100_000 : /^mil$/iu.test(word) ? 1000 : Number(word.replace(/[.\s]/gu, ""));
/** Quantities a figure-free reply must not hold even though no rule above reads them as figures. */
const VAGUE_QUANTITY =
  /(?<!\p{L})(?:cero|miles|millares?|cientos|centenares?|decenas?|docenas?|cu[aá]druple|qu[ií]ntuple)(?!\p{L})/giu;

const blank = (text: string, re: RegExp): string => text.replace(re, (m) => " ".repeat(m.length));

export function groundInThread(figures: ThreadFigures): ThreadGrounding {
  const sources = new Map(figures.sources.map((s) => [s.ref, s]));
  const calculations = new Map(figures.calculations.map((k) => [k.ref, k]));
  const years = new Set<number>();
  for (const s of figures.sources)
    for (const y of s.observation.period.match(/(?<!\d)(?:19|20)\d{2}(?!\d)/g) ?? []) years.add(Number(y));
  // Denominators of the units INE publishes the verified figures in ("Nacidos por mil defunciones").
  const denominators = new Set<number>();
  for (const s of figures.sources)
    for (const d of `${s.observation.unit} ${s.observation.seriesName}`.matchAll(DENOMINATOR))
      denominators.add(denominatorOf(d[1] as string));
  /** The text with each denominator of a verified unit blanked: the same length, so positions hold. */
  const withoutUnits = (text: string): string =>
    text.replace(DENOMINATOR, (whole, word: string) =>
      denominators.has(denominatorOf(word)) ? " ".repeat(whole.length) : whole,
    );

  const sourceTargets = (s: ThreadSource): Target[] => {
    const { value, scale } = s.observation;
    return [
      { value, change: false },
      { value: value * scaleMultiplier(scale), change: false },
    ];
  };
  const calcTargets = (k: ThreadCalculation): Target[] => [
    { value: k.result, change: CHANGE_KINDS.includes(k.kind) },
  ];
  const targetsOf = (refs: readonly string[]): Target[] =>
    refs.flatMap((r) => {
      const s = sources.get(r);
      if (s) return sourceTargets(s);
      const k = calculations.get(r);
      return k ? calcTargets(k) : [];
    });
  const unitsOf = (ref: string): string[] => {
    const s = sources.get(ref);
    if (s) return [s.observation.unit.trim()];
    const k = calculations.get(ref);
    return k ? k.inputs.map((i) => sources.get(i)?.observation.unit.trim() ?? "") : [];
  };
  // A percent change or a ratio of amounts in euros is not itself in euros.
  const isEuro = (ref: string) =>
    !["percent_change", "ratio"].includes(calculations.get(ref)?.kind ?? "") &&
    unitsOf(ref).some((u) => /euro/iu.test(u));
  const isPercent = (ref: string) => {
    const k = calculations.get(ref);
    if (k?.kind === "percent_change") return true;
    const units = unitsOf(ref);
    return units.length > 0 && units.every((u) => RATE_UNIT.test(u));
  };

  /** The references standing right after a figure, before any other figure or the end of its sentence. */
  const referencesAfter = (text: string, m: MentionedNumber, next: number): string[] => {
    const { end } = m;
    const window = text.slice(end, Math.min(next, end + REF_REACH));
    const first = window.search(/\[[ck]\d+\]/iu);
    if (first < 0) return [];
    const stop = window.search(SENTENCE_END);
    if (stop >= 0 && stop < first) return [];
    const run = REF_RUN.exec(window.slice(first))?.[1] ?? "";
    return [...run.matchAll(REF)].map((r) => (r[1] as string).toLowerCase());
  };

  const allRefs = [...sources.keys(), ...calculations.keys()];
  /**
   * The verified figure a figure in digits is, written exactly as the digest lists it, so the repair
   * can name the reference it lacks. Exact only: a rounded figure ("10" for 10,18) gets no hint, so
   * the repair never invites a claim's threshold to borrow a reference.
   */
  const listed = (r: string): number[] => {
    const s = sources.get(r);
    if (s) return [s.observation.value, s.observation.value * scaleMultiplier(s.observation.scale)];
    const k = calculations.get(r);
    return k ? [Math.round(k.result * 100) / 100] : [];
  };
  const equalsOf = (m: MentionedNumber): { equals?: string } => {
    if (!/\d/u.test(m.raw)) return {};
    const written = m.readings.map((x) => x.value * m.multiplier);
    const ref = allRefs.find((r) =>
      listed(r).some((v) => written.some((w) => Math.abs(Math.abs(v) - w) < 1e-9)),
    );
    return ref ? { equals: ref } : {};
  };

  const problems = (written: string): GroundingProblem[] => {
    const out: GroundingProblem[] = [];
    const text = withoutUnits(written);
    const mentions = extractNumbers(text).sort((a, b) => a.start - b.start);
    const figureStarts = new Set<number>();
    mentions.forEach((m, i) => {
      // A bare year ("Nacimientos 2024") is a year, checked below with the others.
      if (m.bareYear) return;
      figureStarts.add(m.start);
      const next = mentions.slice(i + 1).find((x) => !x.bareYear)?.start ?? text.length;
      const refs = referencesAfter(text, m, next);
      if (refs.length === 0) {
        out.push({ raw: m.raw, reason: "no_reference", ...equalsOf(m) });
        return;
      }
      if (!matches(m, targetsOf(refs))) {
        out.push({ raw: m.raw, reason: "wrong_reference", ref: refs.join(" "), ...equalsOf(m) });
        return;
      }
      const rest = text.slice(m.end);
      if (EUROS_AFTER.test(rest) && !refs.some(isEuro))
        out.push({ raw: m.raw, reason: "wrong_unit", ref: refs.join(" ") });
      else if (PERCENT_AFTER.test(rest) && !refs.some(isPercent))
        out.push({ raw: m.raw, reason: "wrong_unit", ref: refs.join(" ") });
    });
    for (const re of SPELLED)
      for (const s of text.matchAll(re)) out.push({ raw: s[0], reason: "spelled_quantity" });
    const plain = blank(blank(text, REF), CODES);
    for (const y of plain.matchAll(YEAR)) {
      if (figureStarts.has(y.index)) continue;
      if (!years.has(Number(y[0]))) out.push({ raw: y[0], reason: "unverified_year" });
    }
    return out;
  };

  /** Any number at all, even one a reference would ground: a figure-free reply writes none. */
  const figureFreeProblems = (written: string): GroundingProblem[] => {
    const out = problems(written);
    const text = withoutUnits(written);
    for (const m of extractNumbers(text))
      if (!m.bareYear && !out.some((p) => p.raw === m.raw))
        out.push({ raw: m.raw, reason: "figure_in_figure_free" });
    for (const v of text.matchAll(VAGUE_QUANTITY)) out.push({ raw: v[0], reason: "figure_in_figure_free" });
    return out;
  };

  const all = targetsOf(allRefs);
  return {
    problems,
    figureFreeProblems,
    isGrounded: (text) => problems(text).length === 0,
    isVerifiedFigure: (m) => matches(m, all),
  };
}

/** One line per problem, in English, for the repair prompt: what is wrong and how to fix it. */
export function describeProblem(p: GroundingProblem): string {
  const fix = p.equals
    ? `it is the value of [${p.equals}]: write [${p.equals}] right after it, before any other number and in the same sentence`
    : "it is not a verified figure: remove it";
  switch (p.reason) {
    case "no_reference":
      return `"${p.raw}" has no reference right after it; ${fix}`;
    case "wrong_reference":
      return `"${p.raw}" is not the value of [${p.ref}]; ${fix}`;
    case "wrong_unit":
      return `"${p.raw}" is written with a unit that [${p.ref}] does not have; write the unit that figure is listed with`;
    case "spelled_quantity":
      return `"${p.raw}" states a quantity in words; write a listed figure in digits with its reference, or say it without a quantity`;
    case "unverified_year":
      return `${p.raw} is not the year of any verified figure; remove it`;
    case "figure_in_figure_free":
      return `"${p.raw}" is a number; this answer must contain none`;
  }
}
