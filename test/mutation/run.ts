/**
 * Mutation sanity for the notary: `pnpm test:mutation`. For every mutant it runs the existing core
 * suites with that one check switched off and requires a test (not a load error) to fail.
 * Exits 1 when a mutant survives, when the baseline is not green or when a mutation cannot be applied.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { MUTANTS } from "./mutants.js";

const root = resolve(import.meta.dirname, "../..");
const config = resolve(import.meta.dirname, "vitest.config.ts");

interface Outcome {
  readonly exitCode: number;
  readonly failedTests: number;
  readonly failedSuites: number;
  readonly firstFailure: string;
}

function runSuites(mutant: number | undefined): Promise<Outcome> {
  return new Promise((done) => {
    const env = { ...process.env, ...(mutant === undefined ? {} : { NOTARY_MUTANT: String(mutant) }) };
    // Vitest 5 writes the JSON report to a file, not to stdout.
    const dir = mkdtempSync(resolve(tmpdir(), "notary-mutant-"));
    const report = resolve(dir, "report.json");
    const child = spawn(
      process.execPath,
      [
        resolve(root, "node_modules/vitest/vitest.mjs"),
        "run",
        "--config",
        config,
        "--reporter=json",
        `--outputFile=${report}`,
      ],
      { cwd: root, env, stdio: "ignore" },
    );
    child.on("close", (code) => {
      try {
        const r = JSON.parse(readFileSync(report, "utf8")) as {
          numFailedTests: number;
          numFailedTestSuites: number;
          testResults: { status: string; assertionResults: { status: string; fullName: string }[] }[];
        };
        const failed = r.testResults.flatMap((t) => t.assertionResults).find((a) => a.status === "failed");
        done({
          exitCode: code ?? 1,
          failedTests: r.numFailedTests,
          // A file that failed without a failing test could not be loaded (a broken mutant).
          failedSuites: r.testResults.filter(
            (t) => t.status === "failed" && !t.assertionResults.some((a) => a.status === "failed"),
          ).length,
          firstFailure: failed?.fullName ?? "",
        });
      } catch {
        done({ exitCode: code ?? 1, failedTests: 0, failedSuites: 1, firstFailure: "no report" });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
}

async function main(): Promise<void> {
  // Every mutation must change its module, otherwise it would "survive" or "die" for no reason.
  for (const m of MUTANTS) {
    const source = readFileSync(resolve(root, m.file), "utf8");
    if (m.apply(source) === source) throw new Error(`mutant does not change the source: ${m.name}`);
  }

  const baseline = await runSuites(undefined);
  if (baseline.exitCode !== 0) {
    console.error("The unmutated suites are not green; fix them before measuring mutants.");
    process.exit(1);
  }

  // Parallel children: the suites take about two seconds each.
  const results: { name: string; outcome: Outcome }[] = [];
  const queue = MUTANTS.map((m, i) => ({ m, i }));
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
        results.push({ name: next.m.name, outcome: await runSuites(next.i) });
      }
    }),
  );

  const survivors: string[] = [];
  for (const { name, outcome } of results.sort((a, b) => a.name.localeCompare(b.name))) {
    // A suite that fails to load would "kill" any mutant; only a failing test counts.
    const killed = outcome.failedTests > 0 && outcome.failedSuites === 0;
    console.log(`${killed ? "killed  " : "SURVIVED"} ${name}${killed ? `  <- ${outcome.firstFailure}` : ""}`);
    if (!killed) survivors.push(name);
  }
  console.log(`\n${MUTANTS.length - survivors.length}/${MUTANTS.length} mutants killed`);
  if (survivors.length > 0) process.exit(1);
}

await main();
