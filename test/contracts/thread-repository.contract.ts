/**
 * Behaviour every ThreadRepository must have. Run against the in-memory double and the real
 * adapter so the double cannot drift from what the application relies on.
 */
import { describe, expect, it } from "vitest";
import type { ThreadRepository } from "../../src/application/ports/index.js";
import type { Turn } from "../../src/domain/thread.js";

export const turn = (id: string, seq: number, threadId = "d1", over: Partial<Turn> = {}): Turn => ({
  id,
  threadId,
  seq,
  question: "¿Eso significa que se vive mejor?",
  intent: "discuss",
  createdAt: `2026-11-28T10:0${seq}:00.000Z`,
  reply: "La tasa de paro fue del 10,18 % [c1].",
  sources: [
    {
      ref: "c1",
      dictamenId: threadId,
      localRef: "c1",
      claim: "El paro ha bajado del 10 %",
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
    },
  ],
  calculations: [],
  model: "m",
  durationMs: 5,
  ...over,
});

const CREATED = "2026-11-28T09:00:00.000Z";

/** A repository with threads d1 and d2 (continuing dictámenes x1 and x2). */
async function withThreads(make: () => ThreadRepository): Promise<ThreadRepository> {
  const repo = make();
  await repo.create({ id: "d1", dictamenId: "x1", createdAt: CREATED });
  await repo.create({ id: "d2", dictamenId: "x2", createdAt: CREATED });
  return repo;
}

export function describeThreadRepository(name: string, make: () => ThreadRepository): void {
  describe(`ThreadRepository contract: ${name}`, () => {
    it("returns null for a thread that does not exist", async () => {
      expect(await make().get("d1")).toBeNull();
    });

    it("returns a new thread with its dictamen and no turns", async () => {
      const repo = await withThreads(make);
      expect(await repo.get("d1")).toStrictEqual({
        id: "d1",
        dictamenId: "x1",
        createdAt: CREATED,
        turns: [],
      });
    });

    it("refuses a second thread with the same id, and a turn of a thread that does not exist", async () => {
      const repo = await withThreads(make);
      await expect(repo.create({ id: "d1", dictamenId: "x9", createdAt: CREATED })).rejects.toThrow();
      await expect(repo.saveTurn(turn("t1", 1, "nope"))).rejects.toThrow();
    });

    it("returns exactly what was saved, nested fields included", async () => {
      const repo = await withThreads(make);
      const t = turn("t1", 1);
      await repo.saveTurn(t);
      expect(await repo.get("d1")).toStrictEqual({
        id: "d1",
        dictamenId: "x1",
        createdAt: CREATED,
        turns: [t],
      });
    });

    it("keeps one turn per position in a thread", async () => {
      const repo = await withThreads(make);
      await repo.saveTurn(turn("t1", 1));
      await expect(repo.saveTurn(turn("t2", 1))).rejects.toThrow();
      expect((await repo.get("d1"))?.turns.map((t) => t.id)).toEqual(["t1"]);
    });

    it("keeps turns in order of seq, whatever the order they were saved in", async () => {
      const repo = await withThreads(make);
      await repo.saveTurn(turn("t2", 2));
      await repo.saveTurn(
        turn("t1", 1, "d1", { intent: "verify", claim: "El paro en Andalucía baja", dictamenId: "v1" }),
      );
      await repo.saveTurn(turn("t3", 3));
      const thread = await repo.get("d1");
      expect(thread?.turns.map((t) => t.id)).toEqual(["t1", "t2", "t3"]);
      expect(thread?.turns[0]?.dictamenId).toBe("v1");
    });

    it("keeps threads apart", async () => {
      const repo = await withThreads(make);
      await repo.saveTurn(turn("t1", 1, "d1"));
      await repo.saveTurn(turn("t2", 1, "d2"));
      expect((await repo.get("d1"))?.turns.map((t) => t.id)).toEqual(["t1"]);
      expect((await repo.get("d2"))?.turns.map((t) => t.id)).toEqual(["t2"]);
    });

    it("replaces a turn saved again under the same id", async () => {
      const repo = await withThreads(make);
      await repo.saveTurn(turn("t1", 1));
      await repo.saveTurn(turn("t1", 1, "d1", { reply: "Otra respuesta." }));
      const thread = await repo.get("d1");
      expect(thread?.turns).toHaveLength(1);
      expect(thread?.turns[0]?.reply).toBe("Otra respuesta.");
    });

    it("is not corrupted by a caller that mutates what it saved or got back", async () => {
      const repo = await withThreads(make);
      const t = turn("t1", 1);
      await repo.saveTurn(t);
      (t as { reply: string }).reply = "tampered";
      const got = await repo.get("d1");
      (got?.turns[0] as { question: string }).question = "tampered";
      const again = await repo.get("d1");
      expect(again?.turns[0]?.reply).toBe("La tasa de paro fue del 10,18 % [c1].");
      expect(again?.turns[0]?.question).toBe("¿Eso significa que se vive mejor?");
    });
  });
}
