import { describe, expect, it } from "vitest";
import { clip, NAME_MAX } from "./render";

describe("station names on the map", () => {
  it("cut a long name at a word, ending in an ellipsis", () => {
    // coste-laboral in the graph bench: this CNAE value wrapped to eleven lines.
    const cnae =
      "Suministro de energía eléctrica, gas, vapor y aire acondicionado; suministro de agua, actividades de saneamiento, gestión de residuos y descontaminación";
    const short = clip(cnae);
    expect(short.length).toBeLessThanOrEqual(NAME_MAX);
    expect(short.endsWith("…")).toBe(true);
    expect(cnae.startsWith(short.slice(0, -1))).toBe(true);
    expect(short).toBe("Suministro de energía eléctrica, gas, vapor y aire…");
  });

  it("leave a name that fits alone", () => {
    expect(clip("Encuesta de Población Activa (EPA)")).toBe("Encuesta de Población Activa (EPA)");
  });
});
