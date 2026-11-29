/** `pnpm bench:graphs check`: structural checks over every record of a run, saved to `_checks.json`. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkRecord, type Finding, type LiveMetrics } from "./checks.js";
import { loadRecords, runDir } from "./record.js";

export interface CheckedRecord {
  readonly id: string;
  readonly claim: string;
  readonly intent: string;
  /** A claim of the held-out evaluation set: its data findings must never drive a prompt change. */
  readonly holdout: boolean;
  readonly dictamenId?: string;
  readonly verdict?: string;
  readonly draftVerdict?: string;
  readonly clean: boolean;
  readonly objections: readonly string[];
  readonly error?: string;
  readonly usd: number;
  readonly durationMs: number;
  readonly findings: readonly Finding[];
  readonly live?: LiveMetrics;
  readonly counts?: Record<string, number>;
}

const RANK = { blocker: 0, major: 1, minor: 2, info: 3 } as const;

export async function runChecks(argv: readonly string[]): Promise<void> {
  const i = argv.indexOf("--date");
  const dir = runDir(i >= 0 ? argv[i + 1] : undefined);
  const records = loadRecords(dir);
  const checked: CheckedRecord[] = records.map((r) => {
    const d = r.dictamen;
    const base = {
      id: r.claim.id,
      claim: r.claim.claim,
      intent: r.claim.intent,
      holdout: r.claim.source === "eval-holdout",
      usd: r.usage.usd,
      durationMs: d?.durationMs ?? r.wallMs,
      ...(r.drafts[0] ? { draftVerdict: r.drafts[0] } : {}),
    };
    if (!d)
      return {
        ...base,
        clean: false,
        objections: [],
        error: r.error ?? "no dictamen",
        findings: [
          { check: "run-error", group: "data", severity: "blocker", detail: r.error ?? "no dictamen" },
        ],
      };
    const s = checkRecord(d, r.timeline, r.toolResults);
    const findings = [...s.findings];
    for (const o of d.objections)
      findings.push({
        check: `notary-${o.code}`,
        group: "data",
        severity: "major",
        detail: `${o.ref ?? ""} ${o.detail}`.trim(),
      });
    if (r.drafts.length > 1 && d.objections.length === 0)
      findings.push({
        check: "notary-repaired",
        group: "data",
        severity: "info",
        detail: `draft ${r.drafts.join(" -> ")}`,
      });
    return {
      ...base,
      dictamenId: d.id,
      verdict: d.verdict,
      clean: d.objections.length === 0,
      objections: d.objections.map((o) => o.code),
      findings: findings.sort((a, b) => RANK[a.severity] - RANK[b.severity]),
      live: s.live,
      counts: s.counts,
    };
  });
  writeFileSync(join(dir, "_checks.json"), `${JSON.stringify(checked, null, 1)}\n`);

  const byCheck = new Map<string, { severity: string; group: string; ids: string[] }>();
  for (const c of checked)
    for (const f of c.findings) {
      const e = byCheck.get(f.check) ?? { severity: f.severity, group: f.group, ids: [] };
      // Held-out claims are marked: their data findings are evidence, never a reason to tune.
      const id = c.holdout ? `${c.id}*` : c.id;
      if (!e.ids.includes(id)) e.ids.push(id);
      byCheck.set(f.check, e);
    }
  console.log(`${checked.length} record(s) in ${dir}`);
  for (const [check, e] of [...byCheck].sort(
    (a, b) =>
      RANK[a[1].severity as keyof typeof RANK] - RANK[b[1].severity as keyof typeof RANK] ||
      b[1].ids.length - a[1].ids.length,
  ))
    console.log(
      `${e.severity.padEnd(7)} ${e.group.padEnd(5)} ${check.padEnd(34)} ${String(e.ids.length).padStart(3)}  ${e.ids.slice(0, 6).join(", ")}${e.ids.length > 6 ? ", ..." : ""}`,
    );
  console.log("* held-out evaluation claim: never change prompts because of its data findings.");
  console.log(`Saved ${join(dir, "_checks.json")}`);
}
