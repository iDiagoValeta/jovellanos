import { describe, expect, it } from "vitest";
import { splitRefs } from "./refs";

const known = new Set(["c1", "c2", "k1"]);

describe("references in the reasoning", () => {
  it("keeps a reference with the word before it and the punctuation after it", () => {
    expect(splitRefs("por encima del umbral que cita la afirmación [k1]. Además", known)).toEqual([
      { text: "por encima del umbral que cita la " },
      { before: "afirmación", ref: "k1", after: "." },
      { text: " Además" },
    ]);
  });

  it("glues closing punctuation of several kinds, and handles refs in a row", () => {
    // As tidy() writes it: a no-break space keeps "10,18 %" together.
    expect(splitRefs("del 10,18\u00a0% [c1], y [c2]).", known)).toEqual([
      { text: "del " },
      { before: "10,18\u00a0%", ref: "c1", after: "," },
      { text: " " },
      { before: "y", ref: "c2", after: ")." },
    ]);
  });

  it("leaves unknown references as plain text", () => {
    expect(splitRefs("un dato [c9] suelto", known)).toEqual([{ text: "un dato [c9] suelto" }]);
  });
});
