import { describe, expect, it } from "vitest";
import { englishIn, voseoIn } from "./prose.js";

describe("prose checks of the evaluation", () => {
  it("do not read voseo inside ordinary words with accented letters", () => {
    // `\b` without the u flag split these after an ASCII letter and matched "vení" or "sos".
    for (const text of ["venía", "venían", "mirándolo", "ésos", "Los datos venían de la EPA."])
      expect(voseoIn(text)).toBeUndefined();
  });

  it("find real voseo forms, and say which", () => {
    expect(voseoIn("Si querés comprobarlo, mirá la tabla.")).toBe("querés");
    expect(voseoIn("Vos sabés que no.")).toBe("Vos");
    expect(voseoIn("Tú sabes que no.")).toBeUndefined();
  });

  it("find English words the same way", () => {
    expect(englishIn("El draft dice")).toBe("draft");
    expect(englishIn("El borrador dice")).toBeUndefined();
  });
});
