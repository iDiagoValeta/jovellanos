import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";
import { dailyLimit, prepareDatabaseFile } from "./server.js";

const dir = mkdtempSync(join(tmpdir(), "jovellanos-server-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("server wiring", () => {
  it("sets no per-client or per-network daily cap unless one is configured", () => {
    expect(dailyLimit(loadConfig({ JOVELLANOS_OFFLINE: "1" }))).toEqual({
      perClient: Number.POSITIVE_INFINITY,
      perPrefix: Number.POSITIVE_INFINITY,
    });
    expect(
      dailyLimit(
        loadConfig({
          JOVELLANOS_OFFLINE: "1",
          MAX_RUNS_PER_IP_PER_DAY: "10",
          MAX_RUNS_PER_PREFIX_PER_DAY: "20",
        }),
      ),
    ).toEqual({ perClient: 10, perPrefix: 20 });
  });

  it("creates the database readable by its owner only, and tightens an older one", () => {
    const fresh = join(dir, "new", "jovellanos.db");
    prepareDatabaseFile(fresh);
    expect(statSync(fresh).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, "new")).mode & 0o777).toBe(0o700);
    const old = join(dir, "old.db");
    writeFileSync(old, "", { mode: 0o644 });
    prepareDatabaseFile(old);
    expect(statSync(old).mode & 0o777).toBe(0o600);
  });
});
