import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { MemoryThreadRepository } from "../../src/adapters/driven/memory/index.js";
import { SqliteDictamenRepository, SqliteThreadRepository } from "../../src/adapters/driven/sqlite/index.js";
import { dictamen } from "./dictamen-repository.contract.js";
import { describeThreadRepository, turn } from "./thread-repository.contract.js";

describeThreadRepository("memory double", () => new MemoryThreadRepository());

// A real file (not ":memory:") so WAL, serialisation and the directory handling are exercised.
const dir = mkdtempSync(join(tmpdir(), "jovellanos-threads-"));
const opened: { close(): void }[] = [];
let n = 0;
describeThreadRepository("sqlite adapter (temp file)", () => {
  const repo = new SqliteThreadRepository(join(dir, `case-${n++}.db`));
  opened.push(repo);
  return repo;
});

describe("SqliteThreadRepository", () => {
  it("persists across connections and shares the file with the dictámenes", async () => {
    const path = join(dir, "nested", "shared.db");
    const dictamenes = new SqliteDictamenRepository(path);
    const first = new SqliteThreadRepository(path);
    opened.push(dictamenes, first);
    await dictamenes.save(dictamen("d1", "2026-11-28T10:00:00.000Z"));
    await first.create({ id: "d1", dictamenId: "d1", createdAt: "2026-11-28T10:00:00.000Z" });
    await first.saveTurn(turn("t1", 1));
    const second = new SqliteThreadRepository(path);
    opened.push(second);
    expect((await second.get("d1"))?.turns.map((t) => t.id)).toEqual(["t1"]);
    expect((await dictamenes.get("d1"))?.id).toBe("d1");
  });
});

afterAll(() => {
  for (const r of opened) r.close();
  rmSync(dir, { recursive: true, force: true });
});
