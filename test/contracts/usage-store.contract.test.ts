import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { MemoryUsageStore } from "../../src/adapters/driven/memory/index.js";
import { SqliteUsageStore } from "../../src/adapters/driven/sqlite/index.js";
import { describeUsageStore } from "./usage-store.contract.js";

describeUsageStore("memory double", () => new MemoryUsageStore());

const dir = mkdtempSync(join(tmpdir(), "jovellanos-usage-"));
const opened: SqliteUsageStore[] = [];
let n = 0;
describeUsageStore("sqlite adapter (temp file)", () => {
  const store = new SqliteUsageStore(join(dir, `case-${n++}.db`));
  opened.push(store);
  return store;
});

describe("SqliteUsageStore", () => {
  it("keeps the totals across connections, as a restart would", async () => {
    const path = join(dir, "restart.db");
    const first = new SqliteUsageStore(path);
    opened.push(first);
    await first.add(new Date("2026-11-28T10:00:00.000Z"), 5, 1.5);
    first.close();
    opened.pop();
    const second = new SqliteUsageStore(path);
    opened.push(second);
    expect(await second.since(new Date("2026-11-28T00:00:00.000Z"))).toEqual([
      { hour: "2026-11-28T10:00:00.000Z", runs: 5, usd: 1.5 },
    ]);
  });

  it("drops hours older than a week when it writes", async () => {
    const store = new SqliteUsageStore(join(dir, "prune.db"));
    opened.push(store);
    await store.add(new Date("2026-11-01T10:00:00.000Z"), 1, 0);
    await store.add(new Date("2026-11-28T10:00:00.000Z"), 1, 0);
    expect((await store.since(new Date("2026-01-01T00:00:00.000Z"))).map((h) => h.hour)).toEqual([
      "2026-11-28T10:00:00.000Z",
    ]);
  });
});

afterAll(() => {
  for (const s of opened) s.close();
  rmSync(dir, { recursive: true, force: true });
});
