/**
 * Ports of the application core. Adapters implement the driven ones; driving adapters
 * (HTTP) call VerifyClaimPort. Nothing here may import a framework, SDK or Node API.
 */
import type {
  Dictamen,
  Observation,
  SeriesPoint,
  TraceNode,
  TrailStep,
  Verdict,
} from "../../domain/dictamen.js";
import type { Thread, Turn, TurnIntent } from "../../domain/thread.js";

// ---------------------------------------------------------------------------
// Driven: reasoning model
// ---------------------------------------------------------------------------

export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  /** JSON Schema of the arguments object. */
  readonly parameters: Readonly<Record<string, unknown>>;
}

export interface ToolCall {
  readonly id: string;
  readonly name: string;
  /** Raw JSON string of arguments as produced by the model. */
  readonly arguments: string;
}

export type ChatMessage =
  | { readonly role: "system"; readonly content: string }
  | { readonly role: "user"; readonly content: string }
  | {
      readonly role: "assistant";
      readonly content: string;
      readonly toolCalls?: readonly ToolCall[];
      /** Opaque provider reasoning that some providers require to be sent back. */
      readonly reasoning?: string;
    }
  | { readonly role: "tool"; readonly toolCallId: string; readonly content: string };

/** Tokens one model request consumed, as the provider reports them. */
export interface TokenUsage {
  /** All input tokens, cached ones included. */
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Part of `inputTokens` served from the provider's prompt cache (billed at a lower rate). */
  readonly cachedInputTokens?: number;
}

export interface ModelTurn {
  readonly content: string;
  readonly toolCalls: readonly ToolCall[];
  readonly reasoning?: string;
  readonly usage?: TokenUsage;
}

export interface ReasoningModel {
  readonly name: string;
  /**
   * One chat completion. When `json` is true the model must answer with a single JSON object
   * (no tools are offered in that turn).
   */
  complete(request: {
    readonly messages: readonly ChatMessage[];
    readonly tools?: readonly ToolSpec[];
    readonly json?: boolean;
    readonly signal?: AbortSignal;
  }): Promise<ModelTurn>;
}

// ---------------------------------------------------------------------------
// Driven: research toolbox (exploration path, e.g. the official INE MCP server)
// ---------------------------------------------------------------------------

export interface ToolOutcome {
  /** Text handed back to the model (may be truncated by the adapter). */
  readonly content: string;
  /** Observations contained in the result, parsed by the adapter, for the case file. */
  readonly observations: readonly Observation[];
  /** Short Spanish line for the reader's trail. */
  readonly summary: string;
  readonly isError: boolean;
  /**
   * Map nodes this result adds, parsed by the adapter from what INE returned. The adapter may
   * repeat nodes across calls; the application keeps each id once per dictamen.
   */
  readonly nodes?: readonly TraceNode[];
}

/** A toolbox is stateful (one INE MCP session per verification), so runs open their own. */
export interface ResearchToolboxFactory {
  open(): Promise<ResearchToolbox>;
}

export interface ResearchToolbox {
  listTools(): Promise<readonly ToolSpec[]>;
  call(name: string, args: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<ToolOutcome>;
  /**
   * Map nodes the call is about to use that earlier results of this toolbox already returned (an
   * operation the agent now lists tables for), so the map can draw them before a slow result arrives.
   * Optional; the call's outcome does not report them again.
   */
  announce?(name: string, args: Readonly<Record<string, unknown>>): readonly TraceNode[];
  close(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Driven: statistics ledger (verification path, raw INE JSON API)
// ---------------------------------------------------------------------------

export interface LedgerEntry {
  readonly observation: Observation;
  /** Raw INE API URL that returned it. */
  readonly apiUrl: string;
  /** Human INEbase page for the table or series. */
  readonly ineUrl: string;
}

export interface LedgerQuery {
  readonly seriesCode: string;
  /** INE period label such as "2026T3", "2025", "2026M10". */
  readonly period: string;
  /**
   * ISO date of the observation when known (from the case file or the model's citation). The raw
   * INE API is queried by date, so adapters should use it and fall back to the period label.
   */
  readonly date?: string;
  /** INEbase table id when the case file knows it, to build a link to the table. */
  readonly tableId?: string;
}

export interface StatisticsLedger {
  /**
   * Fetches one observation straight from the raw INE API. Returns null when INE has no such
   * observation.
   */
  lookup(query: LedgerQuery, signal?: AbortSignal): Promise<LedgerEntry | null>;
  /** The last `n` observations of a series, oldest first, from the raw INE API (for charts). */
  history(seriesCode: string, n: number, signal?: AbortSignal): Promise<readonly SeriesPoint[]>;
}

// ---------------------------------------------------------------------------
// Driven: persistence and environment
// ---------------------------------------------------------------------------

export interface DictamenRepository {
  save(dictamen: Dictamen): Promise<void>;
  get(id: string): Promise<Dictamen | null>;
}

/** Threads (conversations) and their turns. A thread has its own id and continues one dictamen. */
export interface ThreadRepository {
  /** Stores a new thread with no turns. */
  create(thread: {
    readonly id: string;
    readonly dictamenId: string;
    readonly createdAt: string;
  }): Promise<void>;
  /**
   * Stores a finished turn of an existing thread. Saving the same id replaces it; another turn
   * with the same `seq` in the thread is refused (throws).
   */
  saveTurn(turn: Turn): Promise<void>;
  /** The thread with its turns in order (by `seq`); null when there is no such thread. */
  get(threadId: string): Promise<Thread | null>;
}

export interface Clock {
  now(): Date;
}

/** Verifications started and estimated model spend in one hour (`hour` is its start, ISO 8601). */
export interface UsageHour {
  readonly hour: string;
  readonly runs: number;
  readonly usd: number;
}

/**
 * Hourly totals of verifications and model spend, so daily caps survive restarts. Holds no
 * client data (no addresses, no claims).
 */
export interface UsageStore {
  /** Adds to the totals of the hour starting at `hour`. */
  add(hour: Date, runs: number, usd: number): Promise<void>;
  /** Totals of every hour starting at or after `from`, oldest first. */
  since(from: Date): Promise<readonly UsageHour[]>;
}

/** Where internal failures go: never to clients. Adapters decide the destination (console, file). */
export interface Logger {
  error(message: string, detail?: unknown): void;
}

export interface IdGenerator {
  next(): string;
}

// ---------------------------------------------------------------------------
// Driving: what the core offers to the outside
// ---------------------------------------------------------------------------

export type ProgressEvent =
  | { readonly type: "started"; readonly id: string; readonly claim: string; readonly at: string }
  | { readonly type: "trail"; readonly id: string; readonly step: TrailStep }
  | { readonly type: "drafted"; readonly id: string; readonly verdict: Verdict; readonly at: string }
  | {
      readonly type: "notary";
      readonly id: string;
      readonly ref: string;
      readonly ok: boolean;
      /** Spanish line for the reader, e.g. "EPA452434, 2026T3 = 10,18 ✓". */
      readonly summary: string;
      readonly at: string;
    }
  | { readonly type: "final"; readonly id: string; readonly dictamen: Dictamen }
  | { readonly type: "error"; readonly id: string; readonly message: string; readonly at: string };

export interface VerifyClaimPort {
  /** Starts a verification in the background and returns its id at once. */
  start(claim: string): Promise<{ readonly id: string }>;
  /**
   * Subscribes to progress. Past events of the run are replayed first. Returns an unsubscribe
   * function. Calling it for an unknown id yields a single `error` event.
   */
  subscribe(id: string, listener: (event: ProgressEvent) => void): () => void;
  /**
   * A run in progress, a published dictamen, or a run that ended without one (`failed`, with the
   * reader's message of its `error` event; kept in memory only, like the replay) or null.
   */
  status(id: string): Promise<VerificationStatus | null>;
}

export type VerificationStatus =
  | { readonly state: "running" }
  | { readonly state: "done"; readonly dictamen: Dictamen }
  | { readonly state: "failed"; readonly claim: string; readonly message: string };

// ---------------------------------------------------------------------------
// Driving: conversation (follow-ups of a thread)
// ---------------------------------------------------------------------------

/** Progress of one turn. `id` is the turn id. A verify turn ends (`final`) once its dictamen has started. */
export type TurnEvent =
  | {
      readonly type: "started";
      readonly id: string;
      readonly threadId: string;
      readonly question: string;
      readonly at: string;
    }
  | {
      readonly type: "classified";
      readonly id: string;
      readonly intent: TurnIntent;
      /** verify: the claim that will be verified. */
      readonly claim?: string;
      readonly at: string;
    }
  | {
      /** discuss: the figures of the reply were checked against the thread's verified ones. */
      readonly type: "checking";
      readonly id: string;
      readonly ok: boolean;
      /** Spanish line for the reader. */
      readonly summary: string;
      readonly at: string;
    }
  | { readonly type: "final"; readonly id: string; readonly turn: Turn }
  | { readonly type: "error"; readonly id: string; readonly message: string; readonly at: string };

/** A turn as the reader gets it: a verify turn carries its dictamen once that is published. */
export type TurnView = Turn & {
  readonly dictamen?: Dictamen;
  /** verify only: whether its dictamen is published, still running, or lost (the run failed). */
  readonly dictamenState?: "done" | "running" | "missing";
};

export interface ThreadView {
  readonly id: string;
  /** The dictamen the thread continues (its `/d/:id` stays an immutable record). */
  readonly dictamenId: string;
  readonly root: Dictamen;
  readonly turns: readonly TurnView[];
  /** The turn being answered right now, if any, so a reader who reloads can follow it. */
  readonly pending: { readonly id: string; readonly question: string } | null;
}

/**
 * The driving adapter's per-client caps for a verification a follow-up starts: charged when it
 * admits; `refund` gives the slots back when the verification could not start after all.
 */
export type VerificationAdmission = () =>
  | { readonly ok: true; readonly refund: () => void }
  | { readonly ok: false; readonly message: string };

export interface ConversationPort {
  /** A new thread continuing a published dictamen; each reader who continues one gets their own. */
  open(dictamenId: string): Promise<{ readonly threadId: string }>;
  /**
   * Starts answering a follow-up in the background and returns the turn id at once. `admit` is
   * asked before a verify turn starts its verification (the per-client caps of the driving adapter).
   */
  post(
    threadId: string,
    message: string,
    options?: { readonly admit?: VerificationAdmission },
  ): Promise<{ readonly turnId: string }>;
  /** Past events of the turn first, then new ones. Unknown turn: a single `error` event. */
  subscribe(turnId: string, listener: (event: TurnEvent) => void): () => void;
  /** Which thread a turn still in memory belongs to (undefined when unknown). */
  threadOf(turnId: string): string | undefined;
  /** The thread with its dictamen and turns; null when there is no such thread. */
  thread(threadId: string): Promise<ThreadView | null>;
}
