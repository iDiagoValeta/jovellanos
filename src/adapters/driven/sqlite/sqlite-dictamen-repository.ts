import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { DictamenRepository } from "../../../application/ports/index.js";
import type { Dictamen } from "../../../domain/dictamen.js";

/** Dictámenes in a single SQLite file. `verdict` and `created_at` are columns for querying; `json` is the truth. */
export class SqliteDictamenRepository implements DictamenRepository {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS dictamenes (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        verdict TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS dictamenes_created_at ON dictamenes (created_at DESC);
    `);
  }

  async save(d: Dictamen): Promise<void> {
    this.db
      .prepare("INSERT OR REPLACE INTO dictamenes (id, created_at, verdict, json) VALUES (?, ?, ?, ?)")
      .run(d.id, d.createdAt, d.verdict, JSON.stringify(d));
  }

  async get(id: string): Promise<Dictamen | null> {
    const row = this.db.prepare("SELECT json FROM dictamenes WHERE id = ?").get(id);
    return row ? (JSON.parse(String(row.json)) as Dictamen) : null;
  }

  close(): void {
    this.db.close();
  }
}
