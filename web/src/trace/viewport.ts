/**
 * Pan and zoom of the investigation map, as pure arithmetic so it can be tested without a browser.
 * A view is `screen = map * k + t`: the map's own coordinates scaled by `k` and shifted by (tx, ty).
 */

export interface View {
  k: number;
  tx: number;
  ty: number;
}

export interface Box {
  width: number;
  height: number;
}

/** Parts of the view covered by floating controls (toolbar on top, station details at the bottom). */
export interface Insets {
  top: number;
  bottom: number;
}

/** A part of the map, in map coordinates. */
export interface Rect extends Box {
  x: number;
  y: number;
}

/**
 * The smallest text of the map is the 11.5 px mono of codes and periods: below this scale it drops
 * under 10 px on screen. The default view shows the whole map only down to this scale; a bigger map
 * opens at this scale, or at its width when that is smaller, on what the verdict rests on, and the
 * reader pans to the rest. "Ajustar" still shows it whole at any scale.
 */
export const MIN_FIT = 0.87;
/**
 * The default view never opens below this scale (codes at 8.6 px). A map that would need less to
 * fit its width opens here, centred on what the verdict rests on, with its cut sides faded.
 */
export const MIN_OPEN = 0.75;
export const MIN_ZOOM = 0.3;
export const MAX_ZOOM = 2.5;
/** Fitting never enlarges a small map beyond this, so a three-station map does not look inflated. */
const MAX_FIT = 1.15;
const PAD = 24;
/** Top and bottom margin: the panel is short on laptops, so less of it goes to empty margin. */
const PAD_V = 14;
/** Narrow views (phones) give the map their whole width. */
const padOf = (view: Box) => (view.width < 500 ? 12 : PAD);
/** At least this much of the map always stays on screen while panning. */
const KEEP = 80;
const NONE: Insets = { top: 0, bottom: 0 };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The whole map, centred in the uncovered part of the view, at the largest scale that shows it all. */
export function wholeView(map: Box, view: Box, insets: Insets = NONE): View {
  const pad = padOf(view);
  const free = view.height - insets.top - insets.bottom;
  const k = Math.max(
    MIN_ZOOM,
    Math.min((view.width - 2 * pad) / map.width, (free - 2 * PAD_V) / map.height, MAX_FIT),
  );
  return { k, tx: (view.width - map.width * k) / 2, ty: insets.top + (free - map.height * k) / 2 };
}

/**
 * The default view: the whole map when it is legible whole (MIN_FIT). Otherwise the map opens at
 * MIN_FIT, or at its width when that is smaller, so no label is cut sideways; anchored on `focus`
 * (the cited figures, the calculations and the verdict of a finished map: the scale drops further
 * only if they would not fit together), else at the start or, while it grows live, at the newest
 * station `follow`.
 */
export function fitView(
  map: Box,
  view: Box,
  follow?: { x: number; y: number },
  insets: Insets = NONE,
  focus?: Rect,
): View {
  const pad = padOf(view);
  const whole = wholeView(map, view, insets);
  if (whole.k >= MIN_FIT) return whole;
  const kw = (view.width - 2 * pad) / map.width;
  const free = view.height - insets.top - insets.bottom - 2 * PAD_V;
  const kf = focus && !follow ? free / Math.max(1, focus.height) : Number.POSITIVE_INFINITY;
  const k = Math.max(MIN_OPEN, whole.k, Math.min(kw, kf, MIN_FIT));
  let tx =
    map.width * k <= view.width - 2 * pad
      ? (view.width - map.width * k) / 2
      : focus && !follow
        ? view.width / 2 - (focus.x + focus.width / 2) * k
        : pad;
  let ty = insets.top + PAD;
  if (map.height * k <= free) {
    // Only too wide to be legible whole: it is shown whole at its width.
    ty = insets.top + PAD_V + (free - map.height * k) / 2;
  } else if (focus && !follow) {
    // The verdict sits at the bottom of the focus: it ends just above the covered bottom, with as
    // much of the route above it as fits.
    ty = view.height - insets.bottom - PAD_V - (focus.y + focus.height) * k;
  } else if (follow) {
    // Keep the newest station inside the view, a little above the covered bottom.
    const limit = view.height - insets.bottom - PAD * 3;
    if (follow.y * k + ty > limit) ty = limit - follow.y * k;
    if (follow.x * k + tx > view.width - PAD * 4) tx = view.width - PAD * 4 - follow.x * k;
  }
  return pan({ k, tx, ty }, 0, 0, map, view);
}

/** Zooms by `factor` keeping the screen point (px, py) still. */
export function zoomAt(v: View, factor: number, px: number, py: number, map: Box, view: Box): View {
  const k = clamp(v.k * factor, MIN_ZOOM, MAX_ZOOM);
  const r = k / v.k;
  return pan({ k, tx: px - (px - v.tx) * r, ty: py - (py - v.ty) * r }, 0, 0, map, view);
}

/** Moves the view, never letting the map leave the screen entirely. */
export function pan(v: View, dx: number, dy: number, map: Box, view: Box): View {
  const w = map.width * v.k;
  const h = map.height * v.k;
  return {
    k: v.k,
    tx: clamp(v.tx + dx, Math.min(KEEP - w, view.width - w - PAD), Math.max(view.width - KEEP, PAD)),
    ty: clamp(v.ty + dy, Math.min(KEEP - h, view.height - h - PAD), Math.max(view.height - KEEP, PAD)),
  };
}

/**
 * Shifts the view just enough to bring the map point (x, y), and the label to its right, into the
 * uncovered part of the view.
 */
export function reveal(v: View, x: number, y: number, map: Box, view: Box, insets: Insets = NONE): View {
  const margin = 40;
  const sx = x * v.k + v.tx;
  const sy = y * v.k + v.ty;
  const top = insets.top + margin;
  const bottom = view.height - insets.bottom - margin * 1.6;
  let dx = 0;
  let dy = 0;
  if (sx < margin) dx = margin - sx;
  else if (sx > view.width - margin * 4) dx = view.width - margin * 4 - sx;
  if (sy < top) dy = top - sy;
  else if (sy > bottom) dy = bottom - sy;
  return dx === 0 && dy === 0 ? v : pan(v, dx, dy, map, view);
}
