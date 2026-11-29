/**
 * Geometry of a drawn map, pure so it can be tested without a browser: route bends, detours and
 * crossings from the SVG path data the renderer wrote, and overlaps between boxes measured on screen.
 */

export type Pt = readonly [number, number];

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/**
 * The corner points of a path as web/src/trace/layout.ts writes it: `M x y`, `L x y` and
 * `Q cx cy x y` (rounded corners). A quadratic corner is replaced by its control point, which is
 * the corner of the orthogonal route.
 */
export function parsePath(d: string): Pt[] {
  const out: Pt[] = [];
  const re = /([MLQ])([^MLQ]*)/g;
  for (const m of d.matchAll(re)) {
    const nums = (m[2] ?? "")
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number);
    if (nums.some((n) => !Number.isFinite(n))) continue;
    if (m[1] === "Q" && nums.length >= 4)
      out.push([nums[0] as number, nums[1] as number], [nums[2] as number, nums[3] as number]);
    else if (nums.length >= 2) out.push([nums[0] as number, nums[1] as number]);
  }
  return dedupe(out);
}

function dedupe(pts: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) {
    const last = out.at(-1);
    if (!last || Math.abs(last[0] - p[0]) > 0.01 || Math.abs(last[1] - p[1]) > 0.01) out.push(p);
  }
  return out;
}

/** Points of a route with collinear middle points removed: what is left are its real corners. */
export function corners(pts: readonly Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) {
    while (out.length >= 2) {
      const a = out[out.length - 2] as Pt;
      const b = out[out.length - 1] as Pt;
      const cross = (b[0] - a[0]) * (p[1] - b[1]) - (b[1] - a[1]) * (p[0] - b[0]);
      // A tiny rounded-corner step (r <= 8) counts as part of the same corner.
      const tiny = Math.hypot(p[0] - b[0], p[1] - b[1]) < 9 && Math.hypot(b[0] - a[0], b[1] - a[1]) < 9;
      if (Math.abs(cross) < 1e-6 || tiny) out.pop();
      else break;
    }
    out.push(p);
  }
  return out;
}

/** Changes of direction along one route. */
export const bendsOf = (pts: readonly Pt[]): number => Math.max(0, corners(pts).length - 2);

const length = (pts: readonly Pt[]): number =>
  pts.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - (pts[i] as Pt)[0], p[1] - (pts[i] as Pt)[1]), 0);

/**
 * How much longer than needed a route is: its length over the Manhattan distance of its ends (1 for
 * a straight or L-shaped route; a box-shaped detour that goes out and comes back is well above 1).
 */
export function detourOf(pts: readonly Pt[]): number {
  const a = pts[0];
  const b = pts.at(-1);
  if (!a || !b) return 1;
  const manhattan = Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]);
  return manhattan < 1 ? 1 : length(pts) / manhattan;
}

/** True when the route moves against the flow (`axis` 1 = top to bottom) by more than `tol` pixels. */
export function backtracks(pts: readonly Pt[], axis: 0 | 1 = 1, tol = 1): boolean {
  for (let i = 1; i < pts.length; i++) if ((pts[i] as Pt)[axis] < (pts[i - 1] as Pt)[axis] - tol) return true;
  return false;
}

function properCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const o = (p: Pt, q: Pt, r: Pt) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(c, d, a);
  const d2 = o(c, d, b);
  const d3 = o(a, b, c);
  const d4 = o(a, b, d);
  const eps = 1e-6;
  return (
    ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) &&
    ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))
  );
}

export interface Route {
  readonly from: string;
  readonly to: string;
  readonly pts: readonly Pt[];
}

/**
 * Proper crossings between routes that share no station (lines that meet at a station or run side
 * by side in a shared channel are not crossings).
 */
export function crossings(routes: readonly Route[]): { a: string; b: string }[] {
  const out: { a: string; b: string }[] = [];
  for (let i = 0; i < routes.length; i++)
    for (let j = i + 1; j < routes.length; j++) {
      const r = routes[i] as Route;
      const s = routes[j] as Route;
      if (r.from === s.from || r.from === s.to || r.to === s.from || r.to === s.to) continue;
      let hit = false;
      for (let p = 1; p < r.pts.length && !hit; p++)
        for (let q = 1; q < s.pts.length && !hit; q++)
          hit = properCross(r.pts[p - 1] as Pt, r.pts[p] as Pt, s.pts[q - 1] as Pt, s.pts[q] as Pt);
      if (hit) out.push({ a: `${r.from}>${r.to}`, b: `${s.from}>${s.to}` });
    }
  return out;
}

/** Area shared by two boxes (0 when they only touch). */
export function overlapArea(a: Box, b: Box): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** True when `inner` lies inside `outer`, with `tol` pixels of slack. */
export const inside = (inner: Box, outer: Box, tol = 0.5): boolean =>
  inner.x >= outer.x - tol &&
  inner.y >= outer.y - tol &&
  inner.x + inner.w <= outer.x + outer.w + tol &&
  inner.y + inner.h <= outer.y + outer.h + tol;

/** Pairs of boxes that overlap by more than `minArea` square pixels. */
export function overlappingPairs<T extends { box: Box }>(items: readonly T[], minArea = 4): [T, T][] {
  const out: [T, T][] = [];
  for (let i = 0; i < items.length; i++)
    for (let j = i + 1; j < items.length; j++)
      if (overlapArea((items[i] as T).box, (items[j] as T).box) > minArea)
        out.push([items[i] as T, items[j] as T]);
  return out;
}
