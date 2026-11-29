import type { Verdict } from "./types";

/**
 * What this browser keeps. Nothing here ever leaves the browser: there are no cookies and no
 * analytics. The history needs the reader's consent: until they choose, and
 * after "No guardar", it lives in memory for the visit. The choice itself is always kept, and so
 * are the interface preferences the reader sets by hand (theme, folded history, map closed): the AEPD's cookie
 * guide exempts such user-chosen settings from consent.
 */
export type StorageChoice = "local" | "none";

export interface HistoryEntry {
  id: string;
  claim: string;
  /** null while the dictamen is still being drafted. */
  verdict: Verdict | null;
  /** ISO date of when the claim was sent. */
  at: string;
  /** The conversation this reader started from the dictamen, if any: the entry then opens it. */
  thread?: string;
}

export const CHOICE_KEY = "jovellanos-storage-v1";
export const HISTORY_KEY = "jovellanos-history-v1";
/** Interface preferences the reader sets by hand: always kept, consent or not. */
export const PREF_KEYS = ["jovellanos-theme", "jovellanos-sidebar", "jovellanos-map"] as const;
export const HISTORY_CAP = 100;

const VERDICTS: ReadonlySet<string> = new Set(["justified", "unjustified", "misleading", "unverifiable"]);

/** A storage that may be missing or throw (private mode, blocked site data). */
type MaybeStorage = Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;

export interface LocalStore {
  choice(): StorageChoice | null;
  setChoice(choice: StorageChoice): void;
  /** True only when the reader chose to keep things in this browser. */
  canPersist(): boolean;
  /** Newest first. */
  history(): HistoryEntry[];
  /** A claim this reader sent: added on top (or moved there), the list capped. */
  add(entry: HistoryEntry): void;
  /** Fills in the verdict of an entry already in the history; anything else is ignored. */
  settle(id: string, verdict: Verdict, claim?: string): void;
  /**
   * The reader continued dictamen `id` in conversation `thread`: the entry now opens it (and moves
   * to the top); a dictamen not in the history yet joins it.
   */
  continueIn(entry: Omit<HistoryEntry, "thread"> & { thread: string }): void;
  /** The conversation this reader started from dictamen `id`, if any. */
  threadOf(id: string): string | undefined;
  has(id: string): boolean;
  clearHistory(): void;
  /** Puts back a history that was just cleared ("Deshacer"). */
  restore(entries: readonly HistoryEntry[]): void;
  /** Writes a preference the reader set by hand. */
  setPref(key: (typeof PREF_KEYS)[number], value: string): void;
  getPref(key: (typeof PREF_KEYS)[number]): string | null;
  subscribe(fn: () => void): () => void;
  /** Reads the stored choice and history again: another tab of this browser changed them. */
  reload(): void;
}

const read = (s: MaybeStorage, key: string): string | null => {
  try {
    return s?.getItem(key) ?? null;
  } catch {
    return null;
  }
};
/** True when the value was stored. */
const write = (s: MaybeStorage, key: string, value: string): boolean => {
  try {
    if (!s) return false;
    s.setItem(key, value);
    return true;
  } catch {
    /* full or blocked: the value just lasts for this visit */
    return false;
  }
};
const remove = (s: MaybeStorage, key: string): void => {
  try {
    s?.removeItem(key);
  } catch {
    /* blocked */
  }
};

/** Parses the stored list defensively: anything malformed is dropped, never thrown. */
export function parseHistory(raw: string | null): HistoryEntry[] {
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  const list = (data as { v?: unknown; entries?: unknown } | null)?.entries;
  if ((data as { v?: unknown } | null)?.v !== 1 || !Array.isArray(list)) return [];
  const out: HistoryEntry[] = [];
  const seen = new Set<string>();
  for (const e of list as unknown[]) {
    const o = e as Partial<Record<keyof HistoryEntry, unknown>> | null;
    if (!o || typeof o.id !== "string" || typeof o.claim !== "string" || typeof o.at !== "string") continue;
    if (seen.has(o.id) || Number.isNaN(Date.parse(o.at))) continue;
    const verdict = typeof o.verdict === "string" && VERDICTS.has(o.verdict) ? (o.verdict as Verdict) : null;
    seen.add(o.id);
    const thread =
      typeof o.thread === "string" && /^[A-Za-z0-9]{1,64}$/.test(o.thread) ? o.thread : undefined;
    out.push({ id: o.id, claim: o.claim, verdict, at: o.at, ...(thread ? { thread } : {}) });
  }
  out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return out.slice(0, HISTORY_CAP);
}

export function createLocalStore(storage: MaybeStorage): LocalStore {
  const storedChoice = read(storage, CHOICE_KEY);
  let choice: StorageChoice | null =
    storedChoice === "local" || storedChoice === "none" ? storedChoice : null;
  let entries: HistoryEntry[] = choice === "local" ? parseHistory(read(storage, HISTORY_KEY)) : [];
  const prefs = new Map<string, string>();
  for (const k of PREF_KEYS) {
    const v = read(storage, k);
    if (v !== null) prefs.set(k, v);
  }
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const fn of listeners) fn();
  };
  /** The storage holds this history (a write or a read worked), so a missing key means "cleared". */
  let backed = entries.length > 0;
  const persist = () => {
    if (choice === "local" && write(storage, HISTORY_KEY, JSON.stringify({ v: 1, entries }))) backed = true;
  };
  /**
   * Another tab may have written since this one last read: a change starts from what is stored, so
   * it never overwrites that tab's entries (or brings back a history it cleared).
   */
  const fresh = () => {
    if (choice !== "local") return;
    const raw = read(storage, HISTORY_KEY);
    // A blocked storage reads nothing: the history then lives on in memory for the visit.
    if (raw !== null) {
      entries = parseHistory(raw);
      backed = true;
    } else if (backed) entries = [];
  };

  return {
    choice: () => choice,
    canPersist: () => choice === "local",
    setChoice(next) {
      choice = next;
      write(storage, CHOICE_KEY, next);
      if (next === "local") persist();
      else remove(storage, HISTORY_KEY);
      notify();
    },
    history: () => entries.slice(),
    has: (id) => entries.some((e) => e.id === id),
    add(entry) {
      fresh();
      entries = [entry, ...entries.filter((e) => e.id !== entry.id)].slice(0, HISTORY_CAP);
      persist();
      notify();
    },
    settle(id, verdict, claim) {
      fresh();
      const e = entries.find((x) => x.id === id);
      if (!e || (e.verdict === verdict && (claim === undefined || e.claim === claim))) return;
      e.verdict = verdict;
      if (claim !== undefined) e.claim = claim;
      persist();
      notify();
    },
    continueIn(entry) {
      fresh();
      const previous = entries.find((e) => e.id === entry.id);
      const next = previous ? { ...previous, thread: entry.thread, at: entry.at } : entry;
      entries = [next, ...entries.filter((e) => e.id !== entry.id)].slice(0, HISTORY_CAP);
      persist();
      notify();
    },
    threadOf: (id) => entries.find((e) => e.id === id)?.thread,
    clearHistory() {
      entries = [];
      if (choice === "local") remove(storage, HISTORY_KEY);
      notify();
    },
    restore(list) {
      entries = list.slice(0, HISTORY_CAP);
      persist();
      notify();
    },
    setPref(key, value) {
      prefs.set(key, value);
      write(storage, key, value);
    },
    getPref: (key) => prefs.get(key) ?? null,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    reload() {
      const stored = read(storage, CHOICE_KEY);
      choice = stored === "local" || stored === "none" ? stored : choice;
      // Without consent the history is this tab's own, in memory: only a stored one is re-read.
      fresh();
      notify();
    },
  };
}

/** The page's store, over localStorage when it is reachable. */
function browserStorage(): MaybeStorage {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

let shared: LocalStore | null = null;
export function localStore(): LocalStore {
  if (!shared) {
    const store = createLocalStore(browserStorage());
    // Another tab sent a claim or cleared the history: this tab's list follows.
    if (typeof window !== "undefined")
      window.addEventListener("storage", (e) => {
        if (e.key === null || e.key === HISTORY_KEY || e.key === CHOICE_KEY) store.reload();
      });
    shared = store;
  }
  return shared;
}
