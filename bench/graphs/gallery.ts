/**
 * `pnpm bench:graphs gallery`: turns the visual measurements into findings and writes, next to the
 * records, `index.html` (a contact sheet: claim, verdict, metrics, thumbnails, flagged items first)
 * and `_summary.md` (the tables the report starts from).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MIN_FIT } from "../../web/src/trace/viewport.js";
import type { CheckedRecord } from "./check-run.js";
import type { Finding, Severity } from "./checks.js";
import { runDir } from "./record.js";
import { MAX_SCREENS, MIN_TEXT_PX, type VisualRecord } from "./visual.js";

export type LayoutFinding = Finding & { readonly shot?: string };

/** Findings of the drawn map, per record, from what visual.ts measured. */
export function visualFindings(v: VisualRecord): LayoutFinding[] {
  const out: LayoutFinding[] = [];
  const add = (check: string, severity: Severity, detail: string, ids: string[] = [], shot?: string) =>
    out.push({ check, group: "layout", severity, detail, ids, ...(shot ? { shot } : {}) });
  const errors = v.views.filter((x) => x.error);
  if (errors.length > 0)
    add(
      "render-error",
      "blocker",
      errors.map((x) => `${x.viewport}/${x.theme}: ${x.error}`).join("; "),
      [],
      errors[0]?.shot,
    );
  const ok = v.views.filter((x) => !x.error && x.theme === "light");
  const per = (pick: (x: (typeof ok)[number]) => readonly string[]) =>
    ok.filter((x) => pick(x).length > 0).map((x) => ({ vp: x.viewport, ids: pick(x), shot: x.shot }));
  const overflow = ok.filter((x) => (x.pageOverflowPx ?? 0) > 1);
  if (overflow.length > 0)
    add(
      "page-horizontal-overflow",
      "major",
      overflow.map((x) => `${x.viewport}: ${x.pageOverflowPx} px`).join(", "),
      [],
      overflow[0]?.shot,
    );
  const blocked = ok.filter((x) => x.buttonBlocked);
  if (blocked.length > 0)
    add(
      "map-button-covered",
      "major",
      `"Ver el mapa" did not take a normal click at ${blocked.map((x) => x.viewport).join(", ")}`,
      [],
      blocked[0]?.shot,
    );
  const low = ok.filter((x) => x.zoom < MIN_FIT);
  if (low.length > 0)
    add(
      "zoom-below-min-fit",
      low.some((x) => x.zoom <= 0.6 + 1e-6) ? "major" : "minor",
      low.map((x) => `${x.viewport}: ${x.zoomText}`).join(", "),
      [],
      low[0]?.shot,
    );
  const off = per((x) => x.offscreen);
  if (off.length > 0) {
    const important = off.some((o) =>
      o.ids.some((id) => id === "verdict" || id.startsWith("obs:") || id.startsWith("calc:")),
    );
    add(
      "stations-off-screen",
      important ? "major" : "minor",
      off
        .map(
          (o) =>
            `${o.vp}: ${o.ids.length} (${o.ids.slice(0, 3).join(", ")}${o.ids.length > 3 ? ", ..." : ""})`,
        )
        .join("; "),
      off.flatMap((o) => o.ids),
      off[0]?.shot,
    );
  }
  const term = ok.filter((x) => !x.terminusVisible);
  if (term.length > 0)
    add("terminus-off-screen", "major", term.map((x) => x.viewport).join(", "), [], term[0]?.shot);
  const cut = per((x) => x.labelsCut);
  if (cut.length > 0)
    add(
      "label-cut-by-view",
      "major",
      cut.map((o) => `${o.vp}: ${o.ids.join(", ")}`).join("; "),
      cut.flatMap((o) => o.ids),
      cut[0]?.shot,
    );
  const over = per((x) => x.labelOverlaps);
  if (over.length > 0)
    add(
      "label-overlap",
      "major",
      over.map((o) => `${o.vp}: ${o.ids.join("; ")}`).join(" | "),
      over.flatMap((o) => o.ids),
      over[0]?.shot,
    );
  const line = per((x) => x.labelLine);
  if (line.length > 0)
    add(
      "label-over-line",
      "minor",
      line.map((o) => `${o.vp}: ${o.ids.length} (${o.ids.slice(0, 2).join("; ")})`).join(" | "),
      line.flatMap((o) => o.ids),
      line[0]?.shot,
    );
  const through = per((x) => x.lineThroughStation ?? []);
  if (through.length > 0)
    add(
      "line-through-station",
      "major",
      through.map((o) => `${o.vp}: ${o.ids.length} (${o.ids.slice(0, 2).join("; ")})`).join(" | "),
      through.flatMap((o) => o.ids),
      through[0]?.shot,
    );
  const wide = per((x) => x.truncated);
  if (wide.length > 0)
    add(
      "label-overflows-column",
      "minor",
      wide.map((o) => `${o.vp}: ${o.ids.length} (${o.ids[0]})`).join(" | "),
      wide.flatMap((o) => o.ids),
      wide[0]?.shot,
    );
  const small = ok.filter((x) => x.minFontPx > 0 && x.minFontPx < MIN_TEXT_PX);
  if (small.length > 0)
    add(
      "text-under-10px",
      small.some((x) => x.minFontPx < 8) ? "major" : "minor",
      small
        .map((x) => `${x.viewport}: ${x.smallText} label(s), smallest ${x.minFontPx.toFixed(1)} px`)
        .join("; "),
      [],
      small[0]?.shot,
    );
  const tall = ok.filter((x) => x.screens > MAX_SCREENS);
  if (tall.length > 0)
    add(
      "map-taller-than-3-screens",
      "minor",
      tall.map((x) => `${x.viewport}: ${x.screens.toFixed(1)}`).join(", "),
      [],
      tall[0]?.shot,
    );
  const shot1440 = ok.find((x) => x.viewport === "1440")?.shot;
  if (v.routes) {
    if (v.routes.crossings.length > 0)
      add(
        "route-crossings",
        "minor",
        `${v.routes.crossings.length}: ${v.routes.crossings.slice(0, 2).join("; ")}`,
        v.routes.crossings.slice(),
        shot1440,
      );
    if (v.routes.zigzags.length > 0)
      add("route-zigzag", "minor", v.routes.zigzags.join("; "), v.routes.zigzags.slice(), shot1440);
    if (v.routes.detours.length > 0)
      add("route-detour", "minor", v.routes.detours.join("; "), v.routes.detours.slice(), shot1440);
    if (v.routes.backtracks.length > 0)
      add("route-backtrack", "minor", v.routes.backtracks.join("; "), v.routes.backtracks.slice(), shot1440);
  }
  const hidden = v.details.filter((x) => x.selectedCovered);
  if (hidden.length > 0)
    add(
      "details-cover-selected",
      "major",
      hidden.map((x) => `${x.viewport}: ${x.selected}`).join("; "),
      [],
      hidden[0]?.shot,
    );
  const covered = v.details.filter((x) => x.covered.length > 0);
  if (covered.length > 0)
    add(
      "details-cover-stations",
      covered.some((x) => x.covered.includes("verdict")) ? "minor" : "info",
      covered.map((x) => `${x.viewport}: ${x.covered.join(", ")}`).join("; "),
      covered.flatMap((x) => x.covered),
      covered[0]?.shot,
    );
  return out;
}

const RANK: Record<Severity, number> = { blocker: 0, major: 1, minor: 2, info: 3 };
const esc = (s: string): string =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
const sec = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length === 0 ? 0 : s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
};

interface Row {
  readonly c: CheckedRecord;
  readonly v: VisualRecord | undefined;
  readonly findings: LayoutFinding[];
}

export async function writeGallery(argv: readonly string[]): Promise<void> {
  const i = argv.indexOf("--date");
  const dir = runDir(i >= 0 ? argv[i + 1] : undefined);
  const checked = JSON.parse(readFileSync(join(dir, "_checks.json"), "utf8")) as CheckedRecord[];
  const visual = existsSync(join(dir, "_visual.json"))
    ? (JSON.parse(readFileSync(join(dir, "_visual.json"), "utf8")) as VisualRecord[])
    : [];
  const rows: Row[] = checked.map((c) => {
    const v = visual.find((x) => x.id === c.id);
    const findings = [...c.findings, ...(v ? visualFindings(v) : [])].sort(
      (a, b) => RANK[a.severity] - RANK[b.severity],
    );
    return { c, v, findings };
  });
  rows.sort(
    (a, b) =>
      Math.min(4, ...a.findings.map((f) => RANK[f.severity])) -
        Math.min(4, ...b.findings.map((f) => RANK[f.severity])) || a.c.id.localeCompare(b.c.id),
  );
  writeFileSync(join(dir, "index.html"), html(rows, dir));
  writeFileSync(join(dir, "_summary.md"), summary(rows));
  writeFileSync(
    join(dir, "_findings.json"),
    `${JSON.stringify(
      rows.map((r) => ({ id: r.c.id, findings: r.findings })),
      null,
      1,
    )}\n`,
  );
  console.log(`Wrote ${join(dir, "index.html")} and ${join(dir, "_summary.md")}`);
}

function summary(rows: readonly Row[]): string {
  const done = rows.filter((r) => r.c.verdict);
  const verdicts = new Map<string, number>();
  for (const r of done) verdicts.set(r.c.verdict as string, (verdicts.get(r.c.verdict as string) ?? 0) + 1);
  const usd = rows.reduce((s, r) => s + r.c.usd, 0);
  const lines = [
    "| Metric | Value |",
    "| --- | --- |",
    `| Claims run | ${rows.length} (${rows.length - done.length} error) |`,
    `| Verdicts | ${[...verdicts].map(([v, n]) => `${v} ${n}`).join(", ")} |`,
    `| Notary-clean | ${done.filter((r) => r.c.clean).length}/${done.length} |`,
    `| Estimated cost | $${usd.toFixed(3)} |`,
    `| Median duration | ${sec(median(done.map((r) => r.c.durationMs)))} (max ${sec(Math.max(0, ...done.map((r) => r.c.durationMs)))}) |`,
    `| Median first station | ${sec(median(done.flatMap((r) => (r.c.live?.firstNodeMs != null ? [r.c.live.firstNodeMs] : []))))} |`,
    `| Median longest stretch without a new station | ${sec(median(done.map((r) => r.c.live?.maxNodeGapMs ?? 0)))} |`,
    `| Median tail (last station to verdict) | ${sec(median(done.map((r) => r.c.live?.tailMs ?? 0)))} |`,
    "",
    "| Check | Group | Severity | Claims | Ids | Example shot |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  const by = new Map<string, { f: LayoutFinding; ids: string[]; shot?: string }>();
  for (const r of rows)
    for (const f of r.findings) {
      const e = by.get(f.check) ?? { f, ids: [] };
      if (!e.ids.includes(r.c.id)) e.ids.push(r.c.id);
      if (!e.shot && f.shot) e.shot = f.shot;
      if (RANK[f.severity] < RANK[e.f.severity]) e.f = f;
      by.set(f.check, e);
    }
  for (const [check, e] of [...by].sort(
    (a, b) => RANK[a[1].f.severity] - RANK[b[1].f.severity] || b[1].ids.length - a[1].ids.length,
  ))
    lines.push(
      `| ${check} | ${e.f.group} | ${e.f.severity} | ${e.ids.length} | ${e.ids.join(", ")} | ${e.shot ?? ""} |`,
    );
  return `${lines.join("\n")}\n`;
}

function html(rows: readonly Row[], dir: string): string {
  const thumbs = (r: Row): string => {
    if (!r.v) return '<p class="muted">no screenshots</p>';
    const pick = [
      r.v.views.find((x) => x.viewport === "1440" && x.theme === "light"),
      r.v.views.find((x) => x.viewport === "1280" && x.theme === "light"),
      r.v.views.find((x) => x.viewport === "375" && x.theme === "light"),
      r.v.views.find((x) => x.viewport === "1440" && x.theme === "dark"),
    ].filter((x) => x !== undefined);
    const detail = r.v.details.find((x) => x.viewport === "1440");
    return [
      ...pick.map(
        (x) =>
          `<a href="${esc(x.shot)}"><img loading="lazy" src="${esc(x.shot)}" alt="${esc(`${r.c.id} ${x.viewport} ${x.theme}`)}"><span>${x.viewport} ${x.theme} · ${esc(x.zoomText)}</span></a>`,
      ),
      ...(detail
        ? [
            `<a href="${esc(detail.shot)}"><img loading="lazy" src="${esc(detail.shot)}" alt="details"><span>1440 details</span></a>`,
          ]
        : []),
    ].join("");
  };
  const body = rows
    .map((r) => {
      const worst = Math.min(4, ...r.findings.map((f) => RANK[f.severity]));
      const cls = worst === 0 ? "blocker" : worst === 1 ? "major" : worst === 2 ? "minor" : "ok";
      const counts = r.c.counts;
      return `<article class="row ${cls}" id="${esc(r.c.id)}">
  <header>
    <h2>${esc(r.c.id)}</h2>
    <span class="tag">${esc(r.c.intent)}</span>
    <span class="verdict v-${esc(r.c.verdict ?? "error")}">${esc(r.c.draftVerdict && r.c.draftVerdict !== r.c.verdict ? `${r.c.draftVerdict} → ` : "")}${esc(r.c.verdict ?? "error")}</span>
    <span class="${r.c.clean ? "clean" : "dirty"}">${r.c.clean ? "notary clean" : `notary: ${esc(r.c.objections.join(", ") || r.c.error || "")}`}</span>
  </header>
  <p class="claim">${esc(r.c.claim)}</p>
  <p class="metrics">${sec(r.c.durationMs)} · $${r.c.usd.toFixed(4)}${counts ? ` · ${counts.nodes} nodes → ${counts.graphNodes} stations · ${counts.citations} citations · ${counts.computations} computations` : ""}${r.c.live ? ` · first station ${r.c.live.firstNodeMs === null ? "never" : sec(r.c.live.firstNodeMs)} · longest wait ${sec(r.c.live.maxNodeGapMs)}` : ""}</p>
  <ul class="findings">${r.findings
    .filter((f) => f.severity !== "info")
    .map(
      (f) =>
        `<li class="${f.severity}"><b>${f.severity}</b> <code>${esc(f.check)}</code> ${esc(f.detail.slice(0, 260))}</li>`,
    )
    .join("")}</ul>
  <div class="thumbs">${thumbs(r)}</div>
</article>`;
    })
    .join("\n");
  const totals = new Map<string, number>();
  for (const r of rows)
    for (const f of r.findings)
      if (f.severity !== "info") totals.set(f.severity, (totals.get(f.severity) ?? 0) + 1);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Graph bench</title>
<style>
:root { --bg: #fbfaf7; --ink: #1d1c1a; --dim: #6b675f; --line: #e3dfd6; --blocker: #b3261e; --major: #b25a00; --minor: #6b675f; --ok: #2f6f3e; color-scheme: light dark; }
@media (prefers-color-scheme: dark) { :root { --bg: #161513; --ink: #ecebe6; --dim: #a29d93; --line: #2f2d29; --blocker: #ff8a80; --major: #ffb74d; --minor: #a29d93; --ok: #81c995; } }
body { margin: 0; padding: 24px 16px 64px; background: var(--bg); color: var(--ink); font: 15px/1.45 system-ui, sans-serif; }
main { max-width: 1280px; margin: 0 auto; }
h1 { font-size: 22px; margin: 0 0 4px; }
.lead { color: var(--dim); margin: 0 0 24px; }
.row { border-top: 1px solid var(--line); padding: 16px 0 20px; border-left: 4px solid transparent; padding-left: 12px; }
.row.blocker { border-left-color: var(--blocker); } .row.major { border-left-color: var(--major); } .row.ok { border-left-color: var(--ok); }
header { display: flex; flex-wrap: wrap; gap: 8px 14px; align-items: baseline; }
h2 { font: 600 16px ui-monospace, monospace; margin: 0; }
.tag, .metrics, .muted { color: var(--dim); font-size: 13px; }
.verdict { font-weight: 600; } .clean { color: var(--ok); font-size: 13px; } .dirty { color: var(--major); font-size: 13px; }
.claim { margin: 6px 0; font-size: 16px; }
.findings { margin: 6px 0 10px; padding-left: 18px; font-size: 13px; }
.findings li.blocker b { color: var(--blocker); } .findings li.major b { color: var(--major); } .findings li.minor b { color: var(--minor); }
.thumbs { display: flex; gap: 10px; overflow-x: auto; }
.thumbs a { flex: 0 0 auto; color: var(--dim); font-size: 12px; text-decoration: none; display: flex; flex-direction: column; gap: 4px; }
.thumbs img { height: 180px; width: auto; border: 1px solid var(--line); border-radius: 4px; background: #fff; }
code { font-size: 12.5px; }
</style>
</head>
<body>
<main>
<h1>Graph bench</h1>
<p class="lead">${rows.length} claims from ${esc(dir.split("/").at(-1) ?? "")}. Flagged first: ${[...totals].map(([s, n]) => `${n} ${s}`).join(", ") || "no findings"}. Each row: claim, verdict, metrics, findings (structural and visual) and the map at 1440, 1280 and 375 px, plus the station details.</p>
${body}
</main>
</body>
</html>
`;
}
