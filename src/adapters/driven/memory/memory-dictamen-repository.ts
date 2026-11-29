import type { DictamenRepository } from "../../../application/ports/index.js";
import type { Dictamen } from "../../../domain/dictamen.js";

/**
 * Behaves like the SQLite adapter: values are copied in and out, so a caller cannot alter what is
 * stored. test/contracts checks it.
 */
export class MemoryDictamenRepository implements DictamenRepository {
  private readonly saved = new Map<string, Dictamen>();

  async save(dictamen: Dictamen): Promise<void> {
    this.saved.set(dictamen.id, structuredClone(dictamen));
  }

  async get(id: string): Promise<Dictamen | null> {
    const found = this.saved.get(id);
    return found ? structuredClone(found) : null;
  }
}
