/**
 * Checks of the verdict prose the evaluation reports. Word boundaries are Unicode letters: `\b` is
 * ASCII-only in JavaScript, so it split "venía" after "ven" and flagged it as the voseo "vení".
 */

const word = (alternatives: string): RegExp => new RegExp(`(?<!\\p{L})(?:${alternatives})(?!\\p{L})`, "iu");

/** Voseo forms a model might slip into; the project writes peninsular Spanish with tuteo. */
// Accented voseo forms only: "mira", "busca" or "considera" are ordinary third-person verbs.
const VOSEO = word(
  "tenés|podés|sabés|querés|decís|hacés|mirá|andá|vení|pensás|necesitás|buscás|comparás|considerás|sos|fijate|acordate|vos",
);

/** English words that must never reach the Spanish prose (the model leaks them from the prompts). */
const ENGLISH = word("claim|claims|draft|notary|series code|ledger");

/** The voseo form the prose uses, or undefined. */
export const voseoIn = (prose: string): string | undefined => VOSEO.exec(prose)?.[0];

/** The English word the prose uses, or undefined. */
export const englishIn = (prose: string): string | undefined => ENGLISH.exec(prose)?.[0];
