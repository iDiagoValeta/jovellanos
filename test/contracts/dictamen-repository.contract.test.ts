import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import { MemoryDictamenRepository } from "../../src/adapters/driven/memory/index.js";
import { SqliteDictamenRepository } from "../../src/adapters/driven/sqlite/index.js";
import { describeDictamenRepository } from "./dictamen-repository.contract.js";

describeDictamenRepository("memory double", () => new MemoryDictamenRepository());

// A real file (not ":memory:") so WAL, serialisation and the directory handling are exercised.
const dir = mkdtempSync(join(tmpdir(), "jovellanos-contract-"));
const opened: SqliteDictamenRepository[] = [];
let n = 0;
describeDictamenRepository("sqlite adapter (temp file)", () => {
  const repo = new SqliteDictamenRepository(join(dir, `case-${n++}.db`));
  opened.push(repo);
  return repo;
});
afterAll(() => {
  for (const r of opened) r.close();
  rmSync(dir, { recursive: true, force: true });
});
