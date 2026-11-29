import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkDocs,
  envVarsRead,
  legacyEnvVars,
  pnpmScriptsReferenced,
  relativeLinks,
} from "../../scripts/check-docs.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "docs-check-"));
  dirs.push(root);
  const all: Record<string, string> = {
    "src/composition/config.ts": 'const a = env.ALPHA; const b = integer(env, "BETA", 1, 1, 2);',
    "docs/architecture.md": "`ALPHA` `BETA`",
    ".env.example": "ALPHA=\n# BETA=1\n",
    "package.json": JSON.stringify({ scripts: { check: "x", "docs:check": "y" } }),
    "README.md": "Run `pnpm check`.",
    ...files,
  };
  for (const [path, content] of Object.entries(all)) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

describe("parsers", () => {
  it("finds both ways config.ts reads a variable", () => {
    expect(envVarsRead('x(env.A_B); integer(env, "CC", 1, 0, 2); url(env, "D_E", "u")')).toEqual([
      "A_B",
      "CC",
      "D_E",
    ]);
  });

  it("finds the earlier names config.ts still reads", () => {
    const source =
      'export const LEGACY_NAMES: Readonly<Record<string, string>> = {\n  NEW_A: "OLD_A",\n  NEW_B: "OLD_B", // a comment\n};';
    expect(legacyEnvVars(source)).toEqual(["OLD_A", "OLD_B"]);
    expect(legacyEnvVars("const x = 1;")).toEqual([]);
  });

  it("ignores pnpm builtins and flags but keeps scripts, including filtered ones", () => {
    const md =
      "```\npnpm install\npnpm run test:e2e\npnpm exec playwright\npnpm --filter web dev\npnpm -r x\n```\nprose: pnpm only";
    expect(pnpmScriptsReferenced(md).sort()).toEqual(["dev", "test:e2e"]);
  });

  it("returns only relative targets outside code, without anchors", () => {
    const md =
      "[a](docs/a.md#x) [b](https://x.y) [c](#top) ![i](img/p.png) `[d](nope.md)`\n```\n[e](nope.md)\n```";
    expect(relativeLinks(md)).toEqual(["docs/a.md", "img/p.png"]);
  });
});

describe("checkDocs", () => {
  it("passes on a consistent repository", () => {
    expect(checkDocs(repo({}), [])).toEqual([]);
  });

  it("reports a variable missing from the architecture doc and from .env.example", () => {
    const root = repo({ "docs/architecture.md": "`ALPHA`", ".env.example": "# BETA=1\n" });
    expect(checkDocs(root, []).map((p) => p.message)).toEqual([
      expect.stringContaining("ALPHA is read by config.ts but missing"),
      expect.stringContaining("BETA is read by config.ts but not documented"),
    ]);
  });

  it("reports an earlier variable name missing from the architecture doc only", () => {
    const config =
      'const a = env.ALPHA; const b = integer(env, "BETA", 1, 1, 2);\nconst LEGACY_NAMES = {\n  ALPHA: "OLD_ALPHA",\n};';
    expect(checkDocs(repo({ "src/composition/config.ts": config }), []).map((p) => p.message)).toEqual([
      "OLD_ALPHA is still read by config.ts (an earlier name) but not documented",
    ]);
    const documented = repo({
      "src/composition/config.ts": config,
      "docs/architecture.md": "`ALPHA` `BETA` `OLD_ALPHA`",
    });
    expect(checkDocs(documented, [])).toEqual([]);
  });

  it("reports a pnpm script that does not exist", () => {
    const root = repo({ "AGENTS.md": "Run `pnpm ghost` first." });
    expect(checkDocs(root, [])).toEqual([
      { file: "AGENTS.md", message: "`pnpm ghost` is not a script in package.json" },
    ]);
  });

  it("reports a broken relative link and honours pending assets", () => {
    const root = repo({ "README.md": "[x](docs/missing.md) ![s](shots/later.png)" });
    expect(checkDocs(root, [])).toHaveLength(2);
    expect(checkDocs(root, ["shots/later.png"])).toEqual([
      { file: "README.md", message: "broken link: docs/missing.md" },
    ]);
  });

  it("resolves links relative to the file that holds them", () => {
    const root = repo({ "docs/a.md": "[up](../README.md) [self](b.md)", "docs/b.md": "ok" });
    expect(checkDocs(root, [])).toEqual([]);
  });

  it("holds for this repository", () => {
    expect(checkDocs(resolve(import.meta.dirname, "../.."))).toEqual([]);
  });
});
