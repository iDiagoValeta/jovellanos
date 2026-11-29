import type { UsageHour, UsageStore } from "../../../application/ports/index.js";

/** Hourly usage totals in memory: the double of the SQLite store (test/contracts checks both). */
export class MemoryUsageStore implements UsageStore {
  private readonly hours = new Map<string, { runs: number; usd: number }>();

  async add(hour: Date, runs: number, usd: number): Promise<void> {
    const key = hour.toISOString();
    const current = this.hours.get(key) ?? { runs: 0, usd: 0 };
    this.hours.set(key, { runs: current.runs + runs, usd: current.usd + usd });
  }

  async since(from: Date): Promise<readonly UsageHour[]> {
    const start = from.toISOString();
    return [...this.hours.entries()]
      .filter(([hour]) => hour >= start)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([hour, t]) => ({ hour, runs: t.runs, usd: t.usd }));
  }
}
