/**
 * In-process registry of runs (verifications, conversation turns) with event replay for late
 * subscribers. A run ends with its `final` event (whose result `resultOf` extracts) or its `error`.
 */
import type { Dictamen } from "../domain/dictamen.js";
import type { ProgressEvent } from "./ports/index.js";

type RunEvent = { readonly type: string; readonly id: string };

interface Run<E, R> {
  readonly events: E[];
  readonly listeners: Set<(event: E) => void>;
  readonly controller: AbortController;
  state: "running" | "done" | "failed";
  result?: R | undefined;
}

export interface RunRegistryOptions<E, R> {
  /** The result a `final` event carries. */
  readonly resultOf: (event: E) => R | undefined;
  /** The single event an unknown id gets. */
  readonly unknown: (id: string, at: string) => E;
  /** Finished runs kept for replay; the oldest are dropped past this (they stay in the repository). */
  readonly maxFinished?: number;
}

/** Options for verification runs. */
export const VERIFICATION_RUNS: RunRegistryOptions<ProgressEvent, Dictamen> = {
  resultOf: (e) => (e.type === "final" ? e.dictamen : undefined),
  unknown: (id, at) => ({
    type: "error",
    id,
    message: "No existe ninguna verificación con ese identificador.",
    at,
  }),
};

export class RunRegistry<E extends RunEvent = ProgressEvent, R = Dictamen> {
  private readonly runs = new Map<string, Run<E, R>>();
  private readonly maxFinished: number;

  constructor(private readonly options: RunRegistryOptions<E, R>) {
    this.maxFinished = options.maxFinished ?? 200;
  }

  private readonly work = new Set<Promise<unknown>>();

  /** Tracks background work of a run (the investigation, which owns the toolbox) until it settles. */
  track(work: Promise<unknown>): void {
    const done = work.then(
      () => undefined,
      () => undefined,
    );
    this.work.add(done);
    void done.then(() => this.work.delete(done));
  }

  /** Resolves when all tracked work has settled, including work of runs that were aborted. */
  async idle(): Promise<void> {
    while (this.work.size > 0) await Promise.all([...this.work]);
  }

  /** Number of runs still in progress. */
  get running(): number {
    let n = 0;
    for (const r of this.runs.values()) if (r.state === "running") n++;
    return n;
  }

  has(id: string): boolean {
    return this.runs.has(id);
  }

  create(id: string): AbortController {
    if (this.runs.has(id)) throw new Error(`Run id ${id} already exists`);
    const run: Run<E, R> = {
      events: [],
      listeners: new Set(),
      controller: new AbortController(),
      state: "running",
    };
    this.runs.set(id, run);
    return run.controller;
  }

  emit(id: string, event: E): void {
    const run = this.runs.get(id);
    if (!run) return;
    run.events.push(event);
    if (event.type === "final") {
      run.state = "done";
      run.result = this.options.resultOf(event);
    } else if (event.type === "error") run.state = "failed";
    for (const listener of [...run.listeners]) {
      try {
        listener(event);
      } catch {
        // A broken subscriber must never affect the run or the others.
      }
    }
    if (run.state !== "running") {
      run.listeners.clear();
      this.evict();
    }
  }

  /** Replays past events, then streams new ones. Unknown id: a single `error` event. */
  subscribe(id: string, listener: (event: E) => void, now: () => string): () => void {
    const run = this.runs.get(id);
    if (!run) {
      listener(this.options.unknown(id, now()));
      return () => {};
    }
    for (const event of [...run.events]) {
      try {
        listener(event);
      } catch {
        // Same rule as in emit: a broken subscriber never breaks the replay.
      }
    }
    if (run.state !== "running") return () => {};
    run.listeners.add(listener);
    return () => run.listeners.delete(listener);
  }

  /** The events a run kept in memory has emitted so far, in order. */
  events(id: string): readonly E[] {
    return this.runs.get(id)?.events ?? [];
  }

  state(id: string): { state: "running" } | { state: "done"; result: R } | "failed" | undefined {
    const run = this.runs.get(id);
    if (!run) return undefined;
    if (run.state === "running") return { state: "running" };
    if (run.state === "failed" || run.result === undefined) return "failed";
    return { state: "done", result: run.result };
  }

  abort(id: string): boolean {
    const run = this.runs.get(id);
    if (run === undefined) return false;
    if (run.state !== "running") return false;
    run.controller.abort();
    return true;
  }

  /** Aborts every run in progress (shutdown). */
  abortAll(): void {
    for (const run of this.runs.values()) if (run.state === "running") run.controller.abort();
  }

  private evict(): void {
    const finished = [...this.runs].filter(([, r]) => r.state !== "running");
    for (const [id] of finished.slice(0, Math.max(0, finished.length - this.maxFinished)))
      this.runs.delete(id);
  }
}
