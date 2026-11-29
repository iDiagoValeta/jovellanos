/**
 * Behaviour every UsageStore must have. Run against the in-memory double and the real adapter so
 * the double cannot drift from what the daily budget relies on.
 */
import { describe, expect, it } from "vitest";
import type { UsageStore } from "../../src/application/ports/index.js";

const at = (iso: string) => new Date(iso);

export function describeUsageStore(name: string, make: () => UsageStore): void {
  describe(`UsageStore contract: ${name}`, () => {
    it("starts empty", async () => {
      expect(await make().since(at("2000-01-01T00:00:00.000Z"))).toEqual([]);
    });

    it("adds up runs and spend per hour", async () => {
      const store = make();
      await store.add(at("2026-11-28T10:00:00.000Z"), 1, 0);
      await store.add(at("2026-11-28T10:00:00.000Z"), 0, 0.25);
      await store.add(at("2026-11-28T10:00:00.000Z"), 1, 0.5);
      const [hour] = await store.since(at("2026-11-28T10:00:00.000Z"));
      expect(hour).toMatchObject({ hour: "2026-11-28T10:00:00.000Z", runs: 2 });
      expect(hour?.usd).toBeCloseTo(0.75, 10);
    });

    it("returns the hours from a point on, oldest first", async () => {
      const store = make();
      await store.add(at("2026-11-28T12:00:00.000Z"), 3, 0);
      await store.add(at("2026-11-28T09:00:00.000Z"), 1, 0);
      await store.add(at("2026-11-28T11:00:00.000Z"), 2, 0);
      const hours = await store.since(at("2026-11-28T11:00:00.000Z"));
      expect(hours.map((h) => [h.hour, h.runs])).toEqual([
        ["2026-11-28T11:00:00.000Z", 2],
        ["2026-11-28T12:00:00.000Z", 3],
      ]);
    });
  });
}
