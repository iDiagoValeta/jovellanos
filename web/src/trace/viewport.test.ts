import { describe, expect, it } from "vitest";
import { dayLabel } from "../format";
import { fitView, MAX_ZOOM, MIN_FIT, MIN_OPEN, MIN_ZOOM, pan, reveal, wholeView, zoomAt } from "./viewport";

const view = { width: 500, height: 800 };

describe("map viewport", () => {
  it("fits a map that is legible whole, centred, never enlarged past 115 %", () => {
    const small = fitView({ width: 200, height: 100 }, view);
    expect(small.k).toBeCloseTo(1.15);
    expect(small.tx).toBeCloseTo((500 - 200 * 1.15) / 2);
    const tall = fitView({ width: 400, height: 820 }, view);
    expect(tall.k).toBeCloseTo((800 - 28) / 820);
    // The whole map is on screen.
    expect(tall.ty).toBeGreaterThanOrEqual(0);
    expect(tall.ty + 820 * tall.k).toBeLessThanOrEqual(800);
  });

  it("fits into the part not covered by the toolbar and the station details", () => {
    const insets = { top: 56, bottom: 300 };
    const v = fitView({ width: 400, height: 420 }, view, undefined, insets);
    expect(v.k).toBeGreaterThanOrEqual(MIN_FIT);
    expect(v.ty).toBeGreaterThanOrEqual(56);
    expect(v.ty + 420 * v.k).toBeLessThanOrEqual(800 - 300);
  });

  it("reveals a station above the details that cover the bottom", () => {
    const map = { width: 400, height: 900 };
    const v = { k: 0.8, tx: 50, ty: 70 };
    const moved = reveal(v, 100, 800, map, view, { top: 56, bottom: 300 });
    const sy = 800 * moved.k + moved.ty;
    expect(sy).toBeLessThanOrEqual(800 - 300);
    expect(sy).toBeGreaterThanOrEqual(56);
  });

  it("does not shrink a big map below a legible scale: it fits the width and starts at the top", () => {
    const v = fitView({ width: 450, height: 3000 }, view);
    expect(v.k).toBeGreaterThanOrEqual(MIN_FIT);
    expect(v.ty).toBe(24);
  });

  it("fits the width on a phone down to MIN_OPEN, and centres a wider map on the verdict's figures", () => {
    const phone = { width: 375, height: 700 };
    const fits = fitView({ width: 450, height: 1400 }, phone);
    expect(fits.k).toBeLessThan(MIN_FIT);
    expect(fits.k).toBeGreaterThanOrEqual(MIN_OPEN);
    expect(fits.tx).toBeGreaterThanOrEqual(0);
    expect(fits.tx + 450 * fits.k).toBeLessThanOrEqual(375);
    // muchas-paro-ocho-trimestres opened at 0.30 (3.4 px text); now at MIN_OPEN on its focus.
    const focus = { x: 700, y: 900, width: 200, height: 300 };
    const wide = fitView({ width: 1200, height: 1400 }, phone, undefined, undefined, focus);
    expect(wide.k).toBe(MIN_OPEN);
    expect(wide.tx + (focus.x + focus.width / 2) * wide.k).toBeCloseTo(375 / 2);
  });

  it("keeps text legible rather than showing a map whole below MIN_FIT, anchored on the verdict", () => {
    // coste-laboral at 1280x720 opened whole at 0.6: codes under 7 px. Now at MIN_FIT, on the result.
    const laptop = { width: 486, height: 600 };
    const map = { width: 400, height: 900 };
    const focus = { x: 40, y: 560, width: 300, height: 320 };
    const v = fitView(map, laptop, undefined, undefined, focus);
    expect(v.k).toBe(MIN_FIT);
    expect(v.ty + focus.y * v.k).toBeGreaterThanOrEqual(0);
    expect(v.ty + (focus.y + focus.height) * v.k).toBeLessThanOrEqual(600);
    expect(v.tx).toBeGreaterThanOrEqual(0);
    expect(v.tx + map.width * v.k).toBeLessThanOrEqual(486);
  });

  it("shrinks below MIN_FIT to fit the verdict and its figures, never below MIN_OPEN", () => {
    const laptop = { width: 486, height: 600 };
    const some = { x: 0, y: 300, width: 300, height: 700 };
    const v = fitView({ width: 400, height: 1400 }, laptop, undefined, undefined, some);
    expect(v.k).toBeCloseTo((600 - 28) / 700);
    expect(v.ty + some.y * v.k).toBeGreaterThanOrEqual(0);
    const tall = { x: 0, y: 300, width: 300, height: 1000 };
    const w = fitView({ width: 400, height: 1400 }, laptop, undefined, undefined, tall);
    expect(w.k).toBe(MIN_OPEN);
    // The verdict, at the bottom of the focus, stays on screen.
    expect(w.ty + (tall.y + tall.height) * w.k).toBeLessThanOrEqual(600);
  });

  it("opens a map too tall to be legible whole at MIN_FIT, from its start without a focus", () => {
    const v = fitView({ width: 300, height: 4000 }, view);
    expect(v.k).toBe(MIN_FIT);
  });

  it("'Ajustar' shows the whole map, with no legibility floor", () => {
    const v = wholeView({ width: 300, height: 2000 }, view);
    expect(v.k).toBeCloseTo((800 - 28) / 2000);
    expect(v.ty + 2000 * v.k).toBeLessThanOrEqual(800);
  });

  it("follows the newest station of a growing map", () => {
    const v = fitView({ width: 450, height: 3000 }, view, { x: 100, y: 2500 });
    // It sits exactly on the follow line: three paddings (72 px) above the bottom.
    expect(2500 * v.k + v.ty).toBeCloseTo(800 - 72);
  });

  it("zooms around the pointer and stays within bounds", () => {
    const map = { width: 400, height: 600 };
    const start = { k: 1, tx: 50, ty: 100 };
    const z = zoomAt(start, 2, 250, 400, map, view);
    expect(z.k).toBe(2);
    // The map point under the pointer stays under it.
    expect((250 - z.tx) / z.k).toBeCloseTo((250 - start.tx) / start.k);
    expect((400 - z.ty) / z.k).toBeCloseTo((400 - start.ty) / start.k);
    expect(zoomAt(start, 100, 0, 0, map, view).k).toBe(MAX_ZOOM);
  });

  it("never pans the map off screen, on any side", () => {
    const map = { width: 400, height: 600 };
    const far = pan({ k: 1, tx: 0, ty: 0 }, -5000, -5000, map, view);
    expect(far.tx + 400).toBeGreaterThanOrEqual(80);
    expect(far.ty + 600).toBeGreaterThanOrEqual(80);
    // The other way, at least 80 px of the map stay inside the right and bottom edges.
    const back = pan({ k: 1, tx: 0, ty: 0 }, 5000, 5000, map, view);
    expect(back.tx).toBe(500 - 80);
    expect(back.ty).toBe(800 - 80);
  });

  it("never zooms out past MIN_ZOOM", () => {
    const start = { k: 1, tx: 50, ty: 100 };
    expect(zoomAt(start, 0.001, 0, 0, { width: 400, height: 600 }, view).k).toBe(MIN_ZOOM);
  });

  it("gives a phone's map its whole width, with a 12 px margin", () => {
    const v = wholeView({ width: 340, height: 100 }, { width: 375, height: 700 });
    expect(v.k).toBeCloseTo((375 - 2 * 12) / 340);
  });

  it("reveals a station out of view and leaves a visible one alone", () => {
    const map = { width: 400, height: 3000 };
    const v = { k: 1, tx: 24, ty: 24 };
    expect(reveal(v, 100, 100, map, view)).toBe(v);
    const moved = reveal(v, 100, 2000, map, view);
    // It lands exactly on the lower margin: 40 px times 1.6 above the bottom.
    expect(2000 * moved.k + moved.ty).toBeCloseTo(800 - 64);
  });
});

describe("history days", () => {
  const now = new Date(2026, 10, 28, 10, 0);
  it("groups by Hoy, Ayer and the date", () => {
    expect(dayLabel(new Date(2026, 10, 28, 0, 5), now)).toBe("Hoy");
    expect(dayLabel(new Date(2026, 10, 27, 23, 50), now)).toBe("Ayer");
    expect(dayLabel(new Date(2026, 10, 23, 12, 0), now)).toBe("Lunes, 23 de noviembre");
    expect(dayLabel(new Date(2025, 11, 31, 12, 0), now)).toBe("31 de diciembre de 2025");
  });
});
