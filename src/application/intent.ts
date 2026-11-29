/**
 * What a follow-up asks for: the model's classification (one JSON object, validated strictly by
 * hand like the draft) plus cheap heuristics that need no model and override it where the text
 * itself decides.
 */
import { extractNumbers, type MentionedNumber } from "../domain/spanish-numbers.js";
import { TURN_INTENTS, type TurnIntent } from "../domain/thread.js";

export interface Classification {
  readonly intent: TurnIntent;
  /**
   * The self-contained, positive claim to verify. Present for verify; for discuss only when the
   * message also states a checkable fact, so a heuristic that turns it into a verify has a claim.
   */
  readonly claim?: string;
  /** The message asks more than one thing; only one is answered. */
  readonly multiple?: boolean;
}

export type ParsedClassification =
  | { readonly ok: true; readonly value: Classification }
  | { readonly ok: false; readonly error: string };

export const MIN_VERIFY_CLAIM = 5;
export const MAX_VERIFY_CLAIM = 300;
const KEYS = new Set(["intent", "claim", "multiple"]);

const stripFences = (text: string): string =>
  (/^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/i.exec(text)?.[1] ?? text).trim();

/**
 * Strict schema: an object with exactly `intent` (one of the three), `claim` (a string; for verify,
 * 5 to 300 characters after trimming) and `multiple` (a boolean). Anything else is an error the
 * model is told about.
 */
export function parseClassification(text: string): ParsedClassification {
  let raw: unknown;
  try {
    raw = JSON.parse(stripFences(text));
  } catch {
    return { ok: false, error: "not valid JSON" };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return { ok: false, error: "the answer must be a JSON object" };
  const o = raw as Record<string, unknown>;
  const extra = Object.keys(o).filter((k) => !KEYS.has(k));
  if (extra.length > 0) return { ok: false, error: `unknown keys: ${extra.join(", ")}` };
  if (typeof o.intent !== "string" || !(TURN_INTENTS as readonly string[]).includes(o.intent))
    return { ok: false, error: `"intent" must be one of ${TURN_INTENTS.join(", ")}` };
  if (typeof o.claim !== "string") return { ok: false, error: `"claim" must be a string` };
  if (typeof o.multiple !== "boolean") return { ok: false, error: `"multiple" must be true or false` };
  const intent = o.intent as TurnIntent;
  const claim = o.claim.trim();
  const fits = claim.length >= MIN_VERIFY_CLAIM && claim.length <= MAX_VERIFY_CLAIM;
  if (intent === "verify" && !fits)
    return {
      ok: false,
      error: `with "verify", "claim" must have between ${MIN_VERIFY_CLAIM} and ${MAX_VERIFY_CLAIM} characters`,
    };
  return {
    ok: true,
    value: {
      intent,
      ...(intent !== "out_of_scope" && fits ? { claim } : {}),
      ...(o.multiple ? { multiple: true } : {}),
    },
  };
}

/** A hypothesis: "si el paro bajara…", "suponiendo que…", "¿y si…?". Reasoned about, never verified. */
const CONDITIONAL =
  /(?:^|[¿¡,;:]\s*|\by\s+)si\s|(?<!\p{L})(?:suponiendo|supongamos|imaginemos|imagina|en caso de que|en el caso de que)(?!\p{L})/iu;
/** A value judgement: what the data cannot settle and a verification would only call unverifiable. */
const JUDGEMENT =
  /(?<!\p{L})(?:se vive (?:mejor|peor)|vivimos (?:mejor|peor)|preocupante|alarmante|grave|terrible|bueno o malo|es (?:bueno|malo|justo|injusto|normal|mucho|poco|suficiente)|deber[ií]a|conviene|demasiado)(?!\p{L})/iu;
/** A figure of the data itself: a rate, an amount, a count of people. "Para 2 personas" is not one. */
const STATISTIC_AFTER = /^\s*(?:%|por ciento|puntos?\b|millones|mill[oó]n|mil\b|miles|euros?\b|€)/iu;

/** Figures of the message that look like statistics and match no verified figure of the thread. */
export function unverifiedStatistics(
  message: string,
  isVerified: (m: MentionedNumber) => boolean,
): MentionedNumber[] {
  return extractNumbers(message).filter(
    (m) => !m.bareYear && STATISTIC_AFTER.test(message.slice(m.end)) && !isVerified(m),
  );
}

export const isConditional = (message: string): boolean => CONDITIONAL.test(message);
export const isJudgement = (message: string): boolean => JUDGEMENT.test(message);

/**
 * The model decides; the text overrules it where it can tell for itself:
 * 1. a hypothesis ("si el paro bajara al 9 %…") is discussed, never verified: it states no fact;
 * 2. a statistic the thread has not verified ("el paro juvenil es del 40 %") is verified, with the
 *    model's positive claim (from its verify or discuss answer) or the reader's words made positive;
 * 3. a value judgement with no such statistic ("¿es cierto que se vive peor?", "¿es preocupante?")
 *    is discussed: a verification could only call it unverifiable.
 * Without a valid model answer, the same rules apply and the rest is discussed.
 */
export function decideIntent(
  message: string,
  model: Classification | undefined,
  isVerified: (m: MentionedNumber) => boolean,
): Classification {
  const multiple = model?.multiple ? { multiple: true } : {};
  if (isConditional(message)) return { intent: "discuss", ...multiple };
  if (unverifiedStatistics(message, isVerified).length > 0 && model?.intent !== "out_of_scope")
    return { intent: "verify", claim: positive(model?.claim ?? claimFrom(message)), ...multiple };
  if (isJudgement(message)) return { intent: "discuss", ...multiple };
  if (model?.intent === "verify") return { ...model, claim: positive(model.claim ?? claimFrom(message)) };
  if (model) return { intent: model.intent, ...multiple };
  return { intent: "discuss" };
}

/** A negated question asks about the positive claim: "No es verdad que X" is checked as X. */
export function positive(claim: string): string {
  const text = claim.replace(/^\s*no\s+es\s+(?:verdad|cierto)\s+que\s+/iu, "").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The reader's own words as a positive claim: question marks dropped, a request to check or a
 * negated question ("¿No es verdad que X?") reduced to X, a trailing judgement ("…, y eso es
 * terrible") cut off, the length capped.
 */
export function claimFrom(message: string): string {
  const text = message
    .replace(/[¿?¡!]/g, "")
    .replace(/^\s*(?:comprueba|verifica|contrasta)(?:\s+(?:si|que))?\s+/iu, "")
    .replace(/^\s*(?:no\s+)?es\s+(?:verdad|cierto|falso)\s+que\s+/iu, "")
    .replace(/,?\s+y\s+(?:eso|esto)\s+es\s+[\p{L}\s]+$/iu, "")
    .trim();
  const capped = text.length > MAX_VERIFY_CLAIM ? text.slice(0, MAX_VERIFY_CLAIM).trim() : text;
  return capped.charAt(0).toUpperCase() + capped.slice(1);
}
