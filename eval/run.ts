/**
 * Live evaluation: runs every claim of a set through the real composition (DeepSeek + INE MCP +
 * raw INE ledger) and compares the verdict with the ground truth recorded with the claim.
 *
 *   pnpm eval                      the tuning set (eval/claims.json), one claim at a time
 *   pnpm eval --set holdout        the held-out set (eval/holdout.json): never tune on it
 *   pnpm eval --repeat 2           run every claim N times (spread between runs)
 *   pnpm eval --only a,b           selected claims (no report saved)
 *   pnpm eval --parallel 3         several runs at once, at most 5 (timings include contention)
 *   pnpm eval --max-usd 1          stop starting runs once the estimated spend passes this (default 3)
 *   pnpm eval --trace [DIR]        write each run's conversation (default eval/traces, git-ignored)
 *   pnpm eval --no-truth           skip re-checking the ground truth against the INE API
 *   pnpm eval --truth-only         only re-check the ground truth (no model calls, no cost)
 *
 * Costs real tokens: it needs a model endpoint (MODEL_* in .env, see .env.example) and network access. The key is never
 * printed. The headline metric is the exact match with the expected verdict.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ChatMessage, ModelTurn, ReasoningModel } from "../src/application/ports/index.js";
import type { VerifyClaim } from "../src/application/verify-claim.js";
import { build } from "../src/composition/build.js";
import { loadConfig } from "../src/composition/config.js";
import type { Dictamen, NotaryObjection, Verdict } from "../src/domain/dictamen.js";
import { englishIn, voseoIn } from "./prose.js";

interface Evidence {
  readonly seriesCode: string;
  readonly period: string;
  readonly date?: string;
  readonly value: number;
  readonly nameIncludes?: readonly string[];
}
interface EvalClaim {
  readonly id: string;
  readonly topic: string;
  readonly claim: string;
  readonly expected: Verdict;
  readonly acceptable?: readonly Verdict[];
  readonly rationale: string;
  readonly evidence: readonly Evidence[];
  /** Evidence indexes that must be the newest period INE publishes (the claim depends on "latest"). */
  readonly latest?: readonly number[];
  /** Truth of the claim from the evidence values `e[i]`; trusted repository input, evaluated as JS. */
  readonly predicate?: { readonly expr: string; readonly whenTrue: Verdict; readonly whenFalse: Verdict };
}

/** USD per million tokens, DeepSeek peak rates for deepseek-flash (api-docs.deepseek.com, 2026-11-28). */
const PRICE = { inputMiss: 0.3, inputHit: 0.006, output: 1.2 } as const;
const WATCHDOG_MS = 6 * 60_000;
/** The verdict label belongs to the UI, not to the headline. */
const VERDICT_LABEL = /\b(injustificada|no justificada|justificada|matizable|sin datos en el ine)\b/i;

interface Result {
  readonly claim: EvalClaim;
  readonly run: number;
  readonly got: Verdict | "error";
  readonly draftVerdict: Verdict | undefined;
  readonly correct: boolean;
  readonly exact: boolean;
  readonly objections: readonly NotaryObjection[];
  readonly repaired: boolean;
  readonly voseo: boolean;
  readonly english: boolean;
  /** The voseo form or English word found, for the report. */
  readonly voseoWord?: string;
  readonly englishWord?: string;
  readonly labelInHeadline: boolean;
  readonly steps: number;
  readonly durationMs: number;
  readonly inputTokens: number;
  readonly cachedTokens: number;
  readonly outputTokens: number;
  readonly dictamen: Dictamen | undefined;
  readonly error: string | undefined;
}

const argv = process.argv.slice(2);
const flag = (name: string): boolean => argv.includes(`--${name}`);
const option = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  const next = i >= 0 ? argv[i + 1] : undefined;
  return next !== undefined && !next.startsWith("--") ? next : undefined;
};

const setName = option("set") ?? "tuning";
if (setName !== "tuning" && setName !== "holdout") throw new Error(`--set must be tuning or holdout`);
const file = setName === "holdout" ? "./holdout.json" : "./claims.json";
const claimsFile = JSON.parse(readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8")) as {
  checkedAt: string;
  claims: EvalClaim[];
};

const only = option("only")
  ?.split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const claims = only ? claimsFile.claims.filter((c) => only.includes(c.id)) : claimsFile.claims;
if (only) {
  const missing = only.filter((id) => !claimsFile.claims.some((c) => c.id === id));
  if (missing.length > 0) throw new Error(`Unknown claim id(s): ${missing.join(", ")}`);
}
const parallel = Math.min(5, Math.max(1, Number(option("parallel") ?? 1) || 1));
const repeat = Math.min(5, Math.max(1, Number(option("repeat") ?? 1) || 1));
const maxUsd = Number(option("max-usd") ?? 3) || 3;
const traceDir = flag("trace")
  ? (option("trace") ?? fileURLToPath(new URL("./traces", import.meta.url)))
  : undefined;

const base = loadConfig(process.env);
// In memory: an evaluation must not write to the real database.
const config = { ...base, databasePath: undefined };

const cost = (r: { inputTokens: number; cachedTokens: number; outputTokens: number }): number =>
  ((r.inputTokens - r.cachedTokens) * PRICE.inputMiss +
    r.cachedTokens * PRICE.inputHit +
    r.outputTokens * PRICE.output) /
  1e6;

// ---------------------------------------------------------------------------
// Ground truth: plain fetch to the INE API, independent of the ledger under test.
// ---------------------------------------------------------------------------

interface RawPoint {
  readonly NombrePeriodo: string;
  readonly Valor: number | null;
}
interface RawSeries {
  readonly Nombre: string;
  readonly Data: readonly RawPoint[];
}

const norm = (t: string): string =>
  t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

async function fetchSeries(code: string): Promise<RawSeries> {
  const url = `${config.ineApiBaseUrl}/DATOS_SERIE/${encodeURIComponent(code)}?nult=100&det=2`;
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      if (res.ok) return (await res.json()) as RawSeries;
      last = new Error(`INE answered ${res.status} for ${code}`);
    } catch (e) {
      last = e;
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

/** Re-checks every claim against the live INE API; a stale expectation must not skew the score. */
async function checkTruth(list: readonly EvalClaim[]): Promise<string[]> {
  const cache = new Map<string, Promise<RawSeries>>();
  const series = (code: string): Promise<RawSeries> => {
    const known = cache.get(code);
    if (known) return known;
    const fresh = fetchSeries(code);
    cache.set(code, fresh);
    return fresh;
  };
  const problems: string[] = [];
  for (const c of list) {
    const values: number[] = [];
    for (const [i, e] of c.evidence.entries()) {
      let s: RawSeries;
      try {
        s = await series(e.seriesCode);
      } catch (err) {
        problems.push(`${c.id}: cannot fetch ${e.seriesCode} (${err instanceof Error ? err.message : err})`);
        values.push(Number.NaN);
        continue;
      }
      const point = s.Data.find((d) => norm(d.NombrePeriodo) === norm(e.period));
      if (!point || point.Valor === null) {
        problems.push(`${c.id}: INE has no ${e.seriesCode} ${e.period} any more`);
        values.push(Number.NaN);
        continue;
      }
      values.push(point.Valor);
      if (point.Valor !== e.value)
        problems.push(`${c.id}: ${e.seriesCode} ${e.period} is now ${point.Valor}, not ${e.value}`);
      for (const kw of e.nameIncludes ?? [])
        if (!norm(s.Nombre).includes(norm(kw)))
          problems.push(`${c.id}: series ${e.seriesCode} is named "${s.Nombre.trim()}", missing "${kw}"`);
      if (c.latest?.includes(i)) {
        const newest = s.Data.at(-1)?.NombrePeriodo ?? "";
        if (norm(newest) !== norm(e.period))
          problems.push(`${c.id}: ${e.seriesCode} now has ${newest}, newer than ${e.period}: "latest" moved`);
      }
    }
    if (c.predicate && values.every(Number.isFinite)) {
      const truth = Function("e", `"use strict"; return (${c.predicate.expr});`)(values) as boolean;
      const verdict = truth ? c.predicate.whenTrue : c.predicate.whenFalse;
      if (![c.expected, ...(c.acceptable ?? [])].includes(verdict))
        problems.push(`${c.id}: the evidence gives "${verdict}" but the expected verdict is "${c.expected}"`);
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// One run
// ---------------------------------------------------------------------------

let spentUsd = 0;
let aborted = false;

async function runOne(claim: EvalClaim, run: number): Promise<Result> {
  const usage = { inputTokens: 0, cachedTokens: 0, outputTokens: 0 };
  const exchanges: { messages: readonly ChatMessage[]; json: boolean; turn: ModelTurn }[] = [];
  const { verify } = build(config, {
    wrapModel: (model): ReasoningModel =>
      traceDir
        ? {
            name: model.name,
            complete: async (request) => {
              const turn = await model.complete(request);
              exchanges.push({ messages: [...request.messages], json: request.json === true, turn });
              return turn;
            },
          }
        : model,
    onUsage: (u) => {
      usage.inputTokens += u.inputTokens;
      usage.cachedTokens += u.cachedInputTokens;
      usage.outputTokens += u.outputTokens;
      spentUsd += cost({
        inputTokens: u.inputTokens,
        cachedTokens: u.cachedInputTokens,
        outputTokens: u.outputTokens,
      });
    },
  });
  const started = Date.now();
  const { id } = await verify.start(claim.claim);
  const drafts: Verdict[] = [];
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const outcome = await new Promise<{ dictamen?: Dictamen; error?: string }>((resolve) => {
    verify.subscribe(id, (event) => {
      if (event.type === "drafted") drafts.push(event.verdict);
      if (event.type === "final") resolve({ dictamen: event.dictamen });
      if (event.type === "error") resolve({ error: event.message });
    });
    // Above the use case's own 5-minute deadline: if that failed, end the run for real so it stops spending.
    watchdog = setTimeout(() => {
      (verify as VerifyClaim).abort(id);
      resolve({ error: "eval watchdog: no final event, run aborted" });
    }, WATCHDOG_MS);
  });
  clearTimeout(watchdog);
  if (traceDir) {
    mkdirSync(traceDir, { recursive: true });
    writeFileSync(
      `${traceDir}/${setName}-${claim.id}-${run}.json`,
      JSON.stringify(
        { claim: claim.claim, dictamen: outcome.dictamen, turns: exchanges.length, last: exchanges.at(-1) },
        null,
        1,
      ),
    );
  }
  const d = outcome.dictamen;
  const got: Verdict | "error" = d ? d.verdict : "error";
  const accepted = [claim.expected, ...(claim.acceptable ?? [])];
  const prose = d
    ? [d.headline, d.reasoning, ...d.caveats, ...d.citations.map((c) => c.note)].join("\n")
    : "";
  const voseoWord = voseoIn(prose);
  const englishWord = englishIn(prose);
  return {
    claim,
    run,
    got,
    draftVerdict: drafts[0],
    correct: got !== "error" && accepted.includes(got),
    exact: got === claim.expected,
    objections: d?.objections ?? [],
    repaired: drafts.length > 1,
    voseo: voseoWord !== undefined,
    english: englishWord !== undefined,
    ...(voseoWord !== undefined ? { voseoWord } : {}),
    ...(englishWord !== undefined ? { englishWord } : {}),
    labelInHeadline: d !== undefined && d.objections.length === 0 && VERDICT_LABEL.test(d.headline),
    steps: d?.trail.filter((s) => s.kind === "tool_call").length ?? 0,
    durationMs: d?.durationMs ?? Date.now() - started,
    ...usage,
    dictamen: d,
    error: outcome.error,
  };
}

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

const sec = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
const pct = (n: number, total: number): string =>
  total === 0 ? "n/a" : `${Math.round((100 * n) / total)} %`;
const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length === 0 ? 0 : s.length % 2 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
};
const tokens = (r: Result): number => r.inputTokens + r.outputTokens;

function printResult(r: Result): void {
  const ok = r.exact ? "EXACT" : r.correct ? "ACCEPT" : "FAIL  ";
  console.log(
    `${ok} ${r.claim.id.padEnd(30)} #${r.run} expected ${r.claim.expected.padEnd(12)} got ${r.got.padEnd(12)} ` +
      `steps ${String(r.steps).padStart(2)}  ${sec(r.durationMs).padStart(8)}  ${tokens(r)} tok  ` +
      `notary ${r.objections.length === 0 ? "clean" : `${r.objections.length} objection(s)`}${r.repaired ? " (repaired)" : ""}${r.voseo ? `  VOSEO «${r.voseoWord}»` : ""}${r.english ? `  ENGLISH «${r.englishWord}»` : ""}${r.labelInHeadline ? "  LABEL-IN-HEADLINE" : ""}`,
  );
  if (r.error) console.log(`      error: ${r.error}`);
  for (const o of r.objections) console.log(`      [${o.code}]${o.ref ? ` ${o.ref}` : ""} ${o.detail}`);
  if (!r.exact && r.dictamen) console.log(`      headline: ${r.dictamen.headline}`);
}

function summarise(results: readonly Result[]) {
  const n = results.length;
  const published = results.filter((r) => r.draftVerdict !== undefined && r.draftVerdict !== "unverifiable");
  const clean = (r: Result): boolean => r.dictamen !== undefined && r.objections.length === 0;
  const totals = results.reduce(
    (a, r) => ({
      input: a.input + r.inputTokens,
      cached: a.cached + r.cachedTokens,
      output: a.output + r.outputTokens,
    }),
    { input: 0, cached: 0, output: 0 },
  );
  const perRun = Array.from({ length: repeat }, (_, i) => {
    const mine = results.filter((r) => r.run === i + 1);
    return { exact: mine.filter((r) => r.exact).length, of: mine.length };
  });
  return {
    n,
    exact: results.filter((r) => r.exact).length,
    accepted: results.filter((r) => r.correct).length,
    clean: results.filter(clean).length,
    firstDraftClean: results.filter((r) => clean(r) && !r.repaired).length,
    publishedDrafts: published.length,
    publishedClean: published.filter(clean).length,
    voseo: results.filter((r) => r.voseo).length,
    english: results.filter((r) => r.english).length,
    labels: results.filter((r) => r.labelInHeadline).length,
    perRun,
    medianMs: median(results.map((r) => r.durationMs)),
    maxMs: Math.max(0, ...results.map((r) => r.durationMs)),
    medianSteps: median(results.map((r) => r.steps)),
    totals,
    usd: cost({ inputTokens: totals.input, cachedTokens: totals.cached, outputTokens: totals.output }),
  };
}

function markdown(results: readonly Result[], date: string): string {
  const s = summarise(results);
  const claimRows = claims.map((c) => {
    const mine = results.filter((r) => r.claim.id === c.id);
    const exact = mine.filter((r) => r.exact).length;
    const gots = mine.map((r) => r.got).join(", ");
    const clean = mine.filter((r) => r.dictamen && r.objections.length === 0 && !r.repaired).length;
    const noObjections = mine.filter((r) => r.dictamen && r.objections.length === 0).length;
    return `| ${c.id} | ${c.expected}${c.acceptable ? ` (or ${c.acceptable.join(", ")})` : ""} | ${gots} | ${exact}/${mine.length} | ${clean}/${mine.length} | ${noObjections}/${mine.length} | ${sec(median(mine.map((r) => r.durationMs)))} | ${Math.round(median(mine.map(tokens)))} |`;
  });
  const failures = results
    .filter((r) => !r.exact)
    .map(
      (r) =>
        `- ${r.claim.id} #${r.run}: expected ${r.claim.expected}, got ${r.got}${r.correct ? " (acceptable)" : ""}. ${r.claim.rationale}${r.dictamen ? ` Headline: ${r.dictamen.headline}` : ""}${r.error ? ` Error: ${r.error}` : ""}`,
    );
  const objectionLines = results.flatMap((r) =>
    r.objections.map((o) => `- ${r.claim.id} #${r.run}: [${o.code}] ${o.detail}`),
  );
  const proseLines = results.flatMap((r) => [
    ...(r.voseoWord ? [`- ${r.claim.id} #${r.run}: voseo «${r.voseoWord}»`] : []),
    ...(r.englishWord ? [`- ${r.claim.id} #${r.run}: English «${r.englishWord}»`] : []),
  ]);
  return `# Evaluation report ${date}: ${setName} set

Model \`${config.model.name}\`, reasoning effort \`${config.model.effort ?? "off"}\`, max ${config.maxAgentSteps} agent steps, ${claims.length} claims x ${repeat} run(s), ${parallel === 1 ? "one run at a time" : `${parallel} runs at a time`}. Ground truth checked against the raw INE API on ${claimsFile.checkedAt} (plain fetch, \`eval/${file.slice(2)}\`). ${setName === "holdout" ? "Held-out set: never used to tune the prompts or the loop." : "Tuning set: the prompts were developed against it, so this is not a generalisation estimate; see the held-out report."}

| Metric | Result |
| --- | --- |
| **Exact match with the expected verdict (headline)** | **${s.exact}/${s.n} (${pct(s.exact, s.n)})** |
| Expected or acceptable alternative verdict | ${s.accepted}/${s.n} (${pct(s.accepted, s.n)}) |
| Exact matches per run | ${s.perRun.map((r) => `${r.exact}/${r.of}`).join(", ")} |
| Notary-clean dictámenes (no objection left) | ${s.clean}/${s.n} (${pct(s.clean, s.n)}) |
| Clean on the first draft (no repair round) | ${s.firstDraftClean}/${s.n} (${pct(s.firstDraftClean, s.n)}) |
| Non-\`unverifiable\` drafts that ended clean | ${s.publishedClean}/${s.publishedDrafts} (${pct(s.publishedClean, s.publishedDrafts)}) |
| Prose with voseo | ${s.voseo}/${s.n} |
| Prose with English words | ${s.english}/${s.n} |
| Verdict label inside the headline | ${s.labels}/${s.n} |
| Median duration | ${sec(s.medianMs)} (max ${sec(s.maxMs)}) |
| Median tool steps | ${s.medianSteps} |
| Tokens | ${s.totals.input + s.totals.output} (input ${s.totals.input}, cached ${s.totals.cached}; output ${s.totals.output}) |
| Cost estimate | $${s.usd.toFixed(4)} at DeepSeek peak rates (in miss $${PRICE.inputMiss}, hit $${PRICE.inputHit}, out $${PRICE.output} per 1M) |

| Claim | Expected | Got (per run) | Exact | Clean 1st draft | No objection left | Median time | Median tokens |
| --- | --- | --- | --- | --- | --- | --- | --- |
${claimRows.join("\n")}

## Misses and alternatives

${failures.length ? failures.join("\n") : "None."}

## Notary objections

${objectionLines.length ? objectionLines.join("\n") : "None."}

## Prose flags

${proseLines.length ? proseLines.join("\n") : "None."}
`;
}

async function main(): Promise<void> {
  console.log(
    `Jovellanos eval [${setName}]: ${claims.length} claim(s) x ${repeat}, model ${config.model.name}, effort ${config.model.effort ?? "off"}, parallel ${parallel}, budget $${maxUsd}`,
  );
  if (!flag("no-truth")) {
    const problems = await checkTruth(claims);
    if (problems.length > 0) {
      console.error(`Ground truth is stale or inconsistent:\n${problems.map((p) => `  ${p}`).join("\n")}`);
      process.exitCode = 2;
      return;
    }
    console.log(
      "Ground truth re-checked against the raw INE API (values, series names, latest, predicates): all hold.",
    );
  }
  if (flag("truth-only")) return;

  const jobs = claims.flatMap((claim) => Array.from({ length: repeat }, (_, i) => ({ claim, run: i + 1 })));
  const results: Result[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(parallel, jobs.length) }, async () => {
      while (next < jobs.length && !aborted) {
        const job = jobs[next++];
        if (!job) return;
        const r = await runOne(job.claim, job.run);
        results.push(r);
        printResult(r);
        if (spentUsd > maxUsd && !aborted) {
          aborted = true;
          console.error(`Budget exceeded ($${spentUsd.toFixed(2)} > $${maxUsd}): no new runs will start.`);
        }
      }
    }),
  );
  if (aborted) process.exitCode = 3;
  if (results.length === 0) return;

  const s = summarise(results);
  console.log(`\nSummary [${setName}]${aborted ? " (INCOMPLETE: budget)" : ""}`);
  console.log(
    `  exact match     ${s.exact}/${s.n} (${pct(s.exact, s.n)}), with acceptable alternatives ${s.accepted}/${s.n}`,
  );
  if (repeat > 1) console.log(`  exact per run   ${s.perRun.map((r) => `${r.exact}/${r.of}`).join(", ")}`);
  console.log(
    `  notary-clean    ${s.clean}/${s.n} (${pct(s.clean, s.n)}), first draft ${s.firstDraftClean}/${s.n}`,
  );
  console.log(
    `  non-unverifiable drafts ending clean ${s.publishedClean}/${s.publishedDrafts}; voseo ${s.voseo}/${s.n}, English ${s.english}/${s.n}, label in headline ${s.labels}/${s.n}`,
  );
  console.log(`  median duration ${sec(s.medianMs)} (max ${sec(s.maxMs)}), median steps ${s.medianSteps}`);
  console.log(
    `  tokens          ${s.totals.input + s.totals.output} (cached input ${s.totals.cached}), est. $${s.usd.toFixed(4)}`,
  );

  if (!only && !aborted) {
    const date = new Date().toISOString().slice(0, 10);
    const suffix = config.model.effort === "low" ? "" : `-effort-${config.model.effort ?? "off"}`;
    const name = `${date}-${setName}${suffix}.md`;
    results.sort((a, b) => claims.indexOf(a.claim) - claims.indexOf(b.claim) || a.run - b.run);
    writeFileSync(fileURLToPath(new URL(`./reports/${name}`, import.meta.url)), markdown(results, date));
    console.log(`Report saved to eval/reports/${name}`);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
