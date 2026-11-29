import { describe, expect, it } from "vitest";
import {
  backtracks,
  bendsOf,
  crossings,
  detourOf,
  inside,
  overlapArea,
  overlappingPairs,
  parsePath,
} from "./geometry.js";

// The shape layout.ts writes for a fan-out: down, a rounded turn sideways, a rounded turn down.
const L_ROUTE = "M100 50L100 72Q100 80 108 80L192 80Q200 80 200 88L200 130";

describe("routes", () => {
  it("reads corners from path data, quadratic corners at their control point", () => {
    expect(parsePath("M0 0L0 10")).toEqual([
      [0, 0],
      [0, 10],
    ]);
    expect(parsePath("M0 0L0 2Q0 10 8 10")).toEqual([
      [0, 0],
      [0, 2],
      [0, 10],
      [8, 10],
    ]);
  });

  it("counts two bends on an orthogonal fan-out and none on a straight line", () => {
    expect(bendsOf(parsePath(L_ROUTE))).toBe(2);
    expect(bendsOf(parsePath("M0 0L0 50L0 100"))).toBe(0);
    // Down, right, down, left, down: a zigzag.
    expect(bendsOf(parsePath("M0 0L0 20L50 20L50 40L0 40L0 60"))).toBe(4);
  });

  it("measures a detour and a route that runs against the flow", () => {
    expect(detourOf(parsePath(L_ROUTE))).toBeCloseTo(1, 5);
    // Out to the side and back: twice as long as needed.
    const box = parsePath("M0 0L0 10L60 10L60 50L0 50L0 60");
    expect(detourOf(box)).toBeGreaterThan(1.5);
    expect(backtracks(parsePath(L_ROUTE))).toBe(false);
    expect(backtracks(parsePath("M0 0L0 40L20 40L20 10L40 10L40 60"))).toBe(true);
  });

  it("counts proper crossings between routes that share no station", () => {
    const a = { from: "a", to: "b", pts: parsePath("M0 50L100 50") };
    const b = { from: "c", to: "d", pts: parsePath("M50 0L50 100") };
    expect(crossings([a, b])).toEqual([{ a: "a>b", b: "c>d" }]);
    // Lines that meet at a shared station are not a crossing.
    expect(crossings([a, { ...b, from: "a" }])).toEqual([]);
    // Touching at an end, or parallel, is not a crossing either.
    expect(crossings([a, { from: "e", to: "f", pts: parsePath("M100 50L100 90") }])).toEqual([]);
    expect(crossings([a, { from: "e", to: "f", pts: parsePath("M0 60L100 60") }])).toEqual([]);
  });
});

describe("boxes", () => {
  it("measures overlap, containment and overlapping pairs", () => {
    const a = { x: 0, y: 0, w: 10, h: 10 };
    expect(overlapArea(a, { x: 5, y: 5, w: 10, h: 10 })).toBe(25);
    expect(overlapArea(a, { x: 10, y: 0, w: 5, h: 5 })).toBe(0);
    expect(inside({ x: 1, y: 1, w: 2, h: 2 }, a)).toBe(true);
    expect(inside({ x: 9, y: 9, w: 5, h: 5 }, a)).toBe(false);
    const items = [
      { id: 1, box: a },
      { id: 2, box: { x: 8, y: 8, w: 10, h: 10 } },
      { id: 3, box: { x: 50, y: 50, w: 1, h: 1 } },
    ];
    expect(overlappingPairs(items, 2).map(([p, q]) => [p.id, q.id])).toEqual([[1, 2]]);
    expect(overlappingPairs(items, 4)).toEqual([]);
  });
});
