/**
 * `pnpm bench:graphs visual`: shows every map of a run as the reader sees it and measures it.
 *
 * Seeds the run's dictámenes into a temporary SQLite file (through the SQLite adapter), starts the
 * built server offline on a free port with that file, and for each dictamen opens `/d/:id`, presses
 * "Ver el mapa" and, at 1440x900, 1280x720 and 375x812 in light and dark, screenshots the page
 * and measures the map in the DOM: zoom, stations and terminus inside the view, cut labels, label and
 * line overlaps, on-screen text size, height in screens, bends, detours and crossings of the routes.
 * Then it opens a cited station's details and measures what they cover. Needs `pnpm build` first.
 *
 *   --date YYYY-MM-DD   run directory (default: newest)
 *   --only a,b          selected claims
 *   --parallel 3        pages at once (default 3)
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Page } from "@playwright/test";
import { SqliteDictamenRepository } from "../../src/adapters/driven/sqlite/index.js";
import {
  type Box,
  backtracks,
  bendsOf,
  crossings,
  detourOf,
  inside,
  overlappingPairs,
  type Pt,
  parsePath,
  type Route,
} from "./geometry.js";
import { type BenchRecord, loadRecords, runDir } from "./record.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

export const VIEWPORTS = [
  { name: "1440", width: 1440, height: 900 },
  { name: "1280", width: 1280, height: 720 },
  { name: "375", width: 375, height: 812 },
] as const;
export const THEMES = ["light", "dark"] as const;

/** Below this on-screen size text is hard to read (brief: flag under 10 px). */
export const MIN_TEXT_PX = 10;
/** A default view that needs more than this many screens of scrolling is flagged. */
export const MAX_SCREENS = 3;

/** What the page reports about the map, in screen pixels unless noted. */
interface Measured {
  zoom: number;
  zoomText: string;
  view: Box;
  /** Map size in its own units. */
  map: { width: number; height: number };
  stations: { id: string; box: Box; cited: boolean }[];
  terminus: Box | null;
  /** `truncated`: why the label's text does not fit its box ("" when it fits). */
  labels: { id: string; box: Box; parts: Box[]; truncated: string; minFont: number; text: string }[];
  /** Map-unit path data per drawn segment, and screen points sampled along it. */
  segs: { edge: string; d: string; samples: [number, number][] }[];
}

export interface ViewResult {
  readonly viewport: string;
  readonly theme: string;
  readonly shot: string;
  readonly zoom: number;
  readonly zoomText: string;
  readonly screens: number;
  readonly offscreen: readonly string[];
  readonly terminusVisible: boolean;
  readonly truncated: readonly string[];
  /** Labels that run past the edge of the map view at the default zoom. */
  readonly labelsCut: readonly string[];
  readonly labelOverlaps: readonly string[];
  readonly labelLine: readonly string[];
  /** Lines drawn through the marker of a station that is not one of their ends ("edge ~ station"). */
  readonly lineThroughStation?: readonly string[];
  readonly smallText: number;
  readonly minFontPx: number;
  readonly stations: number;
  /** Horizontal overflow of the dictamen page before the map opens (0 when it fits). */
  readonly pageOverflowPx?: number;
  /** "Ver el mapa" did not take a normal click (something covered it). */
  readonly buttonBlocked?: boolean;
  readonly error?: string;
}

export interface DetailResult {
  readonly viewport: string;
  readonly shot: string;
  readonly selected: string;
  readonly selectedCovered: boolean;
  readonly covered: readonly string[];
  readonly dock: Box | null;
}

export interface VisualRecord {
  readonly id: string;
  readonly dictamenId: string;
  readonly views: readonly ViewResult[];
  readonly details: readonly DetailResult[];
  /** From the light 1440 view (the layout is the same in both themes). */
  readonly routes: {
    readonly edges: number;
    readonly maxBends: number;
    readonly zigzags: readonly string[];
    readonly detours: readonly string[];
    readonly backtracks: readonly string[];
    readonly crossings: readonly string[];
  } | null;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function waitHealthy(url: string, server: ChildProcess): Promise<void> {
  const until = Date.now() + 20_000;
  while (Date.now() < until) {
    if (server.exitCode !== null) throw new Error(`server exited with ${server.exitCode}`);
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("server did not become healthy in 20 s");
}

/** Runs in the page: everything about the open map. */
function measureInPage(): Measured {
  const rect = (el: Element): Box => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  };
  const view = document.querySelector(".trace-view") as HTMLElement;
  const inner = document.querySelector(".trace-inner") as HTMLElement;
  const k = Number(/scale\(([\d.]+)\)/.exec(inner.style.transform)?.[1] ?? "1");
  const stations = [...document.querySelectorAll<SVGGElement>(".trace .marks g.m")].map((g) => ({
    id: g.dataset.id ?? "",
    box: rect(g),
    cited: g.classList.contains("cited"),
  }));
  const term = document.querySelector(".trace .term");
  const labels = [...document.querySelectorAll<HTMLElement>(".trace .st.lab")].map((b) => {
    const lb = b.querySelector(".lb") as HTMLElement;
    const parts: Box[] = [];
    let minFont = Number.POSITIVE_INFINITY;
    const why: string[] = [];
    if (lb.scrollWidth > lb.clientWidth + 1) why.push(`label ${lb.scrollWidth}>${lb.clientWidth}`);
    for (const span of lb.querySelectorAll<HTMLElement>("span:not(.visually-hidden)")) {
      const cs = getComputedStyle(span);
      if (span.textContent?.trim()) minFont = Math.min(minFont, Number.parseFloat(cs.fontSize) * k);
      if (cs.textOverflow === "ellipsis") why.push(`ellipsis on "${span.textContent}"`);
      else if (span.scrollWidth > span.clientWidth + 1)
        why.push(`"${span.textContent}" ${span.scrollWidth}>${span.clientWidth}`);
      // Tight boxes of the text itself (a block span is as wide as the label column).
      const range = document.createRange();
      range.selectNodeContents(span);
      for (const r of range.getClientRects())
        if (r.width > 0 && r.height > 0) parts.push({ x: r.left, y: r.top, w: r.width, h: r.height });
    }
    return {
      id: b.dataset.id ?? "",
      box: rect(lb),
      parts,
      truncated: why.join("; "),
      minFont,
      text: lb.textContent ?? "",
    };
  });
  const segs = [...document.querySelectorAll<SVGPathElement>(".trace .edges path.seg")].map((p) => {
    const samples: [number, number][] = [];
    const ctm = p.getScreenCTM();
    let total = 0;
    try {
      // pathLength="1" does not change the real geometry getTotalLength reports.
      total = p.getTotalLength();
    } catch {
      total = 0;
    }
    if (ctm)
      for (let s = 0; s <= total; s += 3) {
        const pt = p.getPointAtLength(s);
        const q = new DOMPoint(pt.x, pt.y).matrixTransform(ctm);
        samples.push([q.x, q.y]);
      }
    return { edge: p.dataset.edge ?? "", d: p.getAttribute("d") ?? "", samples };
  });
  return {
    zoom: k,
    zoomText: document.querySelector(".zoom-level")?.textContent ?? "",
    view: rect(view),
    map: { width: inner.offsetWidth, height: inner.offsetHeight },
    stations,
    terminus: term ? rect(term) : null,
    labels,
    segs,
  };
}

function analyse(m: Measured): Omit<ViewResult, "viewport" | "theme" | "shot"> {
  const offscreen = m.stations.filter((s) => !inside(s.box, m.view, 1)).map((s) => s.id);
  const verdictMark = m.stations.find((s) => s.id === "verdict");
  const terminusVisible =
    (verdictMark ? inside(verdictMark.box, m.view, 1) : false) &&
    (m.terminus ? inside(m.terminus, m.view, 1) : false);
  const labelsCut = m.labels
    .filter(
      (l) =>
        l.parts.some((p) => !inside(p, m.view, 1)) &&
        m.stations.some((s) => s.id === l.id && inside(s.box, m.view, 1)),
    )
    .map((l) => l.id);
  // Overlaps between the text of two labels, and of a label with a line that does not touch its station.
  const textItems = m.labels.flatMap((l) => l.parts.map((box) => ({ id: l.id, box })));
  const labelOverlaps = [
    ...new Set(
      overlappingPairs(textItems, 6)
        .filter(([a, b]) => a.id !== b.id)
        .map(([a, b]) => [a.id, b.id].sort().join(" ~ ")),
    ),
  ];
  const labelLine: string[] = [];
  for (const l of m.labels) {
    const hits = new Set<string>();
    for (const s of m.segs) {
      const [from, to] = s.edge.split(">");
      if (from === l.id || to === l.id) continue;
      if (
        s.samples.some(([x, y]) =>
          l.parts.some((p) => x > p.x + 1 && x < p.x + p.w - 1 && y > p.y + 1 && y < p.y + p.h - 1),
        )
      )
        hits.add(s.edge);
    }
    for (const e of hits) labelLine.push(`${l.id} ~ ${e}`);
  }
  // A line that runs through another station's marker reads as if that station were on its route
  // (a cited figure's line to its result passing later stops of its column).
  const lineThroughStation: string[] = [];
  for (const s of m.segs) {
    const [from, to] = s.edge.split(">");
    for (const st of m.stations) {
      if (st.id === from || st.id === to) continue;
      const b = st.box;
      if (s.samples.some(([x, y]) => x > b.x + 3 && x < b.x + b.w - 3 && y > b.y + 3 && y < b.y + b.h - 3))
        lineThroughStation.push(`${s.edge} ~ ${st.id}`);
    }
  }
  const fonts = m.labels.map((l) => l.minFont).filter(Number.isFinite);
  return {
    zoom: m.zoom,
    zoomText: m.zoomText,
    screens: (m.map.height * m.zoom) / Math.max(1, m.view.h),
    offscreen,
    terminusVisible,
    truncated: m.labels.filter((l) => l.truncated).map((l) => `${l.id}: ${l.truncated}`),
    labelsCut,
    labelOverlaps,
    labelLine,
    lineThroughStation: [...new Set(lineThroughStation)],
    smallText: fonts.filter((f) => f < MIN_TEXT_PX).length,
    minFontPx: fonts.length ? Math.min(...fonts) : 0,
    stations: m.stations.length,
  };
}

function routesOf(m: Measured): VisualRecord["routes"] {
  // A drawn edge is one or more segments (one per layer it crosses): join them into one route.
  const byEdge = new Map<string, Pt[]>();
  for (const s of m.segs) byEdge.set(s.edge, [...(byEdge.get(s.edge) ?? []), ...parsePath(s.d)]);
  const routes: Route[] = [...byEdge].map(([edge, pts]) => {
    const [from = "", to = ""] = edge.split(">");
    return { from, to, pts };
  });
  const bends = routes.map((r) => ({ id: `${r.from}>${r.to}`, n: bendsOf(r.pts) }));
  return {
    edges: routes.length,
    maxBends: Math.max(0, ...bends.map((b) => b.n)),
    // An orthogonal route needs at most two bends per layer it crosses; more is a zigzag.
    zigzags: bends.filter((b) => b.n > 4).map((b) => `${b.id} (${b.n})`),
    detours: routes
      .filter((r) => detourOf(r.pts) > 1.5)
      .map((r) => `${r.from}>${r.to} (x${detourOf(r.pts).toFixed(2)})`),
    backtracks: routes.filter((r) => backtracks(r.pts, 1)).map((r) => `${r.from}>${r.to}`),
    crossings: crossings(routes).map((c) => `${c.a} x ${c.b}`),
  };
}

/** Opens the map; reports the page's horizontal overflow and whether the button took a normal click. */
async function openMap(
  page: Page,
  base: string,
  id: string,
): Promise<{ pageOverflowPx: number; buttonBlocked: boolean }> {
  await page.goto(`${base}/d/${id}`);
  const button = page.getByRole("button", { name: "Ver el mapa" });
  await button.waitFor({ timeout: 15_000 });
  const pageOverflowPx = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  let buttonBlocked = false;
  try {
    await button.click({ timeout: 5000 });
  } catch {
    // Something covers the button (Playwright names it in its log): note it and open the map anyway.
    buttonBlocked = true;
    await button.click({ force: true });
  }
  await page.getByRole("group", { name: "Mapa del recorrido por el INE" }).waitFor({ state: "visible" });
  // On a phone the sheet opens under the pointer that pressed the button: move it off the map so no
  // station is left hovered (and the rest dimmed) in the screenshot.
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.fonts.ready);
  // The panel's settle (shown(), label measuring and relayout) runs up to ~320 ms after opening.
  await page.waitForTimeout(700);
  return { pageOverflowPx, buttonBlocked };
}

async function shoot(browser: Browser, base: string, r: BenchRecord, shots: string): Promise<VisualRecord> {
  const d = r.dictamen as NonNullable<BenchRecord["dictamen"]>;
  const views: ViewResult[] = [];
  const details: DetailResult[] = [];
  let routes: VisualRecord["routes"] = null;
  for (const vp of VIEWPORTS)
    for (const theme of THEMES) {
      const ctx = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        colorScheme: theme,
        reducedMotion: "reduce",
        deviceScaleFactor: 1,
        ...(vp.width < 768 ? { isMobile: true, hasTouch: true } : {}),
      });
      // tsx keeps function names with a `__name` helper the page does not have.
      await ctx.addInitScript({ content: "globalThis.__name = (f) => f;" });
      const page = await ctx.newPage();
      // Fonts load as for a reader; nothing else leaves the machine.
      await page.route(
        (url) =>
          !["127.0.0.1", "localhost", "fonts.googleapis.com", "fonts.gstatic.com"].includes(url.hostname),
        (route) => route.abort(),
      );
      const shot = `shots/${r.claim.id}-${vp.name}-${theme}.png`;
      try {
        const opened = await openMap(page, base, d.id);
        const m = await page.evaluate(measureInPage);
        await page.screenshot({ path: join(shots, "..", shot) });
        views.push({ viewport: vp.name, theme, shot, ...analyse(m), ...opened });
        if (vp.name === "1440" && theme === "light") routes = routesOf(m);
        if (theme === "light") {
          // The details of a cited station (or the first one) float over the bottom of the map.
          const target =
            m.stations.find((s) => s.cited && s.id !== "verdict") ??
            m.stations.find((s) => s.id !== "verdict");
          if (target) {
            await page.locator(`.trace .st[data-id="${target.id}"]`).click({ force: true });
            await page
              .getByRole("region", {
                name: /^(Dato|Datos|Serie|Tabla|Operación|Cálculo|Valor)/,
              })
              .first()
              .waitFor({ timeout: 3000 })
              .catch(() => {});
            await page.waitForTimeout(500);
            const after = await page.evaluate(measureInPage);
            const dock = await page.evaluate(() => {
              const el =
                document.querySelector(".station-dock .station") ?? document.querySelector(".station-dock");
              if (!el) return null;
              const b = el.getBoundingClientRect();
              return b.height > 0 ? { x: b.left, y: b.top, w: b.width, h: b.height } : null;
            });
            const covers = (b: Box) =>
              dock !== null &&
              b.x < dock.x + dock.w &&
              b.x + b.w > dock.x &&
              b.y < dock.y + dock.h &&
              b.y + b.h > dock.y;
            const visible = after.stations.filter((s) => inside(s.box, after.view, 1));
            const sel = after.stations.find((s) => s.id === target.id);
            const detailShot = `shots/${r.claim.id}-${vp.name}-detail.png`;
            await page.screenshot({ path: join(shots, "..", detailShot) });
            details.push({
              viewport: vp.name,
              shot: detailShot,
              selected: target.id,
              selectedCovered: sel ? covers(sel.box) || !inside(sel.box, after.view, 1) : true,
              covered: visible.filter((s) => covers(s.box)).map((s) => s.id),
              dock,
            });
          }
        }
      } catch (e) {
        await page.screenshot({ path: join(shots, "..", shot) }).catch(() => {});
        views.push({
          viewport: vp.name,
          theme,
          shot,
          zoom: 0,
          zoomText: "",
          screens: 0,
          offscreen: [],
          terminusVisible: false,
          truncated: [],
          labelsCut: [],
          labelOverlaps: [],
          labelLine: [],
          smallText: 0,
          minFontPx: 0,
          stations: 0,
          error: e instanceof Error ? (e.message.split("\n")[0] ?? e.message) : String(e),
        });
      } finally {
        await ctx.close();
      }
    }
  return { id: r.claim.id, dictamenId: d.id, views, details, routes };
}

export async function runVisual(argv: readonly string[]): Promise<void> {
  const option = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (!existsSync(join(ROOT, "dist/composition/main.js")) || !existsSync(join(ROOT, "web/dist/index.html")))
    throw new Error("Build first: pnpm build");
  const dir = runDir(option("date"));
  const only = option("only")?.split(",");
  const records = loadRecords(dir).filter((r) => r.dictamen && (!only || only.includes(r.claim.id)));
  const shots = join(dir, "shots");
  mkdirSync(shots, { recursive: true });

  // A throwaway database holding exactly this run's dictámenes, written through the real adapter.
  const db = join(dir, "bench.db");
  for (const f of [db, `${db}-wal`, `${db}-shm`]) rmSync(f, { force: true });
  const repo = new SqliteDictamenRepository(db);
  for (const r of records) await repo.save(r.dictamen as NonNullable<BenchRecord["dictamen"]>);
  repo.close();

  const port = await freePort();
  if (port === 8787) throw new Error("refusing port 8787");
  // Only what the offline server needs: no key from the caller's environment reaches it.
  const server = spawn(process.execPath, ["dist/composition/main.js"], {
    cwd: ROOT,
    env: { PATH: process.env.PATH ?? "", JOVELLANOS_OFFLINE: "1", DATABASE_PATH: db, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const base = `http://127.0.0.1:${port}`;
  let browser: Browser | undefined;
  try {
    await waitHealthy(`${base}/api/health`, server);
    browser = await chromium.launch();
    const parallel = Math.min(3, Math.max(1, Number(option("parallel") ?? 3) || 3));
    const results: VisualRecord[] = [];
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(parallel, records.length) }, async () => {
        while (next < records.length) {
          const r = records[next++];
          if (!r) return;
          const v = await shoot(browser as Browser, base, r, shots);
          results.push(v);
          const worst = v.views.reduce((a, b) => (b.zoom < a.zoom ? b : a), v.views[0] as ViewResult);
          console.log(
            `${r.claim.id.padEnd(40)} min zoom ${worst.zoom.toFixed(2)} (${worst.viewport}) ` +
              `off-screen ${Math.max(...v.views.map((x) => x.offscreen.length))} overlaps ${Math.max(...v.views.map((x) => x.labelOverlaps.length))} ` +
              `crossings ${v.routes?.crossings.length ?? "?"}${v.views.some((x) => x.error) ? "  ERROR" : ""}`,
          );
        }
      }),
    );
    results.sort((a, b) => a.id.localeCompare(b.id));
    writeFileSync(join(dir, "_visual.json"), `${JSON.stringify(results, null, 1)}\n`);
    console.log(`Saved ${join(dir, "_visual.json")} and ${results.length * 8} screenshots under ${shots}`);
  } finally {
    await browser?.close();
    server.kill("SIGTERM");
    await new Promise((r) => server.once("exit", r));
  }
}
