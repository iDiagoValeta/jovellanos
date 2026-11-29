/**
 * One real verification through the whole composition: the model, the INE MCP server (uvx) and the
 * raw INE API. Skipped unless LIVE=1 (network, uv and a model endpoint (MODEL_*) in the environment or in the
 * git-ignored env file); never runs in CI. It costs a few cents and takes a minute or two.
 *   LIVE=1 pnpm exec vitest run test/live/full-verification.test.ts
 */
import { describe, expect, it } from "vitest";
import type { ProgressEvent } from "../../src/application/ports/index.js";
import { build } from "../../src/composition/build.js";
import { loadConfig } from "../../src/composition/config.js";

const CLAIM = "La tasa de paro en España es superior al 10%";

/** The raw INE API value for one observation, fetched here and not through the ledger adapter. */
async function rawValue(base: string, code: string, isoDate: string): Promise<number | undefined> {
  const res = await fetch(`${base}/DATOS_SERIE/${code}?date=${isoDate.replaceAll("-", "")}&det=2`);
  const json = (await res.json()) as { Data?: { Valor?: number }[] };
  return json.Data?.[0]?.Valor;
}

describe.skipIf(!process.env.LIVE)("live verification", () => {
  it("verifies one claim end to end and every citation equals the raw INE value", async () => {
    try {
      process.loadEnvFile(); // the repository's git-ignored env file; never overrides set variables
    } catch {
      // No env file: the variables must come from the environment.
    }
    const config = loadConfig({ ...process.env, JOVELLANOS_OFFLINE: undefined, DATABASE_PATH: ":memory:" });
    const { verify, sqlite } = build(config);
    try {
      const { id } = await verify.start(CLAIM);
      const events: ProgressEvent[] = [];
      const last = await new Promise<ProgressEvent>((resolve) => {
        const unsubscribe = verify.subscribe(id, (e) => {
          events.push(e);
          if (e.type === "final" || e.type === "error") {
            unsubscribe();
            resolve(e);
          }
        });
      });
      expect(last.type).toBe("final");
      if (last.type !== "final") return;
      const d = last.dictamen;

      // Only the outcome is printed: never the configuration.
      console.log(
        JSON.stringify({
          verdict: d.verdict,
          headline: d.headline,
          citations: d.citations.map(
            (c) => `${c.observation.seriesCode} ${c.observation.period} = ${c.observation.value}`,
          ),
          objections: d.objections.map((o) => o.code),
          model: d.model,
          seconds: Math.round(d.durationMs / 1000),
        }),
      );

      expect(["justified", "unjustified", "misleading", "unverifiable"]).toContain(d.verdict);
      // Either clean, or honestly downgraded with the reasons listed.
      expect(d.objections.length === 0 || d.verdict === "unverifiable").toBe(true);
      if (d.verdict !== "unverifiable") expect(d.citations.length).toBeGreaterThan(0);

      for (const c of d.citations) {
        const raw = await rawValue(config.ineApiBaseUrl, c.observation.seriesCode, c.observation.date);
        expect(raw, `raw INE value of ${c.observation.seriesCode} ${c.observation.period}`).toBe(
          c.observation.value,
        );
      }
      if (d.objections.length === 0) {
        const notary = events.flatMap((e) => (e.type === "notary" ? [e] : []));
        expect(notary.length).toBeGreaterThanOrEqual(d.citations.length);
        expect(notary.slice(-d.citations.length).every((n) => n.ok)).toBe(true);
      }
    } finally {
      await verify.shutdown(5000);
      sqlite?.close();
    }
  }, 360_000);
});
