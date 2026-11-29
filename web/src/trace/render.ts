import { h, s } from "../dom";
import { shortName, VERDICT_LABEL } from "../format";
import type { GKind, GNode, Graph, Status } from "./graph";
import { routeBack, splitLabel, VERDICT_ID } from "./graph";
import type { Layout, Placed } from "./layout";
import { heightKey, layout } from "./layout";
import type { Insets, Rect, View } from "./viewport";
import { fitView, pan, reveal, wholeView, zoomAt } from "./viewport";

const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** CSS colour of the line a station or edge belongs to: its operation, or ink when it joins several. */
function inkOf(graph: Graph, ops: readonly string[]): string {
  const only = ops.length === 1 ? graph.lines.get(ops[0] as string) : undefined;
  return only === undefined ? "var(--ink)" : `var(--l${only})`;
}

/** What a marker depends on: a station of the graph, or a sample for the legend. */
export interface MarkerSpec {
  kind: GKind;
  ops: readonly string[];
  cited: boolean;
  status?: Status | undefined;
  ghost?: boolean | undefined;
  members?: readonly unknown[] | undefined;
  quiet?: boolean | undefined;
}

/**
 * The marker of one station. Grammar (also drawn in the legend): big ring = operation (start of a
 * line), small ring = table, tick = chosen value, double ring = series or calculation, filled dot with
 * a check = cited figure the notary verified, small open ring = observation consulted but not cited,
 * diamond = the verdict terminus.
 */
export function marker(graph: Graph | null, n: MarkerSpec, horizontal: boolean): SVGElement {
  const c = graph ? inkOf(graph, n.ops) : "var(--ink)";
  const g = s("g", { class: `m k-${n.kind}${n.cited ? " cited" : ""}` });
  switch (n.kind) {
    case "operation":
      g.append(s("circle", { r: 10, fill: "var(--bg)", stroke: c, "stroke-width": 4.5 }));
      break;
    case "table":
      g.append(s("circle", { r: 6, fill: "var(--bg)", stroke: c, "stroke-width": 3 }));
      break;
    case "variable":
      g.append(
        s("rect", {
          x: horizontal ? -1.75 : -7,
          y: horizontal ? -7 : -1.75,
          width: horizontal ? 3.5 : 14,
          height: horizontal ? 14 : 3.5,
          fill: c,
        }),
      );
      break;
    case "series":
      g.append(
        s("circle", {
          r: 8,
          fill: "var(--bg)",
          stroke: "var(--ink)",
          "stroke-width": 2.75,
          ...(n.quiet ? { class: "quiet" } : {}),
        }),
      );
      break;
    case "calculation":
      g.append(
        s("circle", { r: 10, fill: "var(--bg)", stroke: "var(--ink)", "stroke-width": 3 }),
        s("circle", { r: 3, fill: "var(--ink)" }),
      );
      break;
    case "observation":
      if (n.members)
        g.append(
          s("circle", { r: 6, fill: "var(--bg)", stroke: c, "stroke-width": 2.5, class: "quiet" }),
          s("circle", { r: 1.8, fill: c, class: "quiet" }),
        );
      else if (n.status === "ok")
        g.append(
          s("circle", { r: 9.5, fill: c }),
          s("path", {
            d: "M-3.8 0.2L-1.1 3.1 4.2 -3.2",
            fill: "none",
            stroke: "var(--bg)",
            "stroke-width": 2.2,
          }),
        );
      else if (n.status === "ko")
        g.append(
          s("circle", { r: 9.5, fill: "var(--bg)", stroke: "var(--ink)", "stroke-width": 2.75 }),
          s("path", { d: "M-3 -3L3 3M3 -3L-3 3", fill: "none", stroke: "var(--ink)", "stroke-width": 2.2 }),
        );
      else if (n.status === "pending")
        g.append(
          s("circle", { r: 8, fill: "var(--bg)", stroke: c, "stroke-width": 2.5, "stroke-dasharray": "3 3" }),
        );
      // An uncited observation is a small open stop, quieter than a cited one but clearly a station.
      else g.append(s("circle", { r: 5, fill: "var(--bg)", stroke: c, "stroke-width": 2.5, class: "quiet" }));
      break;
    case "verdict":
      if (n.ghost)
        g.append(
          s("path", {
            d: "M0 -13L13 0 0 13 -13 0Z",
            fill: "var(--bg)",
            stroke: "var(--faint)",
            "stroke-width": 2,
            "stroke-dasharray": "3 4",
          }),
        );
      // The same glyph as the verdict's mark in the answer and the history (see style.css): a solid
      // diamond, a cross, a half-filled diamond or a hollow one, chosen by the verdict's class.
      else
        g.append(
          s("circle", { r: 15, class: "vt-bg" }),
          s("path", { d: "M0 -15L15 0 0 15 -15 0Z", class: "vt-dia" }),
          s("path", { d: "M0 -15L15 0 0 15Z", class: "vt-half" }),
          s("path", { d: "M-11 -11L11 11M11 -11L-11 11", class: "vt-cross" }),
        );
      break;
  }
  return g;
}

function setPos(el: HTMLElement | SVGElement, x: number, y: number) {
  if (el instanceof SVGElement) el.setAttribute("transform", `translate(${x} ${y})`);
  else {
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
  }
}

/**
 * Station names longer than this are cut at a word and end in "…" on the map, so one name (a CNAE
 * branch ran to eleven lines) cannot make the map taller than the panel; the station's details, its
 * tooltip and its accessible name keep the full text.
 */
export const NAME_MAX = 56;

/** The part of a name the map shows and the rest, cut at a word; `rest` is empty when it fits. */
export function clipParts(text: string, max = NAME_MAX): { shown: string; rest: string } {
  if (text.length <= max) return { shown: text, rest: "" };
  const cut = text.slice(0, max - 1);
  const word = cut.lastIndexOf(" ");
  const shown = (word > max / 2 ? cut.slice(0, word) : cut).replace(/[\s.,;:(–-]+$/, "");
  return { shown, rest: text.slice(shown.length) };
}

export function clip(text: string, max = NAME_MAX): string {
  const { shown, rest } = clipParts(text, max);
  return rest ? `${shown}\u2026` : shown;
}

/**
 * A station name as the map shows it: cut, with the ellipsis hidden from screen readers. The rest
 * of the name follows the label in a visually hidden span (see `place`), so the accessible name is
 * the full name and starts with the visible text, and nothing hidden sits inside the drawn label.
 */
function nameSpan(cls: string, text: string): HTMLElement {
  const { shown, rest } = clipParts(text);
  return rest
    ? h("span", { class: cls }, shown, h("span", { "aria-hidden": "true" }, "\u2026"))
    : h("span", { class: cls }, text);
}

/** The name a station shows, before clipping. */
function nameOf(n: GNode): string {
  if (n.kind === "variable") return splitLabel(n.label).name;
  if (n.kind === "operation") {
    const tail = ` (${n.code ?? ""})`;
    return n.code && n.label.endsWith(tail) ? n.label.slice(0, -tail.length) : n.label;
  }
  return n.kind === "series" ? shortName(n.label) : n.label;
}

/** Whether the map shows a station's name cut (its full text is then its tooltip). */
const clipped = (n: GNode): boolean =>
  n.kind !== "observation" && n.kind !== "calculation" && clip(nameOf(n)) !== nameOf(n);

/** Label of a station: a mono caption (code, period, dimension) over the name or the figure. */
function labelOf(n: GNode): HTMLElement {
  const lb = h("span", { class: "lb" });
  if (n.kind === "observation" && n.members) {
    lb.append(
      h("span", { class: "cap wrap" }, n.period ?? n.label),
      h("span", { class: "nm quiet-name" }, n.valueText ?? ""),
    );
    return lb;
  }
  if (n.kind === "observation") {
    lb.append(
      h("span", { class: "cap" }, n.period ?? n.label),
      h("span", { class: "nm fig" }, n.valueText ?? ""),
    );
    return lb;
  }
  if (n.kind === "calculation") {
    lb.append(h("span", { class: "cap" }, n.label), h("span", { class: "nm fig" }, n.valueText ?? ""));
    return lb;
  }
  if (n.kind === "variable") {
    const { caption } = splitLabel(n.label);
    lb.append(h("span", { class: "cap" }, caption ?? "Valor"), nameSpan("nm", nameOf(n)));
    return lb;
  }
  if (n.kind === "operation") {
    lb.append(h("span", { class: "cap" }, n.code ?? "Operación"), nameSpan("nm op", nameOf(n)));
    return lb;
  }
  // Series names end in totals that say little; the full name is in the station's details.
  lb.append(h("span", { class: "cap" }, n.code ?? ""), nameSpan("nm", nameOf(n)));
  return lb;
}

const KIND_WORD: Record<string, string> = {
  operation: "Operación",
  table: "Tabla",
  variable: "Valor elegido",
  series: "Serie",
  observation: "Dato",
  calculation: "Cálculo",
};

/** Spoken after the visible text of a labelled station: what kind it is and the notary's verdict. */
const hiddenKind = (n: GNode): string =>
  `, ${n.members ? "Datos sin citar" : (KIND_WORD[n.kind] ?? "")}${n.status === "ok" ? ", comprobado" : n.status === "ko" ? ", no coincide" : ""}`;

export function describe(n: GNode): string {
  switch (n.kind) {
    case "operation":
      return `Operación ${n.code ?? ""}: ${n.label}`;
    case "table":
      return `Tabla ${n.code ?? ""}: ${n.label}`;
    case "variable":
      return `Valor elegido, ${n.label}`;
    case "series":
      return `Serie ${n.code ?? ""}: ${n.label}`;
    case "observation":
      if (n.members) return `Datos sin citar ${n.period ?? ""}: ${n.members.length}`;
      return `Dato ${n.period ?? ""}: ${n.valueText ?? ""}${n.status === "ok" ? ", comprobado" : n.status === "ko" ? ", no coincide" : ", sin citar"}`;
    case "calculation":
      return `Cálculo, ${n.label}: ${n.valueText ?? ""}`;
    default:
      return n.label;
  }
}

/** Sentence for screen readers: the route, operation by operation, ending at the verdict. */
export function routeText(graph: Graph): string {
  const kids = new Map<string, string[]>();
  for (const e of graph.edges) kids.set(e.from, [...(kids.get(e.from) ?? []), e.to]);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const out: string[] = [];
  for (const n of graph.nodes) {
    if (n.kind === "operation") {
      const tables = (kids.get(n.id) ?? [])
        .map((t) => byId.get(t))
        .filter((t): t is GNode => t?.kind === "table");
      const cited = graph.nodes.filter(
        (o) => o.kind === "observation" && o.cited && o.ops.includes(n.id.slice(3)),
      );
      out.push(
        `Operación ${n.label}${tables.length ? `, tabla ${tables.map((t) => t.code).join(" y ")}` : ""}${
          cited.length ? `, cifras citadas: ${cited.map((o) => `${o.period} ${o.valueText}`).join("; ")}` : ""
        }.`,
      );
    }
  }
  const v = graph.final;
  out.push(
    v
      ? `Termina en el veredicto: ${VERDICT_LABEL[v.verdict]}.`
      : "El veredicto llegará al final del recorrido.",
  );
  return out.join(" ");
}

export interface TraceMap {
  el: HTMLElement;
  /** Redraws for a new graph. While `live`, the stations of the newest step glow and the view follows them. */
  update(graph: Graph, live: boolean): void;
  /** Stations to emphasise, with their route; null clears. */
  emphasise(route: { nodes: Set<string>; edges: Set<string> } | null): void;
  select(id: string | null): void;
  node(id: string): HTMLElement | null;
  /** Pans so the station is on screen. */
  reveal(id: string): void;
  /** Back to the default view: the whole map when it is legible that way. */
  fit(): void;
  zoom(factor: number): void;
  /** The container changed size (panel opened, window resized). */
  resized(): void;
  /** Height covered at the bottom by the floating station details (0 when closed). */
  cover(bottom: number): void;
  clear(): void;
  destroy(): void;
}

export function createTraceMap(opts: {
  /** `byKeyboard`: activated with Enter or Space (or by assistive technology), not a pointer. */
  onSelect(id: string | null, byKeyboard: boolean): void;
  onHover(id: string | null): void;
  /** Reports the zoom level, for the toolbar. */
  onZoom?(k: number): void;
}): TraceMap {
  const svg = s("svg", { class: "trace-svg", "aria-hidden": "true", focusable: "false" });
  const haloLayer = s("g", { class: "halos" });
  const edgeLayer = s("g", { class: "edges" });
  const markLayer = s("g", { class: "marks" });
  // The sparks of the newest stations ring over the lines, under the markers.
  svg.append(edgeLayer, haloLayer, markLayer);
  const inner = h("div", { class: "trace-inner" }, svg);
  const view = h("div", { class: "trace-view" }, inner);
  const root = h("div", { class: "trace" }, view);

  let graph: Graph | null = null;
  let lay: Layout | null = null;
  let live = false;
  // The panel is always taller than wide (a column, or a phone sheet): the map flows top to bottom
  // and never switches direction when something opens or closes.
  const horizontal = false;
  // The toolbar has its own strip above the map; only the station details float over it (bottom).
  let insets: Insets = { top: 0, bottom: 0 };
  /** "Ajustar" was pressed: show the whole map whatever its scale, until the reader zooms or pans. */
  let whole = false;
  let selected: string | null = null;
  let vp: View = { k: 1, tx: 0, ty: 0 };
  /** True until the reader zooms or pans: the view then keeps fitting the map as it grows. */
  let auto = true;
  let follow: { x: number; y: number } | undefined;
  const marks = new Map<string, SVGElement>();
  const btns = new Map<string, HTMLElement>();
  const paths = new Map<string, SVGPathElement>();
  const halos = new Map<string, SVGElement>();
  let terminus: HTMLElement | null = null;
  let first = true;

  const size = () => ({ width: view.clientWidth || 360, height: view.clientHeight || 480 });
  const mapBox = () => ({ width: lay?.width ?? 1, height: lay?.height ?? 1 });

  // Where the view cuts the map, that side fades out; when the top is cut, a pinned label names the
  // operations the route starts from and brings them back on screen.
  const fades = (["t", "b", "l", "r"] as const).map((side) => {
    const el = h("div", { class: `fade f-${side}`, "aria-hidden": "true" });
    el.hidden = true;
    return [side, el] as const;
  });
  const origin = h("button", { type: "button", class: "origin" });
  origin.hidden = true;
  view.append(...fades.map(([, el]) => el), origin);
  const edges = () => {
    const box = size();
    const w = mapBox().width * vp.k;
    const ht = mapBox().height * vp.k;
    const cut = {
      t: vp.ty < -1,
      b: vp.ty + ht > box.height - insets.bottom + 1,
      l: vp.tx < -1,
      r: vp.tx + w > box.width + 1,
    };
    for (const [side, el] of fades) el.hidden = !cut[side];
    const above = (lay?.nodes ?? []).filter((p) => p.node.kind === "operation" && p.y * vp.k + vp.ty < 12);
    origin.hidden = above.length === 0;
    if (above.length > 0) {
      const names = above.map((p) => p.node.label).join("; ");
      origin.textContent = `\u2191 ${names}`;
      origin.setAttribute("aria-label", `Ver el origen del recorrido: ${names}`);
    }
  };
  origin.addEventListener("click", () => {
    vp = pan({ ...vp, ty: 24 }, 0, 0, mapBox(), size());
    auto = whole = false;
    apply(true);
  });

  const apply = (animate: boolean) => {
    inner.classList.toggle("glide", animate && !reduced());
    inner.style.transform = `translate(${vp.tx}px, ${vp.ty}px) scale(${vp.k})`;
    edges();
    opts.onZoom?.(vp.k);
  };

  const fade = (el: Element) => {
    if (first || reduced()) return;
    el.classList.add("enter");
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove("enter")));
  };

  /** Label heights measured so far, by station and width: rows are spaced so names never overlap. */
  const heights = new Map<string, number>();
  /** Measures the labels now in the page; true when one differs from what the layout assumed. */
  const measure = (l: Layout): boolean => {
    let changed = false;
    for (const pl of l.nodes) {
      const b = btns.get(pl.node.id);
      const lb = b?.classList.contains("lab") ? (b.firstElementChild as HTMLElement | null) : null;
      if (!lb?.offsetHeight) continue;
      const key = heightKey(pl.node.id, pl.labelW);
      const h = lb.offsetHeight + 4;
      if (Math.abs((heights.get(key) ?? -99) - h) >= 1) changed = true;
      heights.set(key, h);
    }
    return changed;
  };
  /** Width scale of the labels: the one whose layout fits the panel largest (see layout's widthScale). */
  let scale = 1;
  const SCALES = [0.7, 0.85, 1, 1.25, 1.6];
  const layoutAt = (widthScale: number, box: { width: number; height: number }) =>
    layout(graph as Graph, {
      horizontal,
      mini: false,
      available: Math.max(280, box.width - 48),
      labelHeights: heights,
      widthScale,
    });

  /**
   * What a finished map's verdict rests on, with its labels: the cited figures, the calculations and
   * the terminus with its word. The default view keeps it on screen when the map is not shown whole.
   */
  const focusOf = (l: Layout): Rect | undefined => {
    if (!graph?.final) return undefined;
    let x0 = Number.POSITIVE_INFINITY;
    let y0 = Number.POSITIVE_INFINITY;
    let x1 = Number.NEGATIVE_INFINITY;
    let y1 = Number.NEGATIVE_INFINITY;
    const add = (a: number, b: number, c: number, d: number) => {
      x0 = Math.min(x0, a);
      y0 = Math.min(y0, b);
      x1 = Math.max(x1, c);
      y1 = Math.max(y1, d);
    };
    for (const pl of l.nodes) {
      const n = pl.node;
      // The terminus word sits 26 px right of the diamond, centred on it (see .term).
      if (n.kind === "verdict") add(pl.x - 16, pl.y - 24, pl.x + 26 + Math.min(220, l.labelW), pl.y + 24);
      else if (n.cited) {
        const tall = heights.get(heightKey(n.id, pl.labelW)) ?? 40;
        add(pl.x - 14, pl.y - 14, pl.x + 16 + pl.labelW, Math.max(pl.y + 14, pl.y - 11 + tall));
      }
    }
    return Number.isFinite(x0) ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : undefined;
  };

  const draw = (fresh: Set<string>, pass = 0) => {
    if (!graph) return;
    const box = size();
    if (pass === 0) {
      // A lone column reads best with wide labels (fewer lines, a shorter map); a fan-out with narrow
      // ones. Try a few and keep the one the default view shows largest; on a tie, the shorter map
      // (more of it on screen), then the wider labels.
      let best = -1;
      let bestHeight = Number.POSITIVE_INFINITY;
      for (const f of SCALES) {
        const l = layoutAt(f, box);
        const fit = whole ? wholeView(l, box, insets) : fitView(l, box, undefined, insets, focusOf(l));
        if (fit.k > best + 0.005 || (fit.k >= best - 0.005 && l.height <= bestHeight)) {
          best = Math.max(best, fit.k);
          bestHeight = l.height;
          scale = f;
        }
      }
    }
    lay = layoutAt(scale, box);
    svg.setAttribute("width", String(lay.width));
    svg.setAttribute("height", String(lay.height));
    inner.style.width = `${lay.width}px`;
    inner.style.height = `${lay.height}px`;
    root.classList.toggle("flow-h", horizontal);
    root.classList.toggle("flow-v", !horizontal);

    const livePaths = new Set<string>();
    for (const sg of lay.segs) {
      livePaths.add(sg.key);
      let p = paths.get(sg.key);
      if (!p) {
        p = s("path", { pathLength: 1 });
        paths.set(sg.key, p);
        edgeLayer.append(p);
        fade(p);
      }
      p.setAttribute("d", sg.d);
      // A dotted line is drawn in real pixels; pathLength (for the draw-in) would squash its dots
      // into a solid line on short segments.
      if (sg.dashed) p.removeAttribute("pathLength");
      else p.setAttribute("pathLength", "1");
      p.setAttribute("class", `seg${sg.dashed ? " dashed" : ""}${live && fresh.has(sg.to) ? " fresh" : ""}`);
      p.dataset.edge = `${sg.from}>${sg.to}`;
      p.style.setProperty("--c", sg.dashed ? "var(--faint)" : inkOf(graph, sg.ops));
    }
    for (const [key, p] of paths)
      if (!livePaths.has(key)) {
        p.remove();
        paths.delete(key);
      }

    const ids = new Set<string>();
    follow = undefined;
    for (const pl of lay.nodes) {
      ids.add(pl.node.id);
      place(pl, lay);
      if (fresh.has(pl.node.id)) follow = { x: pl.x, y: pl.y };
    }
    for (const [id, m] of marks)
      if (!ids.has(id)) {
        m.remove();
        marks.delete(id);
        btns.get(id)?.remove();
        btns.delete(id);
      }
    if (!ids.has(VERDICT_ID)) {
      terminus?.remove();
      terminus = null;
    }

    // The agent's activity: only the stations of the newest step ignite, and only live. The group is
    // placed by its transform attribute; its rings animate their own CSS transform inside it.
    for (const [id, halo] of halos)
      if (!live || !fresh.has(id) || !ids.has(id)) {
        halo.remove();
        halos.delete(id);
      }
    if (live)
      for (const pl of lay.nodes) {
        if (!fresh.has(pl.node.id) || pl.node.kind === "verdict") continue;
        let halo = halos.get(pl.node.id);
        if (!halo) {
          halo = s("g", { class: "spark" });
          halo.append(
            s("circle", { r: 15, class: "spark-burst" }),
            s("circle", { r: 17, class: "spark-ring" }),
          );
          halos.set(pl.node.id, halo);
          haloLayer.append(halo);
        }
        setPos(halo, pl.x, pl.y);
      }
    // Labels are now in the page with their final widths: if their heights differ from the ones this
    // layout assumed, lay out once more with the measured ones (the text does not change, so it settles).
    if (measure(lay) && pass === 0) {
      draw(fresh, 1);
      return;
    }
    first = false;
  };

  const place = (pl: Placed, l: Layout) => {
    const n = pl.node;
    let m = marks.get(n.id);
    const sig = `${n.status ?? ""}|${n.ghost ? "g" : ""}|${n.kind}|${n.ops.join(",")}|${l.horizontal}|${graph?.lines.size}|${n.cited}|${n.quiet ? "q" : ""}`;
    if (!m || m.dataset.sig !== sig) {
      const next = marker(graph as Graph, n, l.horizontal);
      next.dataset.sig = sig;
      next.dataset.id = n.id;
      if (m) m.replaceWith(next);
      else {
        markLayer.append(next);
        fade(next);
      }
      m = next;
      marks.set(n.id, m);
    }
    if (n.kind === "verdict") {
      const v = graph?.final?.verdict;
      m.style.setProperty("--v", v ? `var(--v-${v})` : "var(--faint)");
      for (const k of ["justified", "unjustified", "misleading", "unverifiable"])
        m.classList.toggle(`vt-${k}`, v === k);
      setPos(m, pl.x, pl.y);
      placeTerminus(pl, l);
      return;
    }
    setPos(m, pl.x, pl.y);
    let b = btns.get(n.id);
    if (!b) {
      b = h("button", { type: "button", class: `st k-${n.kind}`, "data-id": n.id });
      b.addEventListener("click", (e) => opts.onSelect(n.id === selected ? null : n.id, e.detail === 0));
      // Touch has no hover: a tap must not leave the map dimmed around a "hovered" station, and a
      // focus that came from a tap is not a keyboard hover either.
      const btn = b;
      btn.addEventListener("pointerenter", (e) => {
        if (e.pointerType !== "touch") opts.onHover(n.id);
      });
      btn.addEventListener("pointerleave", (e) => {
        if (e.pointerType !== "touch") opts.onHover(null);
      });
      btn.addEventListener("focus", () => {
        if (btn.matches(":focus-visible")) opts.onHover(n.id);
      });
      btn.addEventListener("blur", () => opts.onHover(null));
      btns.set(n.id, b);
      inner.append(b);
      fade(b);
    }
    const text = describe(n);
    // A labelled station is named by its visible text (plus a hidden kind and status); unlabelled
    // stops get an explicit name and show it on hover.
    const cut = pl.labelled && clipped(n);
    if (pl.labelled) b.removeAttribute("aria-label");
    else b.setAttribute("aria-label", text);
    b.setAttribute("aria-pressed", n.id === selected ? "true" : "false");
    b.classList.toggle("lab", pl.labelled);
    b.classList.toggle("cited", n.cited);
    b.classList.toggle("quiet", n.quiet === true);
    b.title = pl.labelled && !cut ? "" : text;
    const rest = cut ? clipParts(nameOf(n)).rest : "";
    b.replaceChildren(
      ...(pl.labelled
        ? [labelOf(n), h("span", { class: "visually-hidden" }, `${rest}${hiddenKind(n)}`)]
        : []),
    );
    if (pl.labelled) (b.firstElementChild as HTMLElement | null)?.style.setProperty("--w", `${pl.labelW}px`);
    setPos(b, pl.x, pl.y);
  };

  const placeTerminus = (pl: Placed, l: Layout) => {
    if (!terminus) {
      terminus = h("div", { class: "term", "aria-hidden": "true" });
      inner.append(terminus);
      fade(terminus);
    }
    const v = graph?.final;
    terminus.classList.toggle("ghost", !v);
    // As wide as its word (the layout reserves the same room), so the box never runs off the map.
    const word = v ? Math.max(100, VERDICT_LABEL[v.verdict].length * 11) : 110;
    terminus.style.setProperty("--w", `${l.horizontal ? l.labelW : Math.min(220, l.labelW, word)}px`);
    const key = v ? v.verdict : "ghost";
    if (terminus.dataset.key !== key) {
      terminus.dataset.key = key;
      terminus.replaceChildren(
        h("span", { class: "cap" }, "Veredicto"),
        ...(v ? [h("span", { class: "vw" }, VERDICT_LABEL[v.verdict])] : []),
      );
    }
    setPos(terminus, pl.x, pl.y);
  };

  const refit = (animate: boolean) => {
    if (!lay) return;
    vp = whole
      ? wholeView(mapBox(), size(), insets)
      : fitView(mapBox(), size(), live ? follow : undefined, insets, lay ? focusOf(lay) : undefined);
    apply(animate);
  };

  // ---- pan and zoom: drag, wheel, pinch; a drag never counts as a click on a station ----
  const pointers = new Map<number, { x: number; y: number }>();
  let start: { x: number; y: number; vp: View } | null = null;
  let pinch: { d: number; mx: number; my: number; vp: View } | null = null;
  let moved = false;
  let swallow = false;
  const local = (e: { clientX: number; clientY: number }) => {
    const r = view.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  view.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    pointers.set(e.pointerId, local(e));
    if (pointers.size === 1) {
      start = { ...local(e), vp };
      moved = false;
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, vp };
      moved = true;
    }
  });
  view.addEventListener("pointermove", (e) => {
    if (!pointers.has(e.pointerId)) return;
    const p = local(e);
    pointers.set(e.pointerId, p);
    if (pinch && pointers.size >= 2) {
      const [a, b] = [...pointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const z = zoomAt(pinch.vp, d / pinch.d, pinch.mx, pinch.my, mapBox(), size());
      vp = pan(z, mx - pinch.mx, my - pinch.my, mapBox(), size());
      auto = whole = false;
      apply(false);
      return;
    }
    if (!start) return;
    const dx = p.x - start.x;
    const dy = p.y - start.y;
    if (!moved && Math.hypot(dx, dy) > 5) {
      moved = true;
      view.setPointerCapture(e.pointerId);
      view.classList.add("grabbing");
    }
    if (moved) {
      vp = pan(start.vp, dx, dy, mapBox(), size());
      auto = whole = false;
      apply(false);
    }
  });
  const release = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (pointers.size === 0) {
      if (moved) {
        swallow = true;
        window.setTimeout(() => {
          swallow = false;
        }, 0);
      }
      start = null;
      moved = false;
      view.classList.remove("grabbing");
    }
  };
  view.addEventListener("pointerup", release);
  view.addEventListener("pointercancel", release);
  view.addEventListener(
    "click",
    (e) => {
      if (!swallow) return;
      e.stopPropagation();
      e.preventDefault();
    },
    true,
  );
  view.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : 1;
      const p = local(e);
      vp = zoomAt(vp, Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.0015)), p.x, p.y, mapBox(), size());
      auto = whole = false;
      apply(false);
    },
    { passive: false },
  );
  // Keyboard: +, - and 0 while a station has focus; a focused station is always brought on screen.
  root.addEventListener("keydown", (e) => {
    if (e.key === "+" || e.key === "=") api.zoom(1.25);
    else if (e.key === "-") api.zoom(0.8);
    else if (e.key === "0") api.fit();
    else return;
    e.preventDefault();
  });
  root.addEventListener("focusin", (e) => {
    const id = (e.target as HTMLElement).dataset.id;
    if (id) api.reveal(id);
  });

  let lastBox = "";
  const ro = new ResizeObserver(() => {
    const box = size();
    const sig = `${box.width}x${box.height}`;
    if (sig === lastBox || box.width === 0) return;
    lastBox = sig;
    api.resized();
  });
  ro.observe(view);

  const api: TraceMap = {
    el: root,
    update(g, isLive) {
      const before = new Set(graph?.nodes.map((n) => n.id) ?? []);
      graph = g;
      live = isLive;
      const fresh = new Set(
        before.size === 0 && !isLive ? [] : g.nodes.filter((n) => !before.has(n.id)).map((n) => n.id),
      );
      draw(fresh);
      if (auto) refit(!first && before.size > 0);
    },
    emphasise(route) {
      root.classList.toggle("hl", route !== null);
      for (const [id, m] of marks) m.classList.toggle("on", route?.nodes.has(id) === true);
      for (const [id, b] of btns) b.classList.toggle("on", route?.nodes.has(id) === true);
      for (const p of paths.values())
        p.classList.toggle("on", route?.edges.has(p.dataset.edge ?? "") === true);
    },
    select(id) {
      selected = id;
      for (const [bid, b] of btns) {
        b.setAttribute("aria-pressed", bid === id ? "true" : "false");
        b.classList.toggle("sel", bid === id);
      }
      for (const [mid, m] of marks) m.classList.toggle("sel", mid === id);
    },
    node: (id) => btns.get(id) ?? null,
    reveal(id) {
      const pl = lay?.nodes.find((p) => p.node.id === id);
      if (!pl) return;
      const next = reveal(vp, pl.x, pl.y, mapBox(), size(), insets);
      if (next === vp) return;
      vp = next;
      auto = whole = false;
      apply(true);
    },
    fit() {
      // An explicit request: the whole map, with no legibility floor.
      auto = true;
      whole = true;
      refit(true);
    },
    zoom(factor) {
      const box = size();
      vp = zoomAt(vp, factor, box.width / 2, box.height / 2, mapBox(), box);
      auto = whole = false;
      apply(true);
    },
    cover(bottom) {
      if (Math.abs(bottom - insets.bottom) < 1) return;
      insets = { top: 0, bottom };
      // Keep the scale (shrinking the map to make room would shrink its text) and only move it so
      // the selected station sits above the details.
      if (selected) api.reveal(selected);
    },
    resized() {
      if (!graph) return;
      const box = size();
      // Label widths depend on the panel's width.
      draw(new Set());
      if (auto) refit(false);
      else {
        vp = pan(vp, 0, 0, mapBox(), box);
        apply(false);
      }
      // The selected station stays on screen when the details open under the map.
      if (selected) api.reveal(selected);
    },
    clear() {
      for (const el of [...marks.values(), ...paths.values(), ...btns.values(), ...halos.values()])
        el.remove();
      marks.clear();
      paths.clear();
      btns.clear();
      halos.clear();
      terminus?.remove();
      terminus = null;
      graph = null;
      lay = null;
      first = true;
      auto = true;
      whole = false;
    },
    destroy() {
      ro.disconnect();
    },
  };
  return api;
}

export { routeBack };
