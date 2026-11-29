/**
 * Runs bench claims through the real composition (DeepSeek + INE MCP + raw INE ledger) with an
 * in-memory repository, and keeps everything the map is drawn from: the final dictamen, the event
 * timeline with the time each node arrived, and the tool output the model read.
 *
 *   pnpm bench:graphs run                    every claim of bench/graphs/claims.json
 *   pnpm bench:graphs run --only a,b         selected claims
 *   pnpm bench:graphs run --skip-done        claims without a record in today's directory
 *   pnpm bench:graphs run --parallel 3       several runs at once (at most 3: INE is shared)
 *   pnpm bench:graphs run --max-usd 0.8      stop starting runs past this estimated spend (default 1)
 *   pnpm bench:graphs run --max-runs 60      stop after this many runs (default 60)
 *
 * Costs real tokens: it needs a model endpoint (MODEL_* in the environment or .env) and network access.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatMessage, ReasoningModel } from "../../src/application/ports/index.js";
import type { VerifyClaim } from "../../src/application/verify-claim.js";
import { build } from "../../src/composition/build.js";
import { loadConfig } from "../../src/composition/config.js";
import type { Dictamen } from "../../src/domain/dictamen.js";
import { type BenchClaim, type BenchRecord, loadClaims, OUT_ROOT, type TimelineEvent } from "./record.js";

/** USD per million tokens, DeepSeek peak rates for deepseek-flash (same table as eval/run.ts). */
const PRICE = { inputMiss: 0.3, inputHit: 0.006, output: 1.2 } as const;
const WATCHDOG_MS = 6 * 60_000;

const cost = (u: { inputTokens: number; cachedTokens: number; outputTokens: number }): number =>
  ((u.inputTokens - u.cachedTokens) * PRICE.inputMiss +
    u.cachedTokens * PRICE.inputHit +
    u.outputTokens * PRICE.output) /
  1e6;

export async function runBench(argv: readonly string[]): Promise<void> {
  const option = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    const next = i >= 0 ? argv[i + 1] : undefined;
    return next !== undefined && !next.startsWith("--") ? next : undefined;
  };
  const all = loadClaims();
  const only = option("only")
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (only) {
    const missing = only.filter((id) => !all.some((c) => c.id === id));
    if (missing.length > 0) throw new Error(`Unknown claim id(s): ${missing.join(", ")}`);
  }
  const date = new Date().toISOString().slice(0, 10);
  const dir = join(OUT_ROOT, date);
  mkdirSync(dir, { recursive: true });
  let claims = only ? all.filter((c) => only.includes(c.id)) : all;
  if (argv.includes("--skip-done")) claims = claims.filter((c) => !existsSync(join(dir, `${c.id}.json`)));
  const parallel = Math.min(3, Math.max(1, Number(option("parallel") ?? 1) || 1));
  const maxUsd = Number(option("max-usd") ?? 1) || 1;
  const maxRuns = Math.max(1, Number(option("max-runs") ?? 60) || 60);
  claims = claims.slice(0, maxRuns);

  // In memory: the bench must not write to the real database.
  const config = { ...loadConfig(process.env), databasePath: undefined };
  console.log(
    `Graph bench: ${claims.length} claim(s), model ${config.model.name}, parallel ${parallel}, budget $${maxUsd}, out ${dir}`,
  );

  let spent = 0;
  let stopped = false;
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(parallel, claims.length) }, async () => {
      while (next < claims.length && !stopped) {
        const claim = claims[next++];
        if (!claim) return;
        const record = await runOne(config, claim, (usd) => {
          spent += usd;
        });
        writeFileSync(join(dir, `${claim.id}.json`), `${JSON.stringify(record, null, 1)}\n`);
        const d = record.dictamen;
        console.log(
          `${claim.id.padEnd(40)} ${(d?.verdict ?? "error").padEnd(12)} ${(record.wallMs / 1000).toFixed(1).padStart(6)} s  ` +
            `${d?.trail.reduce((n, s) => n + (s.nodes?.length ?? 0), 0) ?? 0} nodes  ` +
            `${d ? (d.objections.length === 0 ? "clean" : `${d.objections.length} objection(s)`) : record.error}  ` +
            `$${record.usage.usd.toFixed(4)} (total $${spent.toFixed(3)})`,
        );
        if (spent > maxUsd && !stopped) {
          stopped = true;
          console.error(`Budget reached ($${spent.toFixed(3)} > $${maxUsd}): no new runs will start.`);
        }
      }
    }),
  );
  console.log(`Spent about $${spent.toFixed(3)}.`);
  if (stopped) process.exitCode = 3;
}

type Config = ReturnType<typeof loadConfig>;

async function runOne(
  config: Config,
  claim: BenchClaim,
  onSpend: (usd: number) => void,
): Promise<BenchRecord> {
  const usage = { inputTokens: 0, cachedTokens: 0, outputTokens: 0 };
  // Tool output by call id, as the model received it; tool names come from the assistant turns.
  const toolNames = new Map<string, string>();
  const toolContent = new Map<string, string>();
  const capture = (messages: readonly ChatMessage[]): void => {
    for (const m of messages) {
      if (m.role === "assistant") for (const c of m.toolCalls ?? []) toolNames.set(c.id, c.name);
      if (m.role === "tool") toolContent.set(m.toolCallId, m.content);
    }
  };
  const { verify } = build(config, {
    wrapModel: (model): ReasoningModel => ({
      name: model.name,
      complete: async (request) => {
        capture(request.messages);
        return model.complete(request);
      },
    }),
    onUsage: (u) => {
      usage.inputTokens += u.inputTokens;
      usage.cachedTokens += u.cachedInputTokens;
      usage.outputTokens += u.outputTokens;
      onSpend(
        cost({ inputTokens: u.inputTokens, cachedTokens: u.cachedInputTokens, outputTokens: u.outputTokens }),
      );
    },
  });
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const timeline: TimelineEvent[] = [];
  const drafts: string[] = [];
  const { id } = await verify.start(claim.claim);
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const outcome = await new Promise<{ dictamen?: Dictamen; error?: string }>((resolve) => {
    verify.subscribe(id, (event) => {
      const t = Date.now() - t0;
      switch (event.type) {
        case "started":
          timeline.push({ t, type: "started" });
          break;
        case "trail":
          timeline.push({
            t,
            type: "trail",
            kind: event.step.kind,
            summary: event.step.summary,
            ...(event.step.tool ? { tool: event.step.tool } : {}),
            ...(event.step.nodes
              ? {
                  nodes: event.step.nodes.map((n) => ({
                    id: n.id,
                    kind: n.kind,
                    label: n.label,
                    parents: [...n.parents],
                  })),
                }
              : {}),
          });
          break;
        case "drafted":
          drafts.push(event.verdict);
          timeline.push({ t, type: "drafted", verdict: event.verdict });
          break;
        case "notary":
          timeline.push({ t, type: "notary", ref: event.ref, ok: event.ok, summary: event.summary });
          break;
        case "final":
          timeline.push({ t, type: "final", verdict: event.dictamen.verdict });
          resolve({ dictamen: event.dictamen });
          break;
        case "error":
          timeline.push({ t, type: "error", summary: event.message });
          resolve({ error: event.message });
          break;
      }
    });
    // Above the use case's own 5-minute deadline: if that failed, end the run so it stops spending.
    watchdog = setTimeout(() => {
      (verify as VerifyClaim).abort(id);
      resolve({ error: "bench watchdog: no final event, run aborted" });
    }, WATCHDOG_MS);
  });
  clearTimeout(watchdog);
  return {
    claim,
    startedAt,
    wallMs: Date.now() - t0,
    ...(outcome.dictamen ? { dictamen: outcome.dictamen } : {}),
    ...(outcome.error ? { error: outcome.error } : {}),
    drafts,
    usage: { ...usage, usd: cost(usage) },
    timeline,
    toolResults: [...toolContent].map(([callId, content]) => ({
      tool: toolNames.get(callId) ?? "?",
      content,
    })),
  };
}
