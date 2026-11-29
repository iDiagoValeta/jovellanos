import { describe, expect, it } from "vitest";
import { MAX_CITATIONS, MAX_COMPUTATIONS, parseDraft } from "./draft-parser.js";

const valid = {
  verdict: "unverifiable",
  headline: "Sin datos",
  reasoning: "El INE no publica eso.",
};
const parse = (o: unknown) => parseDraft(JSON.stringify(o));
const error = (o: unknown) => {
  const r = parse(o);
  return r.ok ? "" : r.error;
};

describe("parseDraft", () => {
  it("accepts a minimal draft and defaults the optional arrays", () => {
    const r = parse(valid);
    expect(r.ok && r.draft).toMatchObject({ citations: [], computations: [], caveats: [] });
  });

  it("rejects bad JSON and non-objects", () => {
    expect(parseDraft("{").ok).toBe(false);
    expect(error([])).toContain("object");
  });

  it("validates verdict, headline and reasoning", () => {
    expect(error({ ...valid, verdict: "maybe" })).toContain("verdict");
    expect(error({ ...valid, headline: " " })).toContain("headline");
    expect(error({ ...valid, reasoning: 3 })).toContain("reasoning");
  });

  it("validates citations", () => {
    expect(
      error({ ...valid, citations: [{ ref: "c1", seriesCode: "X1", period: "2026", value: "10" }] }),
    ).toContain("value");
    expect(error({ ...valid, citations: [{ seriesCode: "X1", period: "2026", value: 1 }] })).toContain("ref");
  });

  it("validates computations", () => {
    expect(
      error({ ...valid, computations: [{ ref: "k1", kind: "median", inputs: ["c1"], result: 1 }] }),
    ).toContain("kind");
    expect(error({ ...valid, computations: [{ ref: "k1", kind: "sum", inputs: [], result: 1 }] })).toContain(
      "inputs",
    );
  });

  it("sends back a computation whose inputs do not fit its kind", () => {
    const cs = [1, 2, 3].map((i) => ({ ref: `c${i}`, seriesCode: "X1", period: `2026M${i}`, value: i }));
    const draft = (kind: string, inputs: string[]) => ({
      ...valid,
      citations: cs,
      computations: [{ ref: "k1", kind, inputs, result: 1 }],
    });
    expect(error(draft("sum", ["c1"]))).toMatch(/"sum" and needs at least 2 inputs.*has 1/);
    expect(error(draft("mean", ["c1"]))).toContain("at least 2 inputs");
    expect(error(draft("difference", ["c1"]))).toContain("exactly 2 inputs");
    expect(error(draft("ratio", ["c1", "c2", "c3"]))).toContain("exactly 2 inputs");
    expect(error(draft("sum", ["c1", "c9"]))).toContain('"c9", which is not a ref');
    expect(parse(draft("sum", ["c1", "c2", "c3"])).ok).toBe(true);
    expect(parse(draft("percent_change", ["c1", "c2"])).ok).toBe(true);
  });

  it("rejects repeated refs", () => {
    const c = { ref: "c1", seriesCode: "X1", period: "2026", value: 1 };
    expect(error({ ...valid, citations: [c, c] })).toContain("more than once");
  });

  it("caps citations and computations", () => {
    const c = (i: number) => ({ ref: `c${i}`, seriesCode: "X1", period: "2026", value: 1 });
    const k = (i: number) => ({ ref: `k${i}`, kind: "sum", inputs: ["c0", "c1"], result: 2 });
    const many = (n: number, f: (i: number) => unknown) => Array.from({ length: n }, (_, i) => f(i));
    expect(parse({ ...valid, citations: many(MAX_CITATIONS, c) }).ok).toBe(true);
    expect(error({ ...valid, citations: many(MAX_CITATIONS + 1, c) })).toContain("maximum is 12");
    const cited = many(2, c);
    expect(parse({ ...valid, citations: cited, computations: many(MAX_COMPUTATIONS, k) }).ok).toBe(true);
    expect(error({ ...valid, citations: cited, computations: many(MAX_COMPUTATIONS + 1, k) })).toContain(
      "maximum is 12",
    );
  });
});
