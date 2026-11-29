import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Dictamen } from "../../../domain/dictamen.js";
import { SqliteDictamenRepository } from "./sqlite-dictamen-repository.js";

const dictamen = (id: string, createdAt: string, verdict: Dictamen["verdict"] = "justified"): Dictamen => ({
  id,
  claim: "El paro supera el 10 %",
  verdict,
  headline: "Sí",
  reasoning: "10,18 [c1]",
  citations: [],
  computations: [],
  caveats: [],
  trail: [],
  objections: [],
  model: "m",
  createdAt,
  durationMs: 5,
});

const open: SqliteDictamenRepository[] = [];
const repo = (path: string) => {
  const r = new SqliteDictamenRepository(path);
  open.push(r);
  return r;
};
afterEach(() => {
  for (const r of open.splice(0)) r.close();
});
const tmp = () => join(mkdtempSync(join(tmpdir(), "jovellanos-")), "nested", "dir", "j.db");

describe("SqliteDictamenRepository", () => {
  it("creates the parent directory and round-trips a dictamen", async () => {
    const path = tmp();
    const r = repo(path);
    expect(existsSync(path)).toBe(true);
    const d = dictamen("a", "2026-11-28T10:00:00.000Z");
    await r.save(d);
    expect(await r.get("a")).toEqual(d);
    expect(await r.get("missing")).toBeNull();
  });

  it("persists across connections", async () => {
    const path = tmp();
    await repo(path).save(dictamen("a", "2026-11-28T10:00:00.000Z"));
    expect(await repo(path).get("a")).toMatchObject({ id: "a" });
  });

  it("replaces a dictamen saved twice", async () => {
    const r = repo(tmp());
    await r.save(dictamen("a", "2026-11-28T10:00:00.000Z"));
    await r.save({ ...dictamen("a", "2026-11-28T10:00:00.000Z"), headline: "Cambiado" });
    expect((await r.get("a"))?.headline).toBe("Cambiado");
  });
});
