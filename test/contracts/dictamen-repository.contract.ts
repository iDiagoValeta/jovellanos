/**
 * Behaviour every DictamenRepository must have. Run against the in-memory double and the real
 * adapter so the double cannot drift from what the application relies on.
 */
import { describe, expect, it } from "vitest";
import type { DictamenRepository } from "../../src/application/ports/index.js";
import type { Dictamen } from "../../src/domain/dictamen.js";

export const dictamen = (
  id: string,
  createdAt: string,
  verdict: Dictamen["verdict"] = "justified",
): Dictamen => ({
  id,
  claim: "El paro supera el 10 %",
  verdict,
  headline: "Sí",
  reasoning: "10,18 [c1]",
  citations: [
    {
      ref: "c1",
      observation: {
        seriesCode: "EPA452434",
        seriesName: "Tasa de paro",
        period: "2026T3",
        date: "2026-07-01",
        value: 10.18,
        unit: "Tasas",
        scale: "",
        tableId: "65334",
      },
      apiUrl: "https://servicios.ine.es/wstempus/js/ES/DATOS_SERIE/EPA452434?date=20260701&det=2",
      ineUrl: "https://www.ine.es/jaxiT3/Tabla.htm?t=65334",
      note: "Último trimestre",
      series: [{ period: "2026T3", date: "2026-07-01", value: 10.18 }],
    },
  ],
  computations: [{ ref: "k1", kind: "difference", inputs: ["c1", "c1"], result: 0, label: "Nada" }],
  caveats: ["Dato provisional"],
  trail: [{ at: createdAt, kind: "note", summary: "Redacto" }],
  objections: [],
  model: "m",
  createdAt,
  durationMs: 5,
});

export function describeDictamenRepository(name: string, make: () => DictamenRepository): void {
  describe(`DictamenRepository contract: ${name}`, () => {
    it("returns exactly what was saved, nested fields included", async () => {
      const repo = make();
      const d = dictamen("a", "2026-11-28T10:00:00.000Z");
      await repo.save(d);
      expect(await repo.get("a")).toStrictEqual(d);
    });

    it("returns null for an unknown id", async () => {
      expect(await make().get("missing")).toBeNull();
    });

    it("replaces a dictamen saved again under the same id", async () => {
      const repo = make();
      await repo.save(dictamen("a", "2026-11-28T10:00:00.000Z", "justified"));
      await repo.save(dictamen("a", "2026-11-28T10:00:00.000Z", "unverifiable"));
      expect((await repo.get("a"))?.verdict).toBe("unverifiable");
    });

    it("is not corrupted by a caller that mutates what it got back", async () => {
      const repo = make();
      await repo.save(dictamen("a", "2026-11-28T10:00:00.000Z"));
      const first = await repo.get("a");
      (first as { headline: string }).headline = "tampered";
      expect((await repo.get("a"))?.headline).toBe("Sí");
    });

    it("is not corrupted by a caller that mutates what it saved", async () => {
      const repo = make();
      const d = dictamen("a", "2026-11-28T10:00:00.000Z");
      await repo.save(d);
      (d as { headline: string }).headline = "tampered";
      expect((await repo.get("a"))?.headline).toBe("Sí");
    });
  });
}
