/**
 * Documentation drift check (`pnpm docs:check`, part of `pnpm check`). Fails when:
 *  - an environment variable read in src/composition/config.ts is missing from docs/architecture.md
 *    or .env.example (a commented line counts there), or an earlier name it still reads (its
 *    LEGACY_NAMES) is missing from docs/architecture.md;
 *  - README.md, AGENTS.md or docs/**\/*.md run a `pnpm <script>` that package.json does not define;
 *  - a relative markdown link in those files points at nothing.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

/**
 * Link targets allowed to be missing. An entry is only for an asset another change has yet to
 * produce (the README screenshots of the trace map); delete the entry once the file is committed.
 */
export const PENDING_ASSETS: readonly string[] = [];

/** Words after `pnpm` that are pnpm commands or flags, not package.json scripts. */
const PNPM_BUILTINS = new Set([
  "install",
  "i",
  "add",
  "remove",
  "exec",
  "dlx",
  "run",
  "update",
  "up",
  "audit",
  "approve-builds",
  "store",
  "outdated",
  "why",
  "list",
  "ls",
  "self-update",
]);

export interface Problem {
  readonly file: string;
  readonly message: string;
}

/** Variables the config reads, in order of appearance: `env.NAME` and `integer(env, "NAME", ...)`. */
export function envVarsRead(configSource: string): string[] {
  const names = new Set<string>();
  for (const m of configSource.matchAll(/\benv\.([A-Z][A-Z0-9_]+)/g)) names.add(m[1] as string);
  for (const m of configSource.matchAll(/\b(?:integer|decimal|url)\(\s*env,\s*"([A-Z][A-Z0-9_]+)"/g))
    names.add(m[1] as string);
  return [...names];
}

/** Earlier names config.ts still reads: the values of its `LEGACY_NAMES` map (`NEW: "OLD",`). */
export function legacyEnvVars(configSource: string): string[] {
  const block = /LEGACY_NAMES[^{]*\{([^}]*)\}/.exec(configSource)?.[1] ?? "";
  return [...block.matchAll(/^\s*[A-Z][A-Z0-9_]+:\s*"([A-Z][A-Z0-9_]+)",?\s*(?:\/\/.*)?$/gm)].map(
    (m) => m[1] as string,
  );
}

/** Scripts a document asks the reader to run through pnpm (code spans and fenced blocks). */
export function pnpmScriptsReferenced(markdown: string): string[] {
  // Only code counts: prose such as "pnpm only" is not a command.
  const code = [...markdown.matchAll(/```[\s\S]*?```|`[^`\n]+`/g)].map((m) => m[0]).join("\n");
  return commandsIn(code);
}

function commandsIn(markdown: string): string[] {
  const names = new Set<string>();
  for (const m of markdown.matchAll(/\bpnpm\s+(?:run\s+)?([a-z][a-z0-9:_-]*)/g)) {
    const name = m[1] as string;
    if (!PNPM_BUILTINS.has(name)) names.add(name);
  }
  // `pnpm --filter web dev`: the script is the word after the filter value.
  for (const m of markdown.matchAll(/\bpnpm\s+--filter\s+\S+\s+([a-z][a-z0-9:_-]*)/g)) {
    const name = m[1] as string;
    if (!PNPM_BUILTINS.has(name)) names.add(name);
  }
  return [...names];
}

/** Relative link targets of a markdown file, without anchors; external and anchor-only links are skipped. */
export function relativeLinks(markdown: string): string[] {
  const withoutCode = markdown.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  const targets: string[] = [];
  for (const m of withoutCode.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const href = m[1] as string;
    if (/^([a-z][a-z0-9+.-]*:|#|\/\/)/i.test(href)) continue;
    const path = href.split("#")[0] ?? "";
    if (path !== "") targets.push(decodeURIComponent(path));
  }
  return targets;
}

export function checkEnv(root: string): Problem[] {
  const config = readFileSync(join(root, "src/composition/config.ts"), "utf8");
  const architecture = readFileSync(join(root, "docs/architecture.md"), "utf8");
  const example = readFileSync(join(root, ".env.example"), "utf8");
  const problems: Problem[] = [];
  for (const name of envVarsRead(config)) {
    if (!architecture.includes(`\`${name}\``))
      problems.push({
        file: "docs/architecture.md",
        message: `${name} is read by config.ts but not documented`,
      });
    if (!new RegExp(`^#?\\s*${name}=`, "m").test(example))
      problems.push({ file: ".env.example", message: `${name} is read by config.ts but missing` });
  }
  for (const name of legacyEnvVars(config)) {
    if (!architecture.includes(`\`${name}\``))
      problems.push({
        file: "docs/architecture.md",
        message: `${name} is still read by config.ts (an earlier name) but not documented`,
      });
  }
  return problems;
}

export function checkScripts(root: string, docs: readonly string[]): Problem[] {
  const defined = new Set<string>();
  for (const pkg of ["package.json", "web/package.json"]) {
    const path = join(root, pkg);
    if (!existsSync(path)) continue;
    const json = JSON.parse(readFileSync(path, "utf8")) as { scripts?: Record<string, string> };
    for (const name of Object.keys(json.scripts ?? {})) defined.add(name);
  }
  const problems: Problem[] = [];
  for (const file of docs) {
    for (const name of pnpmScriptsReferenced(readFileSync(join(root, file), "utf8"))) {
      if (!defined.has(name))
        problems.push({ file, message: `\`pnpm ${name}\` is not a script in package.json` });
    }
  }
  return problems;
}

export function checkLinks(root: string, docs: readonly string[], pending: readonly string[]): Problem[] {
  const problems: Problem[] = [];
  for (const file of docs) {
    for (const target of relativeLinks(readFileSync(join(root, file), "utf8"))) {
      const resolved = resolve(root, dirname(file), target);
      if (existsSync(resolved)) continue;
      if (pending.includes(relative(root, resolved))) continue;
      problems.push({ file, message: `broken link: ${target}` });
    }
  }
  return problems;
}

function markdownFiles(root: string, dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(root, dir))) {
    const rel = join(dir, name);
    if (statSync(join(root, rel)).isDirectory()) out.push(...markdownFiles(root, rel));
    else if (name.endsWith(".md")) out.push(rel);
  }
  return out;
}

export function documentedFiles(root: string): string[] {
  return ["README.md", "AGENTS.md", ...markdownFiles(root, "docs")].filter((f) => existsSync(join(root, f)));
}

export function checkDocs(root: string, pending: readonly string[] = PENDING_ASSETS): Problem[] {
  const docs = documentedFiles(root);
  return [...checkEnv(root), ...checkScripts(root, docs), ...checkLinks(root, docs, pending)];
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const problems = checkDocs(resolve(import.meta.dirname, ".."));
  for (const p of problems) console.error(`${p.file}: ${p.message}`);
  if (problems.length > 0) process.exit(1);
  console.log("docs:check ok");
}
