/**
 * Daily caps on what the model may cost: verifications started and estimated spend in USD over a
 * rolling 24 hours, counted in hourly buckets that a UsageStore persists, so a restart does not
 * reset them. The checks are synchronous on an in-memory copy (one process), so concurrent
 * requests cannot both take the last slot; writes to the store follow in the background.
 */
import type { Clock, Logger, TokenUsage, UsageStore } from "./ports/index.js";

export interface DailyBudgetLimits {
  /** Verifications started per rolling 24 hours, all clients together. */
  readonly maxRunsPerDay: number;
  /** Estimated model spend per rolling 24 hours, USD. */
  readonly maxUsdPerDay: number;
  /** Provider prices, USD per million tokens. */
  readonly usdPerMillion: { readonly input: number; readonly cachedInput: number; readonly output: number };
}

/** The daily budget is spent; the driving adapter maps it to a 429 with Retry-After. */
export class BudgetExhaustedError extends Error {
  constructor(
    readonly reason: "runs" | "spend",
    readonly retryAfterSeconds: number,
  ) {
    super(`Daily ${reason === "runs" ? "verification" : "spend"} budget exhausted`);
  }
}

const HOUR_MS = 3600_000;
const WINDOW_HOURS = 24;

interface Bucket {
  runs: number;
  usd: number;
}

export class DailyBudget {
  private readonly hours = new Map<number, Bucket>();

  private constructor(
    private readonly store: UsageStore,
    private readonly clock: Clock,
    private readonly limits: DailyBudgetLimits,
    private readonly logger?: Logger,
  ) {}

  /** Loads the last 24 hours from the store. */
  static async open(
    store: UsageStore,
    clock: Clock,
    limits: DailyBudgetLimits,
    logger?: Logger,
  ): Promise<DailyBudget> {
    const budget = new DailyBudget(store, clock, limits, logger);
    const from = budget.windowStart(clock.now().getTime());
    for (const h of await store.since(new Date(from))) {
      const at = Date.parse(h.hour);
      if (Number.isFinite(at)) budget.hours.set(at, { runs: h.runs, usd: h.usd });
    }
    return budget;
  }

  /** Counts one verification if the window has room; throws BudgetExhaustedError otherwise. */
  admit(): void {
    const now = this.clock.now().getTime();
    this.prune(now);
    const totals = this.totals();
    if (totals.runs >= this.limits.maxRunsPerDay) {
      throw new BudgetExhaustedError(
        "runs",
        this.retryAfter(now, (b) => b.runs > 0),
      );
    }
    if (totals.usd >= this.limits.maxUsdPerDay) {
      throw new BudgetExhaustedError(
        "spend",
        this.retryAfter(now, (b) => b.usd > 0),
      );
    }
    this.add(now, 1, 0);
  }

  /**
   * For work that is not a verification (a conversation turn): throws BudgetExhaustedError when the
   * spend cap is reached, and counts nothing. The verification cap does not apply to it.
   */
  checkSpend(): void {
    const now = this.clock.now().getTime();
    this.prune(now);
    if (this.totals().usd >= this.limits.maxUsdPerDay) {
      throw new BudgetExhaustedError(
        "spend",
        this.retryAfter(now, (b) => b.usd > 0),
      );
    }
  }

  /** Records what one model request cost. */
  spend(usage: TokenUsage): void {
    const usd = estimateUsd(usage, this.limits.usdPerMillion);
    if (usd > 0) this.add(this.clock.now().getTime(), 0, usd);
  }

  /** Verifications and spend in the current window (for logs and tests). */
  totals(): { readonly runs: number; readonly usd: number } {
    let runs = 0;
    let usd = 0;
    for (const b of this.hours.values()) {
      runs += b.runs;
      usd += b.usd;
    }
    return { runs, usd };
  }

  private add(now: number, runs: number, usd: number): void {
    const hour = Math.floor(now / HOUR_MS) * HOUR_MS;
    const bucket = this.hours.get(hour) ?? { runs: 0, usd: 0 };
    bucket.runs += runs;
    bucket.usd += usd;
    this.hours.set(hour, bucket);
    this.store
      .add(new Date(hour), runs, usd)
      .catch((e) => this.logger?.error("could not persist the daily usage", e));
  }

  /** Start of the oldest hour still in the window: the current hour and the 23 before it. */
  private windowStart(now: number): number {
    return Math.floor(now / HOUR_MS) * HOUR_MS - (WINDOW_HOURS - 1) * HOUR_MS;
  }

  private prune(now: number): void {
    const from = this.windowStart(now);
    for (const hour of this.hours.keys()) if (hour < from) this.hours.delete(hour);
  }

  /** Seconds until the oldest hour that counts towards the cap leaves the window. */
  private retryAfter(now: number, counts: (b: Bucket) => boolean): number {
    const oldest = [...this.hours.entries()].filter(([, b]) => counts(b)).map(([h]) => h);
    const first = oldest.length > 0 ? Math.min(...oldest) : now;
    return Math.max(1, Math.ceil((first + WINDOW_HOURS * HOUR_MS - now) / 1000));
  }
}

/** USD for one request at the given prices; cached input tokens are billed at their own rate. */
export function estimateUsd(usage: TokenUsage, price: DailyBudgetLimits["usdPerMillion"]): number {
  const cached = Math.min(usage.cachedInputTokens ?? 0, usage.inputTokens);
  return (
    ((usage.inputTokens - cached) * price.input +
      cached * price.cachedInput +
      usage.outputTokens * price.output) /
    1_000_000
  );
}
