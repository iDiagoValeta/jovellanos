import { describe, expect, it } from "vitest";
import { compute, isComputationKind } from "./computations.js";

describe("compute", () => {
  it("difference is b - a", () => expect(compute("difference", [9.87, 10.18])).toBe(0.31));
  it("percent_change is (b - a) / a * 100", () => expect(compute("percent_change", [50, 62.5])).toBe(25));
  it("ratio is a / b", () => expect(compute("ratio", [10, 4])).toBe(2.5));
  it("sum adds any number of values", () => expect(compute("sum", [1, 2, 3.5])).toBe(6.5));
  it("mean averages any number of values", () => expect(compute("mean", [2, 4, 9])).toBe(5));
  it("drops binary float noise", () => expect(compute("sum", [0.1, 0.2])).toBe(0.3));

  it("is undefined for the wrong arity", () => {
    expect(compute("difference", [1])).toBeNull();
    expect(compute("percent_change", [1, 2, 3])).toBeNull();
    expect(compute("sum", [])).toBeNull();
    expect(compute("mean", [])).toBeNull();
  });

  it("is undefined when dividing by zero", () => {
    expect(compute("percent_change", [0, 5])).toBeNull();
    expect(compute("ratio", [5, 0])).toBeNull();
  });

  it("recognises its kinds", () => {
    expect(isComputationKind("ratio")).toBe(true);
    expect(isComputationKind("median")).toBe(false);
  });
});
