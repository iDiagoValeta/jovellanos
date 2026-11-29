/**
 * Extraction of the figures a Spanish text mentions ("10,18", "1.234.567", "3,5 millones",
 * "25 %", "-3,2", "un millón"). It fails closed: a numeral it cannot read is returned with no
 * readings so the notary treats it as ungrounded. Only explicit exemptions are skipped: years
 * (with year context), period labels, ordinals, dates, series codes, [c1]/[k1] references, age
 * bands, durations ("12 meses") and "base 100".
 *
 * Not covered (documented in docs/architecture.md): number words other than the ones in
 * WORDS, fractions ("un tercio"), verbs of proportion ("se duplicó"), percent vs points.
 */

export interface ParsedNumber {
  readonly value: number;
  /** Digits after the decimal separator as written, to derive the rounding tolerance. */
  readonly decimals: number;
}

export interface MentionedNumber {
  /** The text as written, for messages. */
  readonly raw: string;
  /** Empty when the numeral cannot be read (e.g. "1,234,567"): the notary then objects. */
  readonly readings: readonly ParsedNumber[];
  /** 1, 1e3 (mil, miles), 1e6 (millones, M) or 1e9 (mil millones) from the words that follow. */
  readonly multiplier: number;
  /** An explicit minus sign: the figure must then match a negative value. */
  readonly negative: boolean;
  /**
   * A 4-digit integer in 1900-2100 with nothing quantity-like next to it but no year context
   * either ("Nacimientos 2025"): the notary may ground it with the year of a cited period.
   */
  readonly bareYear?: boolean;
  /**
   * The text presents the figure as a change in this direction ("subió 0,31", "una caída de
   * 0,31"): the notary then rejects a change of the opposite sign as its grounding.
   */
  readonly direction?: "up" | "down";
  /** Where the mention starts and ends in the text (offsets), for checks that look around it. */
  readonly start: number;
  readonly end: number;
}

const MONTHS =
  "enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre";
const DURATION_UNITS = "años?|meses|mes|trimestres?|semestres?|semanas?|d[ií]as?";

/** Blanked (replaced by spaces, keeping offsets) before looking for figures. */
const NOISE: readonly RegExp[] = [
  /\[[ck]\d+\]/gi, // [c1], [k2]
  /\b[A-Z]{2,}\d+\b/g, // series codes such as EPA452434
  /\b\d{4}-\d{2}-\d{2}\b/g, // ISO dates
  /\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, // 15/10/2026
  new RegExp(`\\b\\d{1,2}(?=\\s+de\\s+(?:${MONTHS})\\b)`, "gi"), // the 15 of "15 de octubre"
  /\b\d{4}(?:T[1-4]|M\d{1,2}|S[12])\b/g, // 2026T3, 2026M10 (no space, upper case)
  /\bT[1-4]\b/g, // T3
  /\b\d+\.?(?:[ºª°]|er\b)/gi, // ordinals: 3º, 3.º, 1.er, 1er
  /\bbase\s+\d+(?:\s*=\s*\d+)?/gi, // base 100, base 2021 = 100
  new RegExp(`\\b\\d{1,3}\\s*(?:a|y|-|–|al)\\s*\\d{1,3}\\s+(?:${DURATION_UNITS})\\b`, "gi"), // 16 a 64 años
  new RegExp(`\\b\\d{1,3}\\s+y\\s+m[aá]s\\s+(?:${DURATION_UNITS})\\b`, "gi"), // 65 y más años
];

const NUMERAL = /(?<![\w.,])\d+(?:[.,]\d+)*/g;

const WORDS: Readonly<Record<string, number>> = {
  un: 1,
  una: 1,
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
  siete: 7,
  ocho: 8,
  nueve: 9,
  diez: 10,
  once: 11,
  doce: 12,
  quince: 15,
  veinte: 20,
};
const WORD_QUANTITY = new RegExp(
  `(?<!\\p{L})(?<!\\d\\s*)(?<!mil\\s+)(?:medio\\s+mill[oó]n|(?:(${Object.keys(WORDS).join("|")})\\s+)?(mil\\s+millones|millones|mill[oó]n|mil))(?![\\p{L}])`,
  "giu",
);
/** "la mitad", "el doble", "el triple" as ratio or percent readings. */
const PROPORTIONS: readonly (readonly [RegExp, readonly number[]])[] = [
  [/\bmitad\b/giu, [0.5, 50]],
  [/\bdoble\b/giu, [2, 100]],
  [/\btriple\b/giu, [3, 200]],
];

const MULTIPLIERS: readonly (readonly [RegExp, number])[] = [
  [/^\s*(?:mil\s+millones|miles\s+de\s+millones)(?![\p{L}])/iu, 1e9],
  [/^\s*(?:millones|mill[oó]n)(?![\p{L}])/iu, 1e6],
  [/^(?:M)(?![\p{L}])/u, 1e6], // glued "3,5M"
  [/^\s*(?:miles|mil)(?![\p{L}])/iu, 1e3],
];
const DURATION_AFTER = new RegExp(
  `^\\s*(?:(?:[uú]ltimos|primeros|pr[oó]ximos|siguientes)\\s+)?(?:${DURATION_UNITS})(?![\\p{L}])`,
  "iu",
);
const UNIT_AFTER_YEAR = /^\s*(?:%|€|euros?\b|personas|habitantes|puntos|millones|mil\b|miles)/iu;
const YEAR_CONTEXT = new RegExp(
  `(?:(?:^|[.!?:]\\s+)|[(\\[]\\s*|\\b(?:en|desde|hasta|durante|entre|a[ñn]o|a[ñn]os|hacia|tras|antes\\s+de|a\\s+partir\\s+de|ejercicio|cierre)\\s+(?:el\\s+|del\\s+)?|\\b(?:${MONTHS}|trimestre|semestre|a[ñn]o)\\s+de\\s+)$`,
  "iu",
);
/** A rise or fall word, then at most five plain words, right before the figure. */
const RISE =
  "sub(?:e|en|i[oó]|ieron|ido|ida|idas)|aument\\p{L}*|crec\\p{L}*|increment\\p{L}*|repunt\\p{L}*|gan(?:a|an|[oó]|aron|ado)|elev(?:[oó]|aron|aci[oó]n)";
const FALL =
  // "bajo" is left out: in this prose it is the preposition ("bajo el 10 %"), not the verb.
  "baj(?:a|an|ó|aron|ado|ada|adas)|ca(?:e|en|y[oó]|yeron|[ií]do|[ií]da|[ií]das)|desc(?:en|ien)\\p{L}*|dismin\\p{L}*|reduj\\p{L}*|reduc\\p{L}*|retroce\\p{L}*|p[eé]rd\\p{L}*|pierd\\p{L}*|recort\\p{L}*|merm\\p{L}*|contraj\\p{L}*|contrac\\p{L}*|decrec\\p{L}*";
const directionBefore = (words: string) =>
  new RegExp(`(?<![\\p{L}])(?:${words})((?:\\s+\\p{L}+){0,5})\\s+$`, "iu");
const RISE_BEFORE = directionBefore(RISE);
const FALL_BEFORE = directionBefore(FALL);
/** "crecimiento negativo de 0,31": the words in between already give the sign. */
const SIGN_WORD = /negativ|positiv/iu;

function directionOf(before: string): "up" | "down" | undefined {
  for (const [re, direction] of [
    [RISE_BEFORE, "up"],
    [FALL_BEFORE, "down"],
  ] as const) {
    const m = re.exec(before);
    if (m && !SIGN_WORD.test(m[1] ?? "")) return direction;
  }
  return undefined;
}

const YEAR_JOINER = /^\s*(?:y|a|e|al|-|–|—|\/|,)\s*$/iu;

function reading(numeral: string, decimalSep: string): ParsedNumber {
  const [int = "", fraction] = numeral.split(decimalSep);
  return {
    value: Number(fraction === undefined ? int : `${int}.${fraction}`),
    decimals: fraction === undefined ? 0 : fraction.length,
  };
}

/**
 * Interprets one numeral with Spanish conventions: comma is decimal, a dot followed by exactly
 * three digits is a thousands separator ("3.500" is 3500), otherwise a dot is decimal ("10.18").
 * Returns no readings when it is unreadable ("1,234,567", "1.2.3").
 */
export function parseSpanishNumber(numeral: string): readonly ParsedNumber[] {
  const hasDot = numeral.includes(".");
  const hasComma = numeral.includes(",");
  if (hasDot && hasComma) {
    const decimalSep = numeral.lastIndexOf(",") > numeral.lastIndexOf(".") ? "," : ".";
    const thousandsSep = decimalSep === "," ? "." : ",";
    const groups = numeral.split(decimalSep)[0]?.split(thousandsSep) ?? [];
    const valid = groups.slice(1).every((g) => g.length === 3) && numeral.split(decimalSep).length === 2;
    return valid ? [reading(numeral.split(thousandsSep).join(""), decimalSep)] : [];
  }
  if (hasComma) return numeral.split(",").length === 2 ? [reading(numeral, ",")] : [];
  if (hasDot) {
    if (/^[1-9]\d{0,2}(?:\.\d{3})+$/.test(numeral)) {
      return [{ value: Number(numeral.split(".").join("")), decimals: 0 }];
    }
    return numeral.split(".").length === 2 ? [reading(numeral, ".")] : [];
  }
  return [{ value: Number(numeral), decimals: 0 }];
}

function blank(text: string, regexes: readonly RegExp[]): string {
  let out = text;
  for (const re of regexes) out = out.replace(re, (m) => " ".repeat(m.length));
  return out;
}

export function extractNumbers(text: string): MentionedNumber[] {
  const found: MentionedNumber[] = [];
  let cleaned = blank(text, NOISE);

  // Number words first ("un millón", "dos mil millones", "mitad"), so digits never double count.
  cleaned = cleaned.replace(
    WORD_QUANTITY,
    (match, word: string | undefined, unit: string | undefined, at: number) => {
      const lower = match.toLowerCase();
      const where = { start: at, end: at + match.length };
      if (lower.startsWith("medio"))
        found.push({
          raw: match,
          readings: [{ value: 0.5, decimals: 1 }],
          multiplier: 1e6,
          negative: false,
          ...where,
        });
      else if (unit) {
        const u = unit.toLowerCase();
        const multiplier = u.startsWith("mil ") ? 1e9 : u.startsWith("mill") ? 1e6 : 1e3;
        const value = word ? (WORDS[word.toLowerCase()] ?? 1) : 1;
        // A bare "millones" has no figure to check.
        if (word || !u.startsWith("millones"))
          found.push({
            raw: match,
            readings: [{ value, decimals: 0 }],
            multiplier,
            negative: false,
            ...where,
          });
      }
      return " ".repeat(match.length);
    },
  );
  for (const [re, values] of PROPORTIONS) {
    cleaned = cleaned.replace(re, (match: string, at: number) => {
      found.push({
        raw: match,
        readings: values.map((value) => ({ value, decimals: 1 })),
        multiplier: 1,
        negative: false,
        start: at,
        end: at + match.length,
      });
      return " ".repeat(match.length);
    });
  }

  let lastYear: { end: number } | undefined;
  for (const match of cleaned.matchAll(NUMERAL)) {
    const raw = match[0];
    const start = match.index ?? 0;
    const end = start + raw.length;
    const rest = cleaned.slice(end);
    const before = cleaned.slice(0, start);

    if (DURATION_AFTER.test(rest)) continue; // "12 meses", "25 años", "45años"

    const multiplier = MULTIPLIERS.find(([re]) => re.test(rest))?.[1] ?? 1;
    const glued = /^\p{L}/u.test(rest);

    // A 4-digit integer 1900-2100 is a year only with year context and no quantity next to it.
    if (/^\d{4}$/.test(raw) && Number(raw) >= 1900 && Number(raw) <= 2100 && !glued && multiplier === 1) {
      const afterPrevYear = lastYear && YEAR_JOINER.test(cleaned.slice(lastYear.end, start));
      if ((afterPrevYear || YEAR_CONTEXT.test(before)) && !UNIT_AFTER_YEAR.test(rest)) {
        lastYear = { end };
        continue;
      }
    }

    // "-3,2" is negative; "2019-2026" and "ex-3" are not.
    const negative = /(?:^|[\s(])[-−–]$/.test(before);
    const bareYear =
      /^\d{4}$/.test(raw) &&
      Number(raw) >= 1900 &&
      Number(raw) <= 2100 &&
      !glued &&
      multiplier === 1 &&
      !negative &&
      !UNIT_AFTER_YEAR.test(rest);
    const direction = negative ? undefined : directionOf(before);
    found.push({
      raw: negative ? `-${raw}` : raw,
      readings: parseSpanishNumber(raw),
      multiplier,
      negative,
      ...(bareYear ? { bareYear } : {}),
      ...(direction ? { direction } : {}),
      start,
      end,
    });
  }
  return found;
}

/** Scale words INE uses on values ("Miles", "Millones") as a multiplier of the stored value. */
export function scaleMultiplier(scale: string): number {
  const s = scale.trim().toLowerCase();
  if (s === "miles") return 1e3;
  if (s === "millones") return 1e6;
  if (s === "miles de millones" || s === "mil millones") return 1e9;
  return 1;
}

/** Spanish rendering of a number: decimal comma, no grouping, as INE shows it ("10,18"). */
export function formatSpanish(value: number): string {
  return String(value).replace(".", ",");
}
