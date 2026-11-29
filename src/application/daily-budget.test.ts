import { describe, expect, it } from "vitest";
import { FixedClock, MemoryUsageStore } from "../adapters/driven/memory/index.js";
import { BudgetExhaustedError, DailyBudget, estimateUsd } from "./daily-budget.js";

const PRICES = { input: 0.3, cachedInput: 0.006, output: 1.2 };
const HOUR = 3600_000;

const open = (
  store = new MemoryUsageStore(),
  clock = new FixedClock("2026-11-28T10:30:00.000Z"),
  limits: { maxRunsPerDay?: number; maxUsdPerDay?: number } = {},
) =>
  DailyBudget.open(store, clock, {
    maxRunsPerDay: limits.maxRunsPerDay ?? 3,
    maxUsdPerDay: limits.maxUsdPerDay ?? 100,
    usdPerMillion: PRICES,
  });

const refusal = (budget: DailyBudget): BudgetExhaustedError => {
  try {
    budget.admit();
  } catch (e) {
    if (e instanceof BudgetExhaustedError) return e;
    throw e;
  }
  throw new Error("admitted");
};

describe("estimateUsd", () => {
  it("bills cached input tokens at their own rate", () => {
    // 1 M uncached input + 1 M cached + 1 M output = 0.3 + 0.006 + 1.2
    expect(
      estimateUsd({ inputTokens: 2_000_000, cachedInputTokens: 1_000_000, outputTokens: 1_000_000 }, PRICES),
    ).toBeCloseTo(1.506, 10);
    expect(estimateUsd({ inputTokens: 1000, outputTokens: 0 }, PRICES)).toBeCloseTo(0.0003, 10);
  });

  it("never counts more cached tokens than input tokens, so a bad report cannot shrink the bill", () => {
    // A provider reporting 500 cached of 100 input: all 100 are billed as cached, none go negative.
    expect(estimateUsd({ inputTokens: 100, cachedInputTokens: 500, outputTokens: 0 }, PRICES)).toBeCloseTo(
      (100 * PRICES.cachedInput) / 1e6,
      12,
    );
  });
});

describe("DailyBudget", () => {
  it("admits up to the daily number of verifications, then refuses until the oldest hour leaves", async () => {
    const clock = new FixedClock("2026-11-28T10:30:00.000Z");
    const budget = await open(undefined, clock);
    budget.admit();
    clock.advance(HOUR);
    budget.admit();
    budget.admit();
    const refused = refusal(budget);
    expect(refused.reason).toBe("runs");
    // The 10:00 hour leaves the window at 10:00 the next day; now is 11:30.
    expect(refused.retryAfterSeconds).toBe(22.5 * 3600);
    clock.advance(22.5 * HOUR);
    budget.admit();
    expect(budget.totals().runs).toBe(3);
  });

  it("refuses once the estimated spend reaches the daily cap", async () => {
    const budget = await open(undefined, undefined, { maxRunsPerDay: 100, maxUsdPerDay: 1 });
    budget.admit();
    budget.spend({ inputTokens: 1_000_000, outputTokens: 600_000 }); // 0.3 + 0.72
    const refused = refusal(budget);
    expect(refused.reason).toBe("spend");
    expect(refused.retryAfterSeconds).toBe(23.5 * 3600);
  });

  it("survives a restart: a new budget on the same store sees the same totals", async () => {
    const store = new MemoryUsageStore();
    const clock = new FixedClock("2026-11-28T10:30:00.000Z");
    const first = await open(store, clock);
    first.admit();
    first.admit();
    first.spend({ inputTokens: 1000, outputTokens: 100 });
    await new Promise((r) => setTimeout(r, 0)); // writes go to the store in the background
    const second = await open(store, clock);
    expect(second.totals().runs).toBe(2);
    expect(second.totals().usd).toBeCloseTo(0.00042, 10);
    second.admit();
    expect(refusal(second).reason).toBe("runs");
  });

  it("ignores hours older than the window when it loads", async () => {
    const store = new MemoryUsageStore();
    await store.add(new Date("2026-11-27T10:00:00.000Z"), 3, 0); // 24 h before 10:xx: outside
    await store.add(new Date("2026-11-27T11:00:00.000Z"), 1, 0);
    const budget = await open(store);
    expect(budget.totals().runs).toBe(1);
  });
});
