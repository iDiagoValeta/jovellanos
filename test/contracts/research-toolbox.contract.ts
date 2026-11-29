/**
 * Behaviour every ResearchToolbox must have for the application: tools are listed with a name
 * and a schema, a call returns an outcome whose observations the case file can use, a failing
 * tool is an error outcome (never an exception) and closing is safe to repeat. The real INE MCP
 * server needs uvx and the network, so its adapter runs here over a scripted session; the
 * live test (LIVE=1) covers the server itself.
 */
import { describe, expect, it } from "vitest";
import type { ResearchToolbox } from "../../src/application/ports/index.js";

export const DATA_TOOL = "ine_select_multiple_table_data";
export const FAILING_TOOL = "ine_select_operation";

/** A call whose nodes earlier calls already returned, so the toolbox can announce them. */
export interface AnnounceCase {
  readonly before: readonly (readonly [string, Record<string, unknown>])[];
  readonly call: readonly [string, Record<string, unknown>];
}

export function describeResearchToolbox(
  name: string,
  make: () => ResearchToolbox,
  announceCase?: AnnounceCase,
): void {
  describe(`ResearchToolbox contract: ${name}`, () => {
    it("lists tools with a name, a description and an object schema", async () => {
      const tools = await make().listTools();
      expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining([DATA_TOOL, FAILING_TOOL]));
      for (const t of tools) {
        expect(t.name).not.toBe("");
        expect(typeof t.description).toBe("string");
        expect(typeof t.parameters).toBe("object");
      }
    });

    it("returns the observations a data call contains, with INE's period labels", async () => {
      const outcome = await make().call(DATA_TOOL, { params: { requests: [{ table_id: "65334" }] } });
      expect(outcome.isError).toBe(false);
      expect(typeof outcome.content).toBe("string");
      expect(outcome.summary).not.toBe("");
      expect(outcome.observations.map((o) => [o.seriesCode, o.period, o.value])).toEqual([
        ["EPA452434", "2026T3", 10.18],
        ["EPA452434", "2026T2", 9.87],
      ]);
    });

    it("answers a failing tool with an error outcome that carries no observations", async () => {
      const outcome = await make().call(FAILING_TOOL, {});
      expect(outcome.isError).toBe(true);
      expect(outcome.observations).toEqual([]);
      expect(outcome.summary).not.toBe("");
    });

    it.skipIf(!announceCase)(
      "never reports again in a call's outcome a node it announced for it",
      async () => {
        const toolbox = make();
        const { before, call } = announceCase as AnnounceCase;
        for (const [tool, args] of before) await toolbox.call(tool, args);
        const announced = toolbox.announce?.(call[0], call[1]) ?? [];
        expect(announced.length).toBeGreaterThan(0);
        const outcome = await toolbox.call(call[0], call[1]);
        const ids = new Set(announced.map((n) => n.id));
        expect((outcome.nodes ?? []).filter((n) => ids.has(n.id))).toEqual([]);
        // Nor a second time.
        expect(toolbox.announce?.(call[0], call[1]) ?? []).toEqual([]);
      },
    );

    it("can be closed more than once", async () => {
      const toolbox = make();
      await toolbox.close();
      await expect(toolbox.close()).resolves.toBeUndefined();
    });
  });
}
