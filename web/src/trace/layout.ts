import type { GKind, GNode, Graph } from "./graph";

/**
 * Deterministic layered layout of the trace graph, in two coordinates: `m` runs along the journey
 * (layer after layer) and `c` across it. Horizontal maps use (x, y) = (m, c); vertical ones (c, m).
 *
 *   1. layers: one per kind that is present (operation, table, variable, series, observation,
 *      calculation, verdict); an edge that skips a layer gets a dummy station in each layer it crosses
 *   2. order: barycentre sweeps down and up, stable on ties
 *   3. cross position: iterated isotonic regression pulls every station towards the mean of its
 *      neighbours while keeping the order and the room each station (and its label) needs
 *   4. routing: orthogonal segments with rounded corners; the vertical (cross) run of each edge sits in
 *      a channel between two layers, with fan-outs sharing one channel
 */

export interface Cfg {
  horizontal: boolean;
  /** Thumbnail: no labels, small spacing. */
  mini: boolean;
  /** Width the map may use (matters for the vertical flow, where labels need room). */
  available: number;
  /**
   * Measured height of each station's label at a given width, keyed `id|width` (vertical flow). Names
   * wrap instead of being cut, so a layer is spaced to fit its tallest label; a label not measured
   * at its width is estimated from its text.
   */
  labelHeights?: ReadonlyMap<string, number>;
  /** Scales the width labels may take (vertical flow), to trade a wider map for a shorter one. */
  widthScale?: number;
}

/** Key of a measured label height. */
export const heightKey = (id: string, width: number): string => `${id}|${width}`;

/** Rough height of a station's label at `width`, before it can be measured (serif 14 px, mono 11.5 px). */
function estimateHeight(n: GNode, width: number): number {
  const lines = (text: string, perChar: number) => Math.max(1, Math.ceil((text.length * perChar) / width));
  if (n.kind === "observation") return 16 + lines(n.valueText ?? "", 8.5) * 18;
  if (n.kind === "calculation") return lines(n.label, 8.4) * 15 + 18;
  return 16 + lines(n.label, 6.6) * 17;
}

export interface Placed {
  node: GNode;
  x: number;
  y: number;
  labelled: boolean;
  /** Width the station's label may use. */
  labelW: number;
}

export interface Seg {
  /** Stable across relayouts: "from>to@layer". */
  key: string;
  d: string;
  from: string;
  to: string;
  ops: string[];
  dashed: boolean;
}

export interface Layout {
  width: number;
  height: number;
  horizontal: boolean;
  nodes: Placed[];
  segs: Seg[];
  /** Vertical flow: width and height reserved for the verdict label beside the terminus. */
  labelW: number;
  /** Width of the labels of ordinary stations (vertical flow). */
  stationLabelW: number;
}

const ORDER: Record<GKind, number> = {
  operation: 0,
  table: 1,
  variable: 2,
  series: 3,
  observation: 4,
  calculation: 5,
  verdict: 6,
};

interface LN {
  id: string;
  real: GNode | null;
  layer: number;
  labelled: boolean;
  up: number;
  down: number;
  c: number;
  idx: number;
}

interface Piece {
  edge: number;
  from: LN;
  to: LN;
  c1: number;
  c2: number;
}

/** Isotonic regression (pool adjacent violators) with unit weights. */
function pav(values: number[]): number[] {
  const blocks: { sum: number; n: number }[] = [];
  for (const v of values) {
    blocks.push({ sum: v, n: 1 });
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1] as { sum: number; n: number };
      const a = blocks[blocks.length - 2] as { sum: number; n: number };
      if (a.sum / a.n <= b.sum / b.n) break;
      blocks.pop();
      a.sum += b.sum;
      a.n += b.n;
    }
  }
  return blocks.flatMap((b) => Array.from({ length: b.n }, () => b.sum / b.n));
}

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Calculations side by side in one row at most; more wrap onto the next rows. */
export const CALCS_PER_ROW = 3;

/** Distance of a side lane from its column, clear of the biggest marker (9.5 px), and between lanes. */
export const SIDE_LANE = 16;
const LANE_STEP = 6;
/** Lanes beside one column, at most (the gap to the labels of the column on its left). */
const MAX_LANES = 4;

export function layout(graph: Graph, cfg: Cfg): Layout {
  const H = cfg.horizontal;
  const mini = cfg.mini;
  const padM = mini ? 14 : H ? 36 : 28;
  const padC = mini ? 10 : 14;
  const stationLabelW = H ? 116 : Math.max(112, Math.min(170, Math.floor((cfg.available - 24) / 2.4) - 38));
  // The terminus is labelled with the verdict word only; the headline lives in the conversation.
  const verdictLabelW = H ? 140 : 0;

  const obsCount = graph.nodes.filter((n) => n.kind === "observation").length;
  const labelledOf = (n: GNode): boolean => {
    if (mini || n.kind === "verdict") return false;
    if (n.kind !== "observation") return true;
    // A finished map names every observation station (uncited runs are already grouped), so no line
    // ends in an anonymous dot; live, before citations are known, only a few get a name.
    return graph.final !== null || n.cited || n.members !== undefined || obsCount <= 6;
  };
  const extents = (n: GNode | null, labelled: boolean): { up: number; down: number } => {
    if (mini) return { up: 6, down: 6 };
    if (n?.kind === "verdict") {
      if (H) return n.ghost ? { up: 16, down: 16 } : { up: 32, down: 32 };
      // Vertical flow: the verdict word sits to the right of the terminus, under its feeders.
      // Its room is the word's own width (24 px light display type, about 11 px a letter), not a fixed
      // 200 px that made every map wider than its stations.
      return n.ghost
        ? { up: 16, down: 16 + 110 }
        : { up: 20, down: 20 + 26 + Math.max(100, n.label.length * 11) };
    }
    if (!labelled) return { up: 10, down: 10 };
    // Names wrap to three lines instead of being cut, so labels reserve room for them.
    return H ? { up: 70, down: 16 } : { up: 14, down: 16 + labelWOf(n?.kind ?? "series") + 12 };
  };

  // 1. layers, dummies for edges that skip layers. Chosen values that feed one series sit one after
  // another on the trunk, so each position in such a chain is a layer of its own.
  // The same goes for the observations of a series, which are stops along its line in time order.
  const kindOf = new Map(graph.nodes.map((n) => [n.id, n.kind]));
  const chainDepth = new Map<string, number>();
  const depthOf = (id: string): number => {
    const hit = chainDepth.get(id);
    if (hit) return hit;
    chainDepth.set(id, 1);
    const kind = kindOf.get(id);
    const before = graph.edges
      .filter((e) => e.to === id && kindOf.get(e.from) === kind)
      .map((e) => depthOf(e.from));
    const d = 1 + Math.max(0, ...before);
    chainDepth.set(id, d);
    return d;
  };
  const deepest = (kind: GKind) =>
    Math.max(1, ...graph.nodes.filter((n) => n.kind === kind).map((n) => depthOf(n.id)));
  const maxDepth = deepest("variable");
  const maxObs = deepest("observation");
  // At most CALCS_PER_ROW calculations side by side: more wrap onto the following rows, so eight
  // differences do not make the map eight columns wide.
  const calcs = graph.nodes.filter((n) => n.kind === "calculation").map((n) => n.id);
  // Two when the panel is narrow (a phone), three when it has room.
  const calcsPerRow = mini
    ? CALCS_PER_ROW
    : Math.max(1, Math.min(CALCS_PER_ROW, Math.floor(cfg.available / 160)));
  const calcRows = Math.max(1, Math.ceil(calcs.length / calcsPerRow));
  // A finished map with no figure has nothing to line up under its operations: its operations and
  // tables are stacked one per row (each operation followed by its tables) instead of a row as wide
  // as the panel allows.
  const stacked =
    graph.final !== null && !graph.nodes.some((n) => n.cited)
      ? graph.nodes
          .filter((n) => n.kind === "operation")
          .flatMap((op) => [
            op.id,
            ...graph.edges.filter((e) => e.from === op.id && kindOf.get(e.to) === "table").map((e) => e.to),
          ])
      : [];
  for (const n of graph.nodes)
    if (stacked.length > 0 && n.kind === "table" && !stacked.includes(n.id)) stacked.push(n.id);
  const head = stacked.length > 0 ? stacked.length : 2;
  const keyOf = (n: GNode): number => {
    if (n.kind === "operation" || n.kind === "table")
      return stacked.length > 0 ? stacked.indexOf(n.id) : ORDER[n.kind];
    if (n.kind === "variable") return head - 1 + depthOf(n.id);
    const base =
      ORDER[n.kind] +
      (head - 2) +
      (ORDER[n.kind] > 2 ? maxDepth - 1 : 0) +
      (ORDER[n.kind] > 4 ? maxObs - 1 : 0) +
      (ORDER[n.kind] > 5 ? calcRows - 1 : 0);
    if (n.kind === "observation") return base + depthOf(n.id) - 1;
    if (n.kind === "calculation") return base + Math.floor(calcs.indexOf(n.id) / calcsPerRow);
    return base;
  };
  const kinds = [...new Set(graph.nodes.map(keyOf))].sort((a, b) => a - b);
  const layerOf = (n: GNode): number => kinds.indexOf(keyOf(n));
  const layerKind: GKind[] = kinds.map((k) => (graph.nodes.find((n) => keyOf(n) === k) as GNode).kind);
  // Label width and distance to the next layer, per layer.
  // Vertical flow: a kind's labels may use the panel's width shared among the stations of its busiest
  // row, so a lone column gets wide labels (fewer lines, a shorter map) and a fan-out narrow ones.
  const busiest = new Map<GKind, number>();
  const perRow = new Map<number, number>();
  for (const n of graph.nodes) perRow.set(keyOf(n), (perRow.get(keyOf(n)) ?? 0) + 1);
  for (const n of graph.nodes)
    busiest.set(n.kind, Math.max(busiest.get(n.kind) ?? 1, perRow.get(keyOf(n)) ?? 1));
  const RANGE: Partial<Record<GKind, [number, number]>> = { observation: [76, 150], calculation: [116, 170] };
  // Figures never wrap (a value and its unit are joined by a no-break space): the column of a kind is
  // at least as wide as its longest figure in 14 px mono (8.4 px a character).
  const figureW = new Map<GKind, number>();
  for (const n of graph.nodes)
    if (n.valueText && !n.members)
      figureW.set(n.kind, Math.max(figureW.get(n.kind) ?? 0, Math.ceil(n.valueText.length * 8.4) + 4));
  const verticalW = (kind: GKind): number => {
    const [min, max] = RANGE[kind] ?? [112, 240];
    const lo = Math.max(min, figureW.get(kind) ?? 0);
    const hi = Math.max(max, lo);
    const share = Math.floor(((cfg.available - 24) / (busiest.get(kind) ?? 1)) * (cfg.widthScale ?? 1)) - 46;
    return Math.max(lo, Math.min(hi, share));
  };
  const labelWOf = (kind: GKind): number =>
    !H
      ? kind === "verdict"
        ? stationLabelW
        : verticalW(kind)
      : kind === "operation"
        ? 140
        : kind === "variable" || kind === "observation"
          ? 84
          : kind === "calculation"
            ? 110
            : 116;
  const tallest = new Map<number, number>();
  for (const n of graph.nodes) {
    if (H || mini || n.kind === "verdict" || !labelledOf(n)) continue;
    const w = labelWOf(n.kind);
    const hgt = cfg.labelHeights?.get(heightKey(n.id, w)) ?? estimateHeight(n, w);
    tallest.set(layerOf(n), Math.max(tallest.get(layerOf(n)) ?? 0, hgt));
  }
  const pitchOf = (l: number): number =>
    mini
      ? 42
      : H
        ? labelWOf(layerKind[l] as GKind) + 48
        : Math.max(layerKind[l] === "variable" ? 46 : 64, (tallest.get(l) ?? 0) + 18);
  const lns: LN[] = [];
  const byId = new Map<string, LN>();
  for (const n of graph.nodes) {
    const labelled = labelledOf(n);
    const ln: LN = {
      id: n.id,
      real: n,
      layer: layerOf(n),
      labelled,
      ...extents(n, labelled),
      c: 0,
      idx: lns.length,
    };
    lns.push(ln);
    byId.set(n.id, ln);
  }
  const chains: LN[][] = [];
  graph.edges.forEach((e, i) => {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (!a || !b || a.layer >= b.layer) {
      chains.push([]);
      return;
    }
    const chain = [a];
    for (let l = a.layer + 1; l < b.layer; l++) {
      const dummy: LN = {
        id: `~${i}@${l}`,
        real: null,
        layer: l,
        labelled: false,
        ...extents(null, false),
        c: 0,
        idx: lns.length,
      };
      lns.push(dummy);
      chain.push(dummy);
    }
    chain.push(b);
    chains.push(chain);
  });

  // A line that leaves a stop of a series for a result further down while later stops follow it in
  // the column runs down a lane just beside the column, on the side without labels, so it never
  // passes through those later stops as if they fed the result too.
  const continues = new Set(graph.edges.filter((e) => e.chain).map((e) => e.from));
  // In a stacked map with no figure, the dotted endings run down such a lane too.
  const laneEdges = chains.filter((chain, e) => {
    const a = chain[0];
    if (a === undefined || graph.edges[e]?.chain || chain.length < 3) return false;
    if (stacked.length > 0 && graph.edges[e]?.dashed) return true;
    return a.real?.kind === "observation" && continues.has(a.id);
  });
  // Its bends are placed after the stations, so they take no room from them and pull nothing.
  const laneDummies = new Set(laneEdges.flatMap((chain) => chain.slice(1, -1)));
  const L = kinds.length;
  const layers: LN[][] = Array.from({ length: L }, () => []);
  // Observations start ordered by series then period, so a series reads in time order.
  const seed = [...lns].sort((a, b) => a.layer - b.layer || a.idx - b.idx);
  for (const ln of seed) if (!laneDummies.has(ln)) layers[ln.layer]?.push(ln);

  // Neighbours pull a station towards them (order and cross position). A series is one column: the
  // stops of its line pull each other much harder than a calculation pulls a cited stop, so its
  // column stays straight instead of stepping sideways towards every result it feeds.
  const CHAIN_PULL = 30;
  const preds = new Map<LN, LN[]>();
  const succs = new Map<LN, LN[]>();
  chains.forEach((full, e) => {
    const weight = graph.edges[e]?.chain ? CHAIN_PULL : 1;
    // A side lane links its ends directly.
    const chain = laneEdges.includes(full) ? [full[0] as LN, full[full.length - 1] as LN] : full;
    for (let i = 0; i + 1 < chain.length; i++) {
      const a = chain[i] as LN;
      const b = chain[i + 1] as LN;
      for (let w = 0; w < weight; w++) {
        succs.set(a, [...(succs.get(a) ?? []), b]);
        preds.set(b, [...(preds.get(b) ?? []), a]);
      }
    }
  });

  // 2. order: barycentre sweeps
  const rank = new Map<LN, number>();
  const rerank = () => {
    for (const layer of layers)
      layer.forEach((n, i) => {
        rank.set(n, i);
      });
  };
  rerank();
  for (let iter = 0; iter < 6; iter++) {
    const down = iter % 2 === 0;
    const order = down ? layers.map((_, i) => i) : layers.map((_, i) => L - 1 - i);
    for (const li of order) {
      const layer = layers[li] as LN[];
      const key = new Map<LN, number>();
      for (const n of layer) {
        const nb = (down ? preds.get(n) : succs.get(n)) ?? [];
        key.set(n, nb.length > 0 ? mean(nb.map((x) => rank.get(x) as number)) : (rank.get(n) as number));
      }
      layer.sort(
        (a, b) =>
          (key.get(a) as number) - (key.get(b) as number) ||
          (rank.get(a) as number) - (rank.get(b) as number),
      );
      layer.forEach((n, i) => {
        rank.set(n, i);
      });
    }
  }
  // 3. cross positions
  const gaps = (layer: LN[]): number[] => {
    const offs = [0];
    for (let i = 1; i < layer.length; i++) {
      const a = layer[i - 1] as LN;
      const b = layer[i] as LN;
      offs.push((offs[i - 1] as number) + a.down + b.up);
    }
    return offs;
  };
  for (const layer of layers) {
    const offs = gaps(layer);
    layer.forEach((n, i) => {
      n.c = offs[i] as number;
    });
  }
  const settle = (layer: LN[], nbOf: (n: LN) => LN[] | undefined) => {
    const offs = gaps(layer);
    const want = layer.map((n, i) => {
      const nb = nbOf(n) ?? [];
      return (nb.length > 0 ? mean(nb.map((x) => x.c)) : n.c) - (offs[i] as number);
    });
    const p = pav(want);
    layer.forEach((n, i) => {
      n.c = (p[i] as number) + (offs[i] as number);
    });
  };
  for (let iter = 0; iter < 8; iter++) {
    for (let li = 1; li < L; li++) settle(layers[li] as LN[], (n) => preds.get(n));
    for (let li = L - 2; li >= 0; li--) settle(layers[li] as LN[], (n) => succs.get(n));
  }
  // The stops of a series that ended up to 80 px apart are put on one straight line when their rows
  // leave room for it (side lanes, placed next, do not count).
  chains.forEach((chain, e) => {
    if (!graph.edges[e]?.chain || chain.length !== 2) return;
    const [a, b] = chain as [LN, LN];
    if (Math.abs(b.c - a.c) > 80) return;
    const others = layers[b.layer] as LN[];
    const i = others.indexOf(b);
    const prev = others[i - 1];
    const next = others[i + 1];
    if ((!prev || a.c - prev.c >= prev.down + b.up) && (!next || next.c - a.c >= b.down + next.up)) b.c = a.c;
  });
  // The deepest stop of a column takes the lane nearest to it and earlier stops the outer ones, so
  // a line that leaves the column lower down never crosses the lane of one that left higher up; the
  // lines of one stop share its lane. Within a stop, the result further to the side gets the outer one.
  const byColumn = new Map<number, LN[][]>();
  for (const chain of laneEdges) {
    const column = Math.round((chain[0] as LN).c);
    byColumn.set(column, [...(byColumn.get(column) ?? []), chain]);
  }
  for (const list of byColumn.values()) {
    const sources = [...new Set(list.map((chain) => chain[0] as LN))].sort((a, b) => b.layer - a.layer);
    for (const chain of list) {
      const a = chain[0] as LN;
      const k = Math.min(sources.indexOf(a), MAX_LANES - 1);
      for (const dummy of chain.slice(1, -1)) dummy.c = a.c - SIDE_LANE - LANE_STEP * k;
    }
  }
  const top = Math.min(...lns.map((n) => n.c - n.up));
  for (const n of lns) n.c += padC - top;
  const mOf = [padM];
  for (let l = 0; l + 1 < L; l++) mOf.push((mOf[l] as number) + pitchOf(l));
  const m = (layer: number): number => mOf[layer] as number;
  const point = (mm: number, cc: number): [number, number] => (H ? [mm, cc] : [cc, mm]);

  // 4. routing
  const nodeR = (n: LN): number => (n.real?.kind === "verdict" ? (mini ? 8 : 15) : 0);
  const pieces: Piece[] = [];
  chains.forEach((chain, edge) => {
    for (let i = 0; i + 1 < chain.length; i++) {
      const a = chain[i] as LN;
      const b = chain[i + 1] as LN;
      pieces.push({ edge, from: a, to: b, c1: a.c, c2: b.c });
    }
  });
  // Several lines meeting at a series arrive side by side instead of on top of each other. Lines into
  // a calculation or the terminus merge instead: they share one channel and join at a single point.
  const incoming = new Map<LN, Piece[]>();
  for (const p of pieces) incoming.set(p.to, [...(incoming.get(p.to) ?? []), p]);
  for (const [to, list] of incoming) {
    const wide = to.real?.kind === "series";
    if (!wide || list.length < 2) continue;
    list.sort((a, b) => a.from.c - b.from.c);
    const step = mini ? 2 : to.real?.kind === "verdict" ? 6 : 4.5;
    list.forEach((p, i) => {
      p.c2 = to.c + (i - (list.length - 1) / 2) * step;
    });
  }

  const segs: Seg[] = [];
  for (let l = 0; l + 1 < L; l++) {
    const here = pieces.filter((p) => p.from.layer === l);
    const bends = here.filter((p) => Math.abs(p.c2 - p.c1) > 0.5);
    // A channel belongs to a source (a fan-out shares its bend) or, for lines that merge into a
    // calculation or the terminus, to the target (the inputs meet on one bar above it).
    const merges = (p: Piece): boolean => p.to.real?.kind === "calculation" || p.to.real?.kind === "verdict";
    const keyOf = (p: Piece): LN => (merges(p) ? p.to : p.from);
    const sources = [...new Set(bends.map(keyOf))];
    const downs = sources
      .filter((s) => mean(bends.filter((p) => keyOf(p) === s).map((p) => p.c2 - p.c1)) > 0)
      .sort((a, b) => a.c - b.c);
    const ups = sources.filter((s) => !downs.includes(s)).sort((a, b) => a.c - b.c);
    const g0 = m(l) + (mini ? 8 : H ? labelWOf(layerKind[l] as GKind) + 8 : Math.min(62, pitchOf(l) - 34));
    const g1 = m(l + 1) - (mini ? 8 : H ? 22 : 18);
    const n = sources.length;
    const channel = new Map<LN, number>();
    const slot = (k: number): number => (n === 1 ? (g0 + g1) / 2 : g0 + ((g1 - g0) * (k + 0.5)) / n);
    // Downward edges: later sources take channels nearer to the source; upward ones the opposite.
    downs.forEach((s, i) => {
      channel.set(s, slot(downs.length - 1 - i));
    });
    ups.forEach((s, i) => {
      channel.set(s, slot(downs.length + i));
    });
    for (const p of here) {
      const edge = graph.edges[p.edge];
      if (!edge) continue;
      const mA = m(l);
      const mB = m(l + 1);
      const toNode = p.to;
      const [x1, y1] = point(mA, p.c1);
      const [x2, y2] = point(mB - nodeR(toNode) * 0, p.c2);
      let d: string;
      if (Math.abs(p.c2 - p.c1) <= 0.5) d = `M${x1} ${y1}L${x2} ${y2}`;
      else {
        const mc = channel.get(keyOf(p)) as number;
        const dir = p.c2 > p.c1 ? 1 : -1;
        const r = Math.min(8, Math.abs(p.c2 - p.c1) / 2);
        const pts: [number, number][] = [
          point(mc - r, p.c1),
          point(mc, p.c1),
          point(mc, p.c1 + r * dir),
          point(mc, p.c2 - r * dir),
          point(mc, p.c2),
          point(mc + r, p.c2),
        ];
        const q = (i: number) => `${pts[i]?.[0]} ${pts[i]?.[1]}`;
        d = `M${x1} ${y1}L${q(0)}Q${q(1)} ${q(2)}L${q(3)}Q${q(4)} ${q(5)}L${x2} ${y2}`;
      }
      segs.push({
        key: `${edge.from}>${edge.to}@${l}`,
        d,
        from: edge.from,
        to: edge.to,
        ops: edge.ops,
        dashed: edge.dashed === true,
      });
    }
  }

  const placed: Placed[] = lns
    .filter((n): n is LN & { real: GNode } => n.real !== null)
    .map((n) => {
      const [x, y] = point(m(n.layer), n.c);
      return { node: n.real, x, y, labelled: n.labelled, labelW: labelWOf(n.real.kind) };
    });

  // Canvas size
  const lastM = m(L - 1);
  const maxC = Math.max(...lns.map((n) => n.c + n.down)) + padC;
  let width: number;
  let height: number;
  let labelW = verdictLabelW;
  if (H) {
    width = lastM + 15 + 18 + verdictLabelW + padM;
    height = maxC;
  } else {
    // As wide as the drawing, so fitting centres the map instead of an empty canvas.
    width = maxC;
    labelW = Math.max(160, width - padC - 20 - 18 - 14);
    height = lastM + (mini ? 14 : 56);
  }
  if (mini) {
    width = H ? lastM + 14 : maxC;
    height = H ? maxC : lastM + 14;
  }
  return { width, height, horizontal: H, nodes: placed, segs, labelW, stationLabelW };
}
