import type {
  ResearchToolbox,
  ResearchToolboxFactory,
  ToolOutcome,
  ToolSpec,
} from "../../../application/ports/index.js";
import type { TraceNode } from "../../../domain/dictamen.js";

export type ToolHandler = ToolOutcome | ((args: Readonly<Record<string, unknown>>) => ToolOutcome);

/**
 * Serves canned outcomes per tool name and records the calls it receives. `announcements` are the
 * nodes `announce` reports per tool name; like the real adapter, a call never reports again a node
 * that was announced.
 */
export class FixtureResearchToolbox implements ResearchToolbox {
  readonly calls: { name: string; args: Readonly<Record<string, unknown>> }[] = [];
  closed = false;
  private readonly announced = new Set<string>();

  constructor(
    private readonly specs: readonly ToolSpec[],
    private readonly handlers: Readonly<Record<string, ToolHandler>>,
    private readonly announcements: Readonly<Record<string, readonly TraceNode[]>> = {},
  ) {}

  announce(name: string): readonly TraceNode[] {
    const fresh = (this.announcements[name] ?? []).filter((n) => !this.announced.has(n.id));
    for (const n of fresh) this.announced.add(n.id);
    return fresh;
  }

  async listTools(): Promise<readonly ToolSpec[]> {
    return this.specs;
  }

  async call(name: string, args: Readonly<Record<string, unknown>>): Promise<ToolOutcome> {
    this.calls.push({ name, args });
    const handler = this.handlers[name];
    if (handler === undefined) throw new Error(`Unknown tool ${name}`);
    const outcome = typeof handler === "function" ? handler(args) : handler;
    const nodes = outcome.nodes?.filter((n) => !this.announced.has(n.id));
    if (!outcome.nodes) return outcome;
    const { nodes: _, ...rest } = outcome;
    return nodes && nodes.length > 0 ? { ...rest, nodes } : rest;
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

/** Opens the same fixture toolbox for every run, or a fresh one per run when given a builder. */
export class FixtureToolboxFactory implements ResearchToolboxFactory {
  opened = 0;

  constructor(private readonly build: () => ResearchToolbox) {}

  async open(): Promise<ResearchToolbox> {
    this.opened += 1;
    return this.build();
  }
}
