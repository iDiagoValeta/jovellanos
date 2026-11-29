import { h, s } from "../dom";
import { figure, numPart, unitPart } from "../format";
import type { PanelContent } from "../shell/panel";
import type { GNode, Graph } from "../trace/graph";
import { obsId, routeBack } from "../trace/graph";
import { createTraceMap, marker, routeText } from "../trace/render";
import type { Dictamen } from "../types";
import { extLink } from "./answer";

const KIND_NAME: Record<string, string> = {
  operation: "Operación estadística",
  table: "Tabla",
  variable: "Valor elegido",
  series: "Serie",
  observation: "Dato",
  calculation: "Cálculo",
};

function row(term: string, ...value: (Node | string | null)[]): HTMLElement {
  return h("div", null, h("dt", null, term), h("dd", null, ...value));
}

/** Source details of one station: what it is, its codes, its value and the notary's status. */
function detail(node: GNode, graph: Graph, d: Dictamen | null, close: () => void): HTMLElement {
  const dl = h("dl", { class: "facts" });
  const cite = d?.citations.find((c) => obsId(c.observation.seriesCode, c.observation.period) === node.id);
  const name = node.kind === "observation" ? (cite?.observation.seriesName ?? null) : node.label;
  if (node.code && node.kind !== "observation")
    dl.append(row("Código", h("span", { class: "mono" }, node.code)));
  if (node.members) {
    dl.append(row("Periodos", h("span", { class: "mono" }, node.period ?? node.label)));
    dl.append(row("Datos", String(node.members.length)));
  } else if (node.kind === "observation") {
    // Walk back along the line: earlier observations of the series come before it.
    let seriesNode: GNode | undefined;
    for (let cur = node.id, hops = 0; !seriesNode && hops < 40; hops++) {
      const from = graph.edges.find((e) => e.to === cur)?.from;
      const prev = from ? graph.nodes.find((g) => g.id === from) : undefined;
      if (!prev) break;
      if (prev.kind === "series") seriesNode = prev;
      cur = prev.id;
    }
    const sc = seriesNode?.code ?? cite?.observation.seriesCode;
    if (sc) dl.append(row("Serie", h("span", { class: "mono" }, sc)));
    dl.append(row("Periodo", h("span", { class: "mono" }, node.period ?? node.label)));
    if (cite) {
      const f = figure(cite.observation, cite.observation.value);
      dl.append(
        row(
          "Valor",
          h("strong", { class: "mono" }, numPart(f)),
          unitPart(f) ? ` ${unitPart(f)}` : null,
          f.exact ? h("span", { class: "mono faint" }, ` (${f.exact})`) : null,
        ),
      );
    } else if (node.valueText) dl.append(row("Valor", h("strong", { class: "mono" }, node.valueText)));
    dl.append(
      row(
        "Fedatario",
        node.status === "ok"
          ? "Comprobada con la API del INE"
          : node.status === "ko"
            ? "No coincide con la API del INE"
            : node.status === "pending"
              ? "Comprobando…"
              : node.cited
                ? "Pendiente"
                : "Consultada, sin citar en el dictamen",
      ),
    );
    if (!cite && seriesNode) dl.append(row("Nombre", seriesNode.label));
  }
  if (node.kind === "calculation" && node.valueText)
    dl.append(row("Resultado", h("strong", { class: "mono" }, node.valueText)));
  const links = h("p", { class: "links" });
  if (cite) links.append(extLink(cite.ineUrl, "INEbase"), extLink(cite.apiUrl, "API"));
  else if (node.kind === "table" && node.code)
    links.append(
      extLink(`https://www.ine.es/jaxiT3/Tabla.htm?t=${encodeURIComponent(node.code)}`, "INEbase"),
    );
  const closeBtn = h("button", { type: "button", class: "text-action" }, "Cerrar");
  closeBtn.addEventListener("click", close);
  return h(
    "section",
    {
      class: "station",
      "aria-label": `${KIND_NAME[node.kind] ?? "Estación"}: ${node.label}`,
      tabindex: "-1",
    },
    h("p", { class: "label" }, KIND_NAME[node.kind] ?? "Estación"),
    name ? h("p", { class: "station-name" }, name) : null,
    cite?.note ? h("p", { class: "station-note" }, cite.note) : null,
    dl,
    node.members
      ? h(
          "ul",
          { class: "members", "aria-label": "Datos agrupados" },
          ...node.members.map((m) =>
            h(
              "li",
              null,
              h("span", { class: "mono" }, m.period ?? m.label),
              " ",
              h("strong", { class: "mono" }, m.valueText ?? ""),
            ),
          ),
        )
      : null,
    h("div", { class: "station-actions" }, links.childElementCount > 0 ? links : null, closeBtn),
  );
}

/** One glyph of the legend, drawn with the map's own markers so the two can never disagree. */
function glyph(draw: SVGElement | null, line?: "solid" | "dashed"): SVGElement {
  const g = s("svg", {
    viewBox: "-16 -12 32 24",
    width: 28,
    height: 21,
    "aria-hidden": "true",
    class: "glyph",
  });
  if (line)
    g.append(
      s("path", {
        d: "M-15 0H15",
        class: `seg${line === "dashed" ? " dashed" : ""}`,
        // A dotted line is drawn in real pixels; only solid ones use pathLength (for the draw-in).
        pathLength: line === "dashed" ? undefined : 1,
      }),
    );
  if (draw) g.append(draw);
  return g;
}

function legend(): HTMLElement {
  const base = { ops: ["X"], cited: false } as const;
  const items: [SVGElement, string][] = [
    [glyph(null, "solid"), "Línea: el camino por una operación del INE"],
    [glyph(marker(null, { ...base, kind: "operation" }, true)), "Operación, donde empieza una línea"],
    [glyph(marker(null, { ...base, kind: "table" }, true)), "Tabla abierta"],
    [glyph(marker(null, { ...base, kind: "variable" }, true)), "Valor elegido para filtrar"],
    [glyph(marker(null, { ...base, kind: "series" }, true)), "Serie de datos"],
    [
      glyph(marker(null, { ...base, kind: "series", quiet: true }, true)),
      "Serie consultada sin ninguna cifra citada",
    ],
    [
      glyph(marker(null, { ...base, kind: "observation", cited: true, status: "ok" }, true)),
      "Cifra citada y comprobada con la API",
    ],
    [glyph(marker(null, { ...base, kind: "observation" }, true)), "Dato consultado, sin citar"],
    [
      glyph(marker(null, { ...base, kind: "observation", members: [0, 0] }, true)),
      "Varios datos consultados sin citar, agrupados",
    ],
    [glyph(marker(null, { ...base, kind: "calculation" }, true)), "Cálculo sobre cifras citadas"],
    [glyph(marker(null, { ...base, kind: "verdict" }, true)), "Final de línea: el veredicto"],
    [glyph(null, "dashed"), "Recorrido que no llega a ninguna cifra"],
  ];
  for (const [g] of items)
    g.querySelector<SVGElement>(".m.k-verdict")?.style.setProperty("--v", "var(--ink)");
  const list = h("ul", { class: "legend-list" });
  for (const [g, text] of items) list.append(h("li", null, g, h("span", null, text)));
  return h(
    "details",
    { class: "legend" },
    h("summary", null, "Leyenda"),
    list,
    h(
      "div",
      { class: "legend-help" },
      h(
        "p",
        null,
        "Arrastra para moverte, usa la rueda o pellizca para acercar. Toca una estación para ver su fuente.",
      ),
      h(
        "p",
        null,
        "Con el veredicto, el mapa muestra todos los datos consultados, citados o no. Solo quedan fuera las operaciones y tablas que no dieron ningún dato. «Ajustar» muestra el mapa entero.",
      ),
    ),
  );
}

export interface Investigation {
  content: PanelContent;
  update(graph: Graph, dictamen: Dictamen | null, live: boolean): void;
  /** Selects a station (from a source in the answer) and shows its details. */
  pick(id: string): void;
  destroy(): void;
}

/**
 * The panel's content: toolbar, the map (fitted, zoomable, pannable), the selected station's source
 * details and the legend. `onMark` reports the citation refs to highlight in the answer.
 */
export function createInvestigation(
  onMark: (focus: string | null, graph: Graph | null) => void,
): Investigation {
  let graph: Graph | null = null;
  let dictamen: Dictamen | null = null;
  let pinned: string | null = null;
  let hovered: string | null = null;

  const route = h("p", { class: "visually-hidden", id: "route-text" });
  const dock = h("div", { class: "station-dock" });
  const zoomText = h("span", { class: "zoom-level mono", "aria-hidden": "true" }, "100 %");

  const apply = () => {
    if (!graph) return;
    const focus = hovered ?? pinned;
    map.emphasise(focus ? routeBack(graph, focus) : null);
    map.select(pinned);
    onMark(focus, graph);
  };
  const choose = (id: string | null, focusDetails = false) => {
    pinned = id;
    const node = id && graph ? graph.nodes.find((g) => g.id === id) : null;
    if (node && graph && node.kind !== "verdict") {
      const box = detail(node, graph, dictamen, () => {
        const back = map.node(node.id);
        choose(null);
        back?.focus({ preventScroll: true });
      });
      // A live update rebuilds the open details: a reader reading them keeps the focus there.
      const hadFocus = dock.contains(document.activeElement);
      dock.replaceChildren(box);
      dock.hidden = false;
      if (hadFocus) box.focus({ preventScroll: true });
      // The details come after the toolbar in the page: a keyboard user is taken to them, and back
      // to the station with Esc or "Cerrar".
      if (focusDetails) box.focus({ preventScroll: true });
    } else {
      dock.replaceChildren();
      dock.hidden = true;
      map.cover(0);
    }
    apply();
  };
  const map = createTraceMap({
    onSelect: (id, byKeyboard) => choose(id, byKeyboard),
    onHover: (id) => {
      hovered = id;
      apply();
    },
    onZoom: (k) => {
      zoomText.textContent = `${Math.round(k * 100)} %`;
    },
  });
  map.el.setAttribute("role", "group");
  map.el.setAttribute("aria-label", "Mapa del recorrido por el INE");
  map.el.setAttribute("aria-describedby", "route-text");
  dock.hidden = true;

  const tool = (label: string, text: string, run: () => void) => {
    const b = h("button", { type: "button", class: "tool", "aria-label": label, title: label }, text);
    b.addEventListener("click", run);
    return b;
  };
  const toolbar = h(
    "div",
    { class: "map-tools", role: "toolbar", "aria-label": "Ampliación del mapa" },
    tool("Alejar", "−", () => map.zoom(0.8)),
    zoomText,
    tool("Acercar", "+", () => map.zoom(1.25)),
    h("button", { type: "button", class: "tool wide", title: "Ver el mapa entero" }, "Ajustar"),
  );
  toolbar.lastElementChild?.addEventListener("click", () => map.fit());

  // Toolbar, legend and station details float over the map instead of taking its height, so opening
  // them never resizes or reflows it; the map only keeps the selected station out from under them.
  map.el.append(h("div", { class: "map-top" }, legend(), toolbar), dock);
  new ResizeObserver(() => map.cover(dock.hidden ? 0 : dock.offsetHeight + 16)).observe(dock);
  const body = h("div", { class: "investigation" }, route, map.el);

  return {
    content: {
      body,
      escape() {
        const key = body.querySelector<HTMLDetailsElement>("details.legend[open]");
        if (key) {
          key.open = false;
          key.querySelector("summary")?.focus({ preventScroll: true });
          return true;
        }
        if (!pinned) return false;
        const back = map.node(pinned);
        choose(null);
        back?.focus({ preventScroll: true });
        return true;
      },
      shown: () => map.resized(),
    },
    update(g, d, live) {
      graph = g;
      dictamen = d;
      map.update(g, live);
      route.textContent = routeText(g);
      if (pinned && !g.nodes.some((n) => n.id === pinned)) choose(null);
      else if (pinned) choose(pinned);
      else apply();
    },
    pick(id) {
      choose(id);
      map.reveal(id);
      requestAnimationFrame(() =>
        dock.querySelector<HTMLElement>(".station")?.focus({ preventScroll: true }),
      );
    },
    destroy: () => map.destroy(),
  };
}
