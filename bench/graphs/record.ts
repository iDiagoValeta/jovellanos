/**
 * What the graph bench keeps of one run: the final dictamen (trail with its nodes included), the
 * event timeline as the reader's stream delivered it, and the tool output the model actually read.
 * Written by run.ts, read by checks.ts, visual.ts and gallery.ts.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Dictamen } from "../../src/domain/dictamen.js";

export interface BenchClaim {
  readonly id: string;
  readonly claim: string;
  /** What the claim is meant to stress ("multi-operation", "monthly-long", ...). */
  readonly intent: string;
  readonly source: string;
}

/** One progress event, stamped with the milliseconds since the run started. */
export interface TimelineEvent {
  readonly t: number;
  readonly type: "started" | "trail" | "drafted" | "notary" | "final" | "error";
  readonly kind?: string;
  readonly tool?: string;
  readonly summary?: string;
  /** Nodes the step carried, as the stream delivered them (id, kind, label, parents). */
  readonly nodes?: readonly { id: string; kind: string; label: string; parents: readonly string[] }[];
  readonly verdict?: string;
  readonly ref?: string;
  readonly ok?: boolean;
}

/** A tool result exactly as handed to the model (compacted and capped by the adapter). */
export interface ToolResult {
  readonly tool: string;
  readonly content: string;
}

export interface Usage {
  readonly inputTokens: number;
  readonly cachedTokens: number;
  readonly outputTokens: number;
  readonly usd: number;
}

export interface BenchRecord {
  readonly claim: BenchClaim;
  readonly startedAt: string;
  readonly wallMs: number;
  readonly dictamen?: Dictamen;
  readonly error?: string;
  /** Verdict of each draft, in order (two entries mean a repair round). */
  readonly drafts: readonly string[];
  readonly usage: Usage;
  readonly timeline: readonly TimelineEvent[];
  readonly toolResults: readonly ToolResult[];
}

export const BENCH_DIR = fileURLToPath(new URL(".", import.meta.url));
export const OUT_ROOT = join(BENCH_DIR, "out");

export function loadClaims(): BenchClaim[] {
  return (JSON.parse(readFileSync(join(BENCH_DIR, "claims.json"), "utf8")) as { claims: BenchClaim[] })
    .claims;
}

/** The newest run directory (out/<date>), or the one named. */
export function runDir(date?: string): string {
  if (date) return join(OUT_ROOT, date);
  const dates = readdirSync(OUT_ROOT)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  const last = dates.at(-1);
  if (!last) throw new Error(`No runs under ${OUT_ROOT}: run \`pnpm bench:graphs run\` first`);
  return join(OUT_ROOT, last);
}

export function loadRecords(dir: string): BenchRecord[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json") && !f.startsWith("_"))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as BenchRecord);
}
