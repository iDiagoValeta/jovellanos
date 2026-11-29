import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ThreadRepository } from "../../../application/ports/index.js";
import type { Thread, Turn } from "../../../domain/thread.js";

/**
 * Threads in tables `threads (id, dictamen_id, created_at)` and `thread_turns (id, thread_id, seq,
 * created_at, intent, dictamen_id, json)` with one turn per `seq` in a thread; `json` is the truth,
 * the other columns are for querying. Can share the dictámenes database file (own connection, WAL).
 */
export class SqliteThreadRepository implements ThreadRepository {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path, { timeout: 5000 });
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS threads (
        id TEXT PRIMARY KEY,
        dictamen_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS thread_turns (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads (id),
        seq INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        intent TEXT NOT NULL,
        dictamen_id TEXT,
        json TEXT NOT NULL,
        UNIQUE (thread_id, seq)
      );
    `);
  }

  async create(t: { id: string; dictamenId: string; createdAt: string }): Promise<void> {
    this.db
      .prepare("INSERT INTO threads (id, dictamen_id, created_at) VALUES (?, ?, ?)")
      .run(t.id, t.dictamenId, t.createdAt);
  }

  async saveTurn(t: Turn): Promise<void> {
    if (!this.db.prepare("SELECT 1 FROM threads WHERE id = ?").get(t.threadId))
      throw new Error(`No thread ${t.threadId}`);
    // Upsert by id; a different turn at the same seq violates UNIQUE (thread_id, seq) and throws.
    this.db
      .prepare(
        `INSERT INTO thread_turns (id, thread_id, seq, created_at, intent, dictamen_id, json) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET seq = excluded.seq, created_at = excluded.created_at, intent = excluded.intent,
           dictamen_id = excluded.dictamen_id, json = excluded.json`,
      )
      .run(t.id, t.threadId, t.seq, t.createdAt, t.intent, t.dictamenId ?? null, JSON.stringify(t));
  }

  async get(threadId: string): Promise<Thread | null> {
    const thread = this.db.prepare("SELECT dictamen_id, created_at FROM threads WHERE id = ?").get(threadId);
    if (!thread) return null;
    const turns = this.db
      .prepare("SELECT json FROM thread_turns WHERE thread_id = ? ORDER BY seq")
      .all(threadId)
      .map((row) => JSON.parse(String(row.json)) as Turn);
    return {
      id: threadId,
      dictamenId: String(thread.dictamen_id),
      createdAt: String(thread.created_at),
      turns,
    };
  }

  close(): void {
    this.db.close();
  }
}
