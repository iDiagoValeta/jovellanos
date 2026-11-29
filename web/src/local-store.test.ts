import { describe, expect, it } from "vitest";
import {
  CHOICE_KEY,
  createLocalStore,
  HISTORY_CAP,
  HISTORY_KEY,
  type HistoryEntry,
  parseHistory,
} from "./local-store";

/** A Storage double that records every write, so "nothing was written" is checkable. */
function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const writes: string[] = [];
  return {
    data,
    writes,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      writes.push(k);
      data.set(k, v);
    },
    removeItem: (k: string) => {
      data.delete(k);
    },
  };
}

const entry = (
  n: number,
  at = `2026-11-${String((n % 28) + 1).padStart(2, "0")}T10:00:00.000Z`,
): HistoryEntry => ({
  id: `d${n}`,
  claim: `Afirmación ${n}`,
  verdict: null,
  at,
});

describe("the local history", () => {
  it("before any choice keeps the history in memory and writes nothing", () => {
    const s = memoryStorage();
    const store = createLocalStore(s);
    expect(store.choice()).toBeNull();
    store.add(entry(1));
    store.settle("d1", "justified");
    expect(store.history().map((e) => e.id)).toEqual(["d1"]);
    expect(s.writes).toEqual([]);
  });

  it("always keeps a preference the reader sets by hand, consent or not", () => {
    const s = memoryStorage();
    const store = createLocalStore(s);
    store.setPref("jovellanos-theme", "dark");
    expect(s.writes).toEqual(["jovellanos-theme"]);
    store.setChoice("none");
    expect(createLocalStore(s).getPref("jovellanos-theme")).toBe("dark");
  });

  it("with 'local' persists the visit so far and survives a new page", () => {
    const s = memoryStorage();
    const store = createLocalStore(s);
    store.add(entry(1));
    store.setPref("jovellanos-theme", "dark");
    store.setChoice("local");
    store.add(entry(2));
    const again = createLocalStore(s);
    expect(again.choice()).toBe("local");
    expect(again.history().map((e) => e.id)).toEqual(["d2", "d1"]);
    expect(again.getPref("jovellanos-theme")).toBe("dark");
  });

  it("with 'none' writes only the choice and forgets the stored history", () => {
    const s = memoryStorage();
    const store = createLocalStore(s);
    store.setChoice("local");
    store.add(entry(1));
    store.setChoice("none");
    expect([...s.data.keys()]).toEqual([CHOICE_KEY]);
    s.writes.length = 0;
    store.add(entry(2));
    expect(s.writes).toEqual([]);
    // The visit still has its history, in memory.
    expect(store.history().map((e) => e.id)).toEqual(["d2", "d1"]);
    expect(createLocalStore(s).history()).toEqual([]);
  });

  it("puts the newest first, moves a repeated id to the top and caps the list", () => {
    const store = createLocalStore(memoryStorage());
    for (let i = 0; i < HISTORY_CAP + 7; i++) store.add(entry(i));
    const list = store.history();
    expect(list).toHaveLength(HISTORY_CAP);
    expect(list[0]?.id).toBe(`d${HISTORY_CAP + 6}`);
    store.add(entry(50));
    expect(store.history()[0]?.id).toBe("d50");
    expect(store.history().filter((e) => e.id === "d50")).toHaveLength(1);
  });

  it("remembers the conversation a reader started from a dictamen, and stores it", () => {
    const storage = memoryStorage({ [CHOICE_KEY]: "local" });
    const store = createLocalStore(storage);
    store.add(entry(1));
    store.continueIn({
      id: "d1",
      claim: "Afirmación 1",
      verdict: "justified",
      at: new Date().toISOString(),
      thread: "abc",
    });
    expect(store.threadOf("d1")).toBe("abc");
    // A dictamen opened from someone else's link joins the history once continued.
    store.continueIn({
      id: "x9",
      claim: "Ajena",
      verdict: "misleading",
      at: new Date().toISOString(),
      thread: "def",
    });
    expect(store.history().map((e) => [e.id, e.thread])).toEqual([
      ["x9", "def"],
      ["d1", "abc"],
    ]);
    expect(parseHistory(storage.data.get(HISTORY_KEY) ?? null).map((e) => e.thread)).toEqual(["def", "abc"]);
    // A malformed thread id is dropped, the entry kept.
    const raw = JSON.stringify({
      v: 1,
      entries: [{ id: "d1", claim: "c", verdict: null, at: new Date().toISOString(), thread: "<x>" }],
    });
    expect(parseHistory(raw)[0]).not.toHaveProperty("thread");
  });

  it("settles the verdict only of an entry it already has", () => {
    const s = memoryStorage();
    const store = createLocalStore(s);
    store.setChoice("local");
    store.add(entry(1));
    store.settle("d1", "justified");
    store.settle("someone-elses", "unjustified");
    expect(store.history()).toEqual([{ ...entry(1), verdict: "justified" }]);
    expect(store.has("someone-elses")).toBe(false);
    expect(createLocalStore(s).history()[0]?.verdict).toBe("justified");
  });

  it("clears the history without touching the choice, and can undo it", () => {
    const s = memoryStorage();
    const store = createLocalStore(s);
    store.setChoice("local");
    store.add(entry(1));
    store.add(entry(2));
    const before = store.history();
    store.clearHistory();
    expect(store.history()).toEqual([]);
    expect(s.data.has(HISTORY_KEY)).toBe(false);
    expect(s.data.get(CHOICE_KEY)).toBe("local");
    store.restore(before);
    expect(
      createLocalStore(s)
        .history()
        .map((e) => e.id),
    ).toEqual(["d2", "d1"]);
  });

  it("survives corrupt or hostile storage", () => {
    for (const raw of ["{", "null", "[]", '{"v":2,"entries":[]}', '{"v":1,"entries":"x"}']) {
      const store = createLocalStore(memoryStorage({ [CHOICE_KEY]: "local", [HISTORY_KEY]: raw }));
      expect(store.history()).toEqual([]);
    }
    const mixed = JSON.stringify({
      v: 1,
      entries: [
        { id: "ok", claim: "Bien", verdict: "nonsense", at: "2026-11-01T00:00:00Z" },
        { id: "ok", claim: "Repetida", verdict: null, at: "2026-11-02T00:00:00Z" },
        { id: 3, claim: "Sin id", at: "2026-11-01T00:00:00Z" },
        { id: "bad-date", claim: "Fecha", at: "ayer" },
        null,
      ],
    });
    expect(parseHistory(mixed)).toEqual([
      { id: "ok", claim: "Bien", verdict: null, at: "2026-11-01T00:00:00Z" },
    ]);
    // A stored value under an unknown choice is ignored, and a throwing storage is not fatal.
    expect(createLocalStore(memoryStorage({ [CHOICE_KEY]: "maybe" })).choice()).toBeNull();
    const throwing = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    const store = createLocalStore(throwing);
    store.setChoice("local");
    store.add(entry(1));
    expect(store.history()).toHaveLength(1);
    expect(createLocalStore(null).history()).toEqual([]);
  });

  it("reads a stored history newest first, whatever order it was stored in", () => {
    const stored = [
      entry(2, "2026-11-02T10:00:00Z"),
      entry(9, "2026-11-09T10:00:00Z"),
      entry(5, "2026-11-05T10:00:00Z"),
    ];
    const raw = JSON.stringify({ v: 1, entries: stored });
    expect(parseHistory(raw).map((e) => e.id)).toEqual(["d9", "d5", "d2"]);
  });

  it("caps a stored or restored history at HISTORY_CAP entries", () => {
    const many = Array.from({ length: HISTORY_CAP + 5 }, (_, i) =>
      entry(i, new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString()),
    );
    expect(parseHistory(JSON.stringify({ v: 1, entries: many }))).toHaveLength(HISTORY_CAP);
    const s = memoryStorage({ [CHOICE_KEY]: "local" });
    const store = createLocalStore(s);
    store.restore(many);
    expect(store.history()).toHaveLength(HISTORY_CAP);
    expect(parseHistory(s.data.get(HISTORY_KEY) ?? null)).toHaveLength(HISTORY_CAP);
  });

  it("replaces and stores the claim when it settles, and writes nothing when nothing changes", () => {
    const s = memoryStorage({ [CHOICE_KEY]: "local" });
    const store = createLocalStore(s);
    store.add(entry(1));
    store.settle("d1", "justified", "El paro ha bajado");
    expect(store.history()[0]).toMatchObject({ verdict: "justified", claim: "El paro ha bajado" });
    expect(parseHistory(s.data.get(HISTORY_KEY) ?? null)[0]?.claim).toBe("El paro ha bajado");
    s.writes.length = 0;
    store.settle("d1", "justified", "El paro ha bajado");
    store.settle("d1", "justified");
    expect(s.writes).toEqual([]);
  });

  it("tells subscribers about every change, once, and stops when they unsubscribe", () => {
    const store = createLocalStore(memoryStorage());
    let calls = 0;
    const off = store.subscribe(() => {
      calls += 1;
    });
    store.add(entry(1));
    expect(calls).toBe(1);
    store.settle("d1", "justified");
    expect(calls).toBe(2);
    store.settle("d1", "justified"); // no change, no call
    expect(calls).toBe(2);
    store.continueIn({ ...entry(1), verdict: "justified", thread: "t1" });
    expect(calls).toBe(3);
    const before = store.history();
    store.clearHistory();
    expect(calls).toBe(4);
    store.restore(before);
    expect(calls).toBe(5);
    store.setChoice("none");
    expect(calls).toBe(6);
    off();
    store.add(entry(2));
    expect(calls).toBe(6);
  });

  it("clears the history in memory without touching storage it was never allowed to write", () => {
    const s = memoryStorage({ [HISTORY_KEY]: JSON.stringify({ v: 1, entries: [entry(1)] }) });
    const removed: string[] = [];
    const store = createLocalStore({ ...s, removeItem: (k: string) => removed.push(k) });
    store.add(entry(2));
    store.clearHistory();
    expect(store.history()).toEqual([]);
    expect(removed).toEqual([]);
  });

  it("keeps what another tab stored, and never brings back a history it cleared", () => {
    // Two tabs of one browser: two stores over the same storage.
    const s = memoryStorage({ [CHOICE_KEY]: "local" });
    const a = createLocalStore(s);
    const b = createLocalStore(s);
    a.add(entry(1, "2026-11-01T10:00:00Z"));
    b.add(entry(2, "2026-11-02T10:00:00Z"));
    a.add(entry(3, "2026-11-03T10:00:00Z"));
    expect(parseHistory(s.data.get(HISTORY_KEY) ?? null).map((e) => e.id)).toEqual(["d3", "d2", "d1"]);
    // Tab B follows when told (the browser's storage event), and its subscribers hear of it.
    let heard = 0;
    b.subscribe(() => {
      heard += 1;
    });
    b.reload();
    expect(b.history().map((e) => e.id)).toEqual(["d3", "d2", "d1"]);
    expect(heard).toBe(1);
    a.clearHistory();
    b.settle("d2", "justified");
    expect(s.data.has(HISTORY_KEY)).toBe(false);
    b.add(entry(4, "2026-11-04T10:00:00Z"));
    expect(parseHistory(s.data.get(HISTORY_KEY) ?? null).map((e) => e.id)).toEqual(["d4"]);
  });
});
