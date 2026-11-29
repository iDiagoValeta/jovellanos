/**
 * Mutants of the notary: each one switches off a single check by rewriting the source text that
 * Vitest loads (see vitest.config.ts here), so production code is never touched. A mutant is
 * "killed" when at least one existing test fails; a survivor means a check nobody tests.
 */

export interface Mutant {
  readonly name: string;
  /** Production module the mutation applies to, relative to the repository root. */
  readonly file: string;
  readonly apply: (source: string) => string;
}

const NOTARY = "src/domain/notary.ts";
const VERIFY = "src/application/verify-claim.ts";
const NUMBERS = "src/domain/spanish-numbers.ts";
const THREAD = "src/domain/thread.ts";
const THREAD_GROUNDING = "src/domain/thread-grounding.ts";
const CONVERSE = "src/application/converse.ts";
const INTENT = "src/application/intent.ts";

/** Replaces exactly one occurrence; throws when the anchor is missing or ambiguous (a no-op mutant). */
function replaceOnce(source: string, find: string, replacement: string): string {
  const first = source.indexOf(find);
  if (first === -1) throw new Error(`mutation anchor not found: ${find}`);
  if (source.indexOf(find, first + 1) !== -1) throw new Error(`mutation anchor is ambiguous: ${find}`);
  return source.slice(0, first) + replacement + source.slice(first + find.length);
}

/** Turns the `objections.push({` that precedes `marker` into a no-op `void ({`, keeping the flow. */
function dropObjection(marker: string): (source: string) => string {
  return (source) => {
    const at = source.indexOf(marker);
    if (at === -1 || source.indexOf(marker, at + 1) !== -1) {
      throw new Error(`objection marker not found once: ${marker}`);
    }
    const push = source.lastIndexOf("objections.push({", at);
    if (push === -1) throw new Error(`no objections.push before: ${marker}`);
    return `${source.slice(0, push)}void ({${source.slice(push + "objections.push({".length)}`;
  };
}

const swap = (file: string, name: string, find: string, replacement: string): Mutant => ({
  name,
  file,
  apply: (s) => replaceOnce(s, find, replacement),
});

const drop = (name: string, marker: string): Mutant => ({
  name,
  file: NOTARY,
  apply: dropObjection(marker),
});

export const MUTANTS: readonly Mutant[] = [
  // Objections the notary raises.
  drop("no missing_citation objection", 'code: "missing_citation"'),
  drop("no unseen_series objection", 'code: "unseen_series"'),
  drop("no not_found objection (ledger has nothing)", "The INE API has no observation"),
  drop("no not_found objection (ledger answered another series or period)", "but the INE API returned"),
  drop("no value_mismatch objection", 'code: "value_mismatch"'),
  drop("no objection for an unknown computation input", "uses unknown citation"),
  drop("no objection for mixed unit or scale", "mixes inputs with different unit or scale"),
  drop("no objection for an undefined computation", "is undefined for the cited values"),
  drop(
    "no objection for a change computed back in time",
    "a change over time takes the earlier period first",
  ),
  drop("no objection for a wrong computation result", "but the exact result is"),
  drop("no ungrounded_number objection", 'code: "ungrounded_number"'),

  // What the checks compare.
  swap(NOTARY, "a foreign ledger answer still feeds the arithmetic", "      fetched = null;\n", ""),
  swap(
    NOTARY,
    "arithmetic uses the model's value instead of the ledger's",
    "value: fetched?.value ?? c.value,",
    "value: c.value,",
  ),
  swap(
    NOTARY,
    "published computation keeps the model's result, not the exact one",
    "computations.push({ ...k, result: exact });",
    "computations.push({ ...k });",
  ),
  swap(
    NOTARY,
    "period labels compared case-sensitively",
    'const normalisePeriod = (p: string): string => p.replace(/\\s+/g, "").toUpperCase();',
    'const normalisePeriod = (p: string): string => p.replace(/\\s+/g, "");',
  ),
  swap(
    NOTARY,
    "ledger tolerance of 10 percent",
    "const RELATIVE_EPSILON = 1e-9;",
    "const RELATIVE_EPSILON = 0.1;",
  ),
  swap(NOTARY, "ledger tolerance of zero", "const RELATIVE_EPSILON = 1e-9;", "const RELATIVE_EPSILON = 0;"),
  swap(
    NOTARY,
    "computation tolerance accepts any result",
    "const tolerance = 0.5 * 10 ** -shownDecimals(k.result) + RELATIVE_EPSILON * Math.abs(exact);",
    "const tolerance = Number.POSITIVE_INFINITY;",
  ),
  swap(
    NOTARY,
    "non-finite computation result accepted",
    "if (!Number.isFinite(k.result) || Math.abs(k.result - exact) > tolerance) {",
    "if (Math.abs(k.result - exact) > tolerance) {",
  ),

  // Which strings are checked.
  swap(NOTARY, "headline not checked", '    { where: "headline", text: draft.headline },\n', ""),
  swap(NOTARY, "reasoning not checked", '    { where: "reasoning", text: draft.reasoning },\n', ""),
  swap(
    NOTARY,
    "caveats not checked",
    "    ...draft.caveats.map((text, i) => ({ where: `caveats[${i}]`, text })),\n",
    "",
  ),
  swap(
    NOTARY,
    "citation notes not checked",
    "    ...draft.citations.map((c) => ({ where: `note of ${c.ref}`, text: c.note })),\n",
    "",
  ),
  swap(
    NOTARY,
    "computation labels not checked",
    "    ...draft.computations.map((k) => ({ where: `label of ${k.ref}`, text: k.label })),\n",
    "",
  ),

  // How a figure is grounded.
  swap(
    NOTARY,
    "figures of the claim never count",
    "for (const m of extractNumbers(claim)) {",
    "for (const m of [] as MentionedNumber[]) {",
  ),
  swap(
    NOTARY,
    "a rise may match a negative value",
    '      if (m.direction === "up" && t < 0) return false;\n',
    "",
  ),
  swap(
    NOTARY,
    "a fall may match a positive change",
    '      if (m.direction === "down" && change && t > 0) return false;\n',
    "",
  ),
  swap(
    NUMBERS,
    "the direction of a change is never read",
    "const direction = negative ? undefined : directionOf(before);",
    "const direction = undefined;",
  ),
  swap(
    NOTARY,
    "any bare year is grounded",
    "(m.bareYear === true && citedYears.has(Number(m.raw)))",
    "m.bareYear === true",
  ),
  swap(
    NOTARY,
    "the model's period label vouches for a year",
    "const seen = ledger.get(c.ref) ?? caseFile.find(c.seriesCode, c.period);",
    "const seen = { period: c.period };",
  ),
  swap(
    NOTARY,
    "mentions match within any distance",
    "const step = 0.5 * 10 ** -decimals * m.multiplier;",
    "const step = Number.POSITIVE_INFINITY;",
  ),
  swap(
    NOTARY,
    "an explicit minus matches a positive target",
    "const target = m.negative ? t : Math.abs(t);",
    "const target = Math.abs(t);",
  ),
  swap(
    NOTARY,
    "scale ignored on cited values",
    "targets.push(level(operand.value), level(operand.value * scaleMultiplier(operand.scale)));",
    "targets.push(level(operand.value), level(operand.value * 1000));",
  ),

  // What reaches the reader.
  swap(
    NOTARY,
    "objections do not downgrade the verdict",
    'return objections.length > 0 ? "unverifiable" : verdict;',
    "return verdict;",
  ),
  swap(
    VERIFY,
    "unverified citations also get a chart",
    "const series = isVerified(c) ? histories.get(c.observation.seriesCode) : undefined;",
    "const series = histories.get(c.observation.seriesCode);",
  ),
  swap(
    VERIFY,
    "a ledger answer about another observation is published",
    "if (entry && !answeredOther) {",
    "if (entry) {",
  ),
  swap(
    VERIFY,
    "a downgraded dictamen keeps the model's headline",
    "headline: downgraded ? DOWNGRADED_HEADLINE : draft.headline,",
    "headline: draft.headline,",
  ),
  swap(
    VERIFY,
    "a downgraded dictamen keeps the model's computations",
    "const computations = downgraded\n      ? []\n      : report.computations.filter((k) => k.inputs.every((input) => kept.has(input)));",
    "const computations = report.computations;",
  ),
  swap(
    VERIFY,
    "the notary is skipped after the repair round",
    "({ report, entries } = await this.notarise(id, claim, draft, caseFile, signal));\n      }\n    }\n\n    // 4. Cited",
    "}\n    }\n\n    // 4. Cited",
  ),

  // Conversation: a discuss reply may only write figures the thread already verified.
  swap(
    THREAD_GROUNDING,
    "a discuss figure needs no reference",
    'out.push({ raw: m.raw, reason: "no_reference", ...equalsOf(m) });\n        return;',
    "",
  ),
  swap(
    THREAD_GROUNDING,
    "a discuss figure may match any verified figure, not its own reference",
    "if (!matches(m, targetsOf(refs))) {",
    "if (!matches(m, all)) {",
  ),
  swap(
    THREAD_GROUNDING,
    "a reference after the end of the sentence counts",
    "    if (stop >= 0 && stop < first) return [];\n",
    "",
  ),
  swap(
    THREAD_GROUNDING,
    "a figure next to euros needs no euro reference",
    "if (EUROS_AFTER.test(rest) && !refs.some(isEuro))",
    "if (false)",
  ),
  swap(
    THREAD_GROUNDING,
    "a figure next to % needs no rate reference",
    "else if (PERCENT_AFTER.test(rest) && !refs.some(isPercent))",
    "else if (false)",
  ),
  swap(
    THREAD_GROUNDING,
    "quantities in words are accepted",
    'for (const s of text.matchAll(re)) out.push({ raw: s[0], reason: "spelled_quantity" });',
    "for (const s of text.matchAll(re)) void s;",
  ),
  swap(
    THREAD_GROUNDING,
    "any year is accepted",
    'if (!years.has(Number(y[0]))) out.push({ raw: y[0], reason: "unverified_year" });',
    "void years;",
  ),
  swap(
    THREAD_GROUNDING,
    "scale ignored on thread figures",
    "{ value: value * scaleMultiplier(scale), change: false }",
    "{ value: value * 1000, change: false }",
  ),
  swap(
    THREAD_GROUNDING,
    "a computation's sign is not a direction in a thread",
    "change: CHANGE_KINDS.includes(k.kind)",
    "change: false",
  ),
  swap(
    THREAD_GROUNDING,
    "any rate denominator is a unit, verified or not",
    "denominators.has(denominatorOf(word)) ?",
    "true ?",
  ),
  swap(
    THREAD_GROUNDING,
    "a figure-free reply may hold a figure its reference grounds",
    'out.push({ raw: m.raw, reason: "figure_in_figure_free" });',
    "void m;",
  ),
  swap(
    THREAD_GROUNDING,
    "a figure-free reply may hold a vague quantity",
    'for (const v of text.matchAll(VAGUE_QUANTITY)) out.push({ raw: v[0], reason: "figure_in_figure_free" });',
    "",
  ),
  swap(THREAD, "a downgraded dictamen's figures count as verified", "if (isDowngraded(d)) continue;", ""),
  swap(
    CONVERSE,
    "the discuss repair round is skipped",
    "if (problems.length > 0) {\n      messages.push",
    "if (false) {\n      messages.push",
  ),
  swap(
    CONVERSE,
    "a reply that still fails after the repair is published",
    'if (text === "" || problems.length > 0) {',
    'if (text === "") {',
  ),
  swap(
    CONVERSE,
    "the fixed refusal is skipped when the figure-free reply fails",
    "if (figureFree === undefined) return { reply: UNGROUNDED_REPLY, ...notices };\n      text = figureFree;",
    'text = figureFree ?? "";',
  ),
  swap(
    CONVERSE,
    "the figure-free reply is published without its check",
    'const ok = text !== "" && grounding.figureFreeProblems(text).length === 0;',
    'const ok = text !== "";',
  ),
  swap(
    CONVERSE,
    "the figure-free reply is checked like a reply with figures",
    'const ok = text !== "" && grounding.figureFreeProblems(text).length === 0;',
    'const ok = text !== "" && grounding.problems(text).length === 0;',
  ),
  swap(
    CONVERSE,
    "a downgraded dictamen reaches the discuss model",
    "const ruled = dictamenes.filter((d) => !isDowngraded(d));",
    "const ruled = dictamenes;",
  ),
  swap(
    INTENT,
    "a hypothesis may be verified",
    'if (isConditional(message)) return { intent: "discuss", ...multiple };',
    "",
  ),
  swap(
    INTENT,
    "a value judgement may be verified",
    'if (isJudgement(message)) return { intent: "discuss", ...multiple };',
    "",
  ),
  swap(
    INTENT,
    "an unverified statistic in the message does not force a verification",
    'if (unverifiedStatistics(message, isVerified).length > 0 && model?.intent !== "out_of_scope")',
    "if (false)",
  ),
  swap(
    INTENT,
    "a negated question is verified negated",
    'const text = claim.replace(/^\\s*no\\s+es\\s+(?:verdad|cierto)\\s+que\\s+/iu, "").trim();',
    "const text = claim.trim();",
  ),
];
