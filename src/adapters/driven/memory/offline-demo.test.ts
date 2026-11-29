import { describe, expect, it } from "vitest";
import type { ProgressEvent } from "../../../application/ports/index.js";
import { VerifyClaim } from "../../../application/verify-claim.js";
import type { TraceNode } from "../../../domain/dictamen.js";
import { FixedClock } from "./fixed-clock.js";
import { MemoryDictamenRepository } from "./memory-dictamen-repository.js";
import { OfflineDemoLedger, OfflineDemoModel, OfflineDemoToolboxFactory } from "./offline-demo.js";
import { SequentialIdGenerator } from "./sequential-id-generator.js";

async function demo() {
  const app = new VerifyClaim({
    model: new OfflineDemoModel(),
    toolboxes: new OfflineDemoToolboxFactory(),
    ledger: new OfflineDemoLedger(),
    repository: new MemoryDictamenRepository(),
    clock: new FixedClock(),
    ids: new SequentialIdGenerator(),
    maxSteps: 12,
  });
  const { id } = await app.start("El paro en España supera el 10 %");
  return new Promise<ProgressEvent[]>((resolve) => {
    const seen: ProgressEvent[] = [];
    app.subscribe(id, (e) => {
      seen.push(e);
      if (e.type === "final" || e.type === "error") resolve(seen);
    });
  });
}

describe("offline demo map", () => {
  it("emits a connected DAG that ends in the cited observations", async () => {
    const final = (await demo()).at(-1);
    if (final?.type !== "final") throw new Error("demo did not finish");
    const nodes: TraceNode[] = final.dictamen.trail.flatMap((s) => s.nodes ?? []);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    expect(byId.size).toBe(nodes.length);

    // A parent always appears before its child, so the web can grow the map step by step.
    nodes.forEach((n, i) => {
      for (const p of n.parents) expect(nodes.findIndex((x) => x.id === p)).toBeLessThan(i);
    });
    // Every node descends from the operation: one connected component.
    const rootOf = (n: TraceNode): string => {
      const parent = byId.get(n.parents[0] ?? "");
      return parent ? rootOf(parent) : n.id;
    };
    expect(new Set(nodes.map(rootOf))).toEqual(new Set(["op:EPA"]));

    // The cited observations are nodes, and the calculation hangs from them.
    for (const c of final.dictamen.citations)
      expect(byId.has(`obs:${c.observation.seriesCode}@${c.observation.period}`)).toBe(true);
    expect(byId.get("calc:1")?.parents).toEqual(["obs:EPA452434@2026T2", "obs:EPA452434@2026T3"]);
    expect(nodes.map((n) => n.kind)).toEqual([
      "operation",
      "table",
      "variable",
      "variable",
      "variable",
      "series",
      "observation",
      "observation",
      "calculation",
    ]);
  });
});
