import type { ThreadRepository } from "../../../application/ports/index.js";
import type { Thread, Turn } from "../../../domain/thread.js";

interface Stored {
  readonly dictamenId: string;
  readonly createdAt: string;
  readonly turns: Map<string, Turn>;
}

/** Behaves like the SQLite adapter (values copied in and out); test/contracts checks it. */
export class MemoryThreadRepository implements ThreadRepository {
  private readonly threads = new Map<string, Stored>();

  async create(thread: { id: string; dictamenId: string; createdAt: string }): Promise<void> {
    if (this.threads.has(thread.id)) throw new Error(`Thread ${thread.id} already exists`);
    this.threads.set(thread.id, {
      dictamenId: thread.dictamenId,
      createdAt: thread.createdAt,
      turns: new Map(),
    });
  }

  async saveTurn(turn: Turn): Promise<void> {
    const thread = this.threads.get(turn.threadId);
    if (!thread) throw new Error(`No thread ${turn.threadId}`);
    for (const other of thread.turns.values())
      if (other.seq === turn.seq && other.id !== turn.id)
        throw new Error(`Thread ${turn.threadId} already has a turn ${turn.seq}`);
    thread.turns.set(turn.id, structuredClone(turn));
  }

  async get(threadId: string): Promise<Thread | null> {
    const thread = this.threads.get(threadId);
    if (!thread) return null;
    const turns = [...thread.turns.values()].sort((a, b) => a.seq - b.seq).map((t) => structuredClone(t));
    return { id: threadId, dictamenId: thread.dictamenId, createdAt: thread.createdAt, turns };
  }
}
