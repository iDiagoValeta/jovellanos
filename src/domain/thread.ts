/**
 * A conversation (thread) about one topic: it starts from a published dictamen and goes on with the
 * reader's follow-up turns. A thread is its own entity with its own random id: a dictamen stays an
 * immutable record, and each reader who continues it gets a thread of their own. Pure types and
 * functions: no runtime dependencies.
 */
import type { ComputationKind, Dictamen, Observation } from "./dictamen.js";

/**
 * What a follow-up asks for. `discuss`: reasoning over figures the thread already verified, with no
 * new data. `verify`: a new claim or a question that needs new INE data, settled by a new dictamen.
 * `out_of_scope`: something Jovellanos does not do.
 */
export type TurnIntent = "discuss" | "verify" | "out_of_scope";

export const TURN_INTENTS: readonly TurnIntent[] = ["discuss", "verify", "out_of_scope"];

/** A verified figure of the thread, numbered across all its dictámenes ("c1", "c2", ...). */
export interface ThreadSource {
  /** Thread-wide reference, the one the discuss reply cites ("c3"). */
  readonly ref: string;
  readonly dictamenId: string;
  /** The citation's ref inside its dictamen ("c1"). */
  readonly localRef: string;
  /** The claim of the dictamen it comes from, so the reader knows where it was verified. */
  readonly claim: string;
  readonly observation: Observation;
  readonly apiUrl: string;
  readonly ineUrl: string;
}

/** A computation the notary recomputed in one of the thread's dictámenes, numbered "k1", "k2", ... */
export interface ThreadCalculation {
  readonly ref: string;
  readonly dictamenId: string;
  readonly localRef: string;
  readonly claim: string;
  readonly kind: ComputationKind;
  readonly result: number;
  readonly label: string;
  /** Thread-wide refs of its inputs. */
  readonly inputs: readonly string[];
}

/** Everything the thread has verified so far: the only figures a discuss reply may write. */
export interface ThreadFigures {
  readonly sources: readonly ThreadSource[];
  readonly calculations: readonly ThreadCalculation[];
}

/** One follow-up of a thread: the reader's message and what Jovellanos answered. */
export interface Turn {
  readonly id: string;
  readonly threadId: string;
  /** Position in the thread, from 1. */
  readonly seq: number;
  /** The reader's message as written (trimmed). */
  readonly question: string;
  readonly intent: TurnIntent;
  readonly createdAt: string;
  /** discuss and out_of_scope: the reply in Spanish; discuss cites figures as [c1], [k1] (thread refs). */
  readonly reply?: string;
  /** discuss: the thread figures the reply cites, in order of first mention. */
  readonly sources?: readonly ThreadSource[];
  readonly calculations?: readonly ThreadCalculation[];
  /**
   * discuss: fixed notices shown with the reply, such as a dictamen of the thread that made no ruling
   * (its claim is not concluded on and its figures are not used).
   */
  readonly notices?: readonly string[];
  /** The message asked more than one thing: only one was answered, and the reader is told so. */
  readonly multiple?: boolean;
  /** verify: the self-contained claim that was verified, and the dictamen that settles it. */
  readonly claim?: string;
  readonly dictamenId?: string;
  /** Model that wrote the reply or classified the message. */
  readonly model: string;
  readonly durationMs: number;
}

/** A thread as stored: the dictamen it starts from and the turns that followed, in order. */
export interface Thread {
  readonly id: string;
  /** The published dictamen the reader continued. */
  readonly dictamenId: string;
  readonly createdAt: string;
  readonly turns: readonly Turn[];
}

/** A dictamen the notary downgraded made no ruling: nothing may be concluded from it. */
export const isDowngraded = (d: Dictamen): boolean => d.objections.length > 0;

/**
 * Numbers the verified figures of the thread's dictámenes, in order (first dictamen first). Only
 * dictámenes with a ruling count: a downgraded one is left out whole, even the citations the ledger
 * confirmed, so a reply can never settle what the notary refused to settle. A computation is kept
 * only when all its inputs are kept.
 */
export function threadFigures(dictamenes: readonly Dictamen[]): ThreadFigures {
  const sources: ThreadSource[] = [];
  const calculations: ThreadCalculation[] = [];
  for (const d of dictamenes) {
    if (isDowngraded(d)) continue;
    const local = new Map<string, string>();
    for (const c of d.citations) {
      const ref = `c${sources.length + 1}`;
      local.set(c.ref, ref);
      sources.push({
        ref,
        dictamenId: d.id,
        localRef: c.ref,
        claim: d.claim,
        observation: c.observation,
        apiUrl: c.apiUrl,
        ineUrl: c.ineUrl,
      });
    }
    for (const k of d.computations) {
      const inputs = k.inputs.map((i) => local.get(i));
      if (inputs.some((i) => i === undefined)) continue;
      calculations.push({
        ref: `k${calculations.length + 1}`,
        dictamenId: d.id,
        localRef: k.ref,
        claim: d.claim,
        kind: k.kind,
        result: k.result,
        label: k.label,
        inputs: inputs as string[],
      });
    }
  }
  return { sources, calculations };
}

/** Thread refs a text cites ([c1], [k2]) that exist in `figures`, in order of first mention. */
export function citedRefs(text: string, figures: ThreadFigures): string[] {
  const known = new Set([...figures.sources.map((s) => s.ref), ...figures.calculations.map((k) => k.ref)]);
  const out: string[] = [];
  for (const m of text.matchAll(/\[([ck]\d+)\]/gi)) {
    const ref = (m[1] as string).toLowerCase();
    if (known.has(ref) && !out.includes(ref)) out.push(ref);
  }
  return out;
}
