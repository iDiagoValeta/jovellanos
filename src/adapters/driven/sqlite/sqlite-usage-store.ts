import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { UsageHour, UsageStore } from "../../../application/ports/index.js";

/** Hours older than this are deleted on write; the daily caps only look back 24 hours. */
const KEEP_MS = 7 * 24 * 3600_000;

/**
 * Hourly totals of verifications and estimated model spend in table `usage_hours` (hour, runs,
 * usd). No client data. Can share the dictámenes database file (its own connection, WAL).
 */
export class SqliteUsageStore implements UsageStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path, { timeout: 5000 });
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS usage_hours (
        hour TEXT PRIMARY KEY,
        runs INTEGER NOT NULL DEFAULT 0,
        usd REAL NOT NULL DEFAULT 0
      );
    `);
  }

  async add(hour: Date, runs: number, usd: number): Promise<void> {
    const key = hour.toISOString();
    this.db
      .prepare(
        "INSERT INTO usage_hours (hour, runs, usd) VALUES (?, ?, ?) ON CONFLICT(hour) DO UPDATE SET runs = runs + excluded.runs, usd = usd + excluded.usd",
      )
      .run(key, runs, usd);
    this.db
      .prepare("DELETE FROM usage_hours WHERE hour < ?")
      .run(new Date(hour.getTime() - KEEP_MS).toISOString());
  }

  async since(from: Date): Promise<readonly UsageHour[]> {
    return this.db
      .prepare("SELECT hour, runs, usd FROM usage_hours WHERE hour >= ? ORDER BY hour")
      .all(from.toISOString())
      .map((row) => ({ hour: String(row.hour), runs: Number(row.runs), usd: Number(row.usd) }));
  }

  close(): void {
    this.db.close();
  }
}
