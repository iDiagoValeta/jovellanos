import { describe, expect, it } from "vitest";
import { extractNumbers, formatSpanish, parseSpanishNumber, scaleMultiplier } from "./spanish-numbers.js";

const values = (text: string) => extractNumbers(text).map((n) => n.readings.map((r) => r.value));
const raws = (text: string) => extractNumbers(text).map((n) => n.raw);

describe("parseSpanishNumber", () => {
  it("reads a decimal comma", () =>
    expect(parseSpanishNumber("10,18")).toEqual([{ value: 10.18, decimals: 2 }]));
  it("reads a decimal point", () =>
    expect(parseSpanishNumber("10.18")).toEqual([{ value: 10.18, decimals: 2 }]));
  it("reads thousands separators", () => {
    expect(parseSpanishNumber("1.234.567")).toEqual([{ value: 1234567, decimals: 0 }]);
  });
  it("reads a dot plus three digits as thousands only", () => {
    expect(parseSpanishNumber("3.500")).toEqual([{ value: 3500, decimals: 0 }]);
    expect(parseSpanishNumber("1.234")).toEqual([{ value: 1234, decimals: 0 }]);
  });
  it("keeps 0.500 as a decimal", () =>
    expect(parseSpanishNumber("0.500")).toEqual([{ value: 0.5, decimals: 3 }]));
  it("mixes separators: the last one is decimal", () => {
    expect(parseSpanishNumber("1.234,5")[0]).toEqual({ value: 1234.5, decimals: 1 });
    expect(parseSpanishNumber("1,234.5")[0]).toEqual({ value: 1234.5, decimals: 1 });
  });
  it("gives no reading to unreadable numerals", () => {
    expect(parseSpanishNumber("1,234,567")).toEqual([]);
    expect(parseSpanishNumber("1.2.3")).toEqual([]);
  });
});

describe("extractNumbers", () => {
  it("reads the direction a rise or fall word gives the figure right after it", () => {
    const directions = (text: string) => extractNumbers(text).map((n) => n.direction ?? null);
    expect(directions("subió 0,31 y ha aumentado en un 2 %")).toEqual(["up", "up"]);
    expect(directions("bajó 0,31, una caída de 2 puntos, descendió casi un 4 %")).toEqual([
      "down",
      "down",
      "down",
    ]);
    expect(directions("subió del 9,87 % al 10,18 %")).toEqual(["up", null]); // the comparison breaks the window
    expect(directions("un crecimiento vegetativo negativo de 123.261")).toEqual([null]);
    expect(directions("bajó hasta situarse durante este año en el 9")).toEqual([null]); // more than five words
    expect(directions("el aumento de la población fue de 123.261")).toEqual(["up"]);
    expect(directions("se mantiene bajo el umbral del 2 %")).toEqual([null]); // preposition, not "bajó"
    expect(directions("una pérdida de 0,3 puntos y una contracción del 1,2 %")).toEqual(["down", "down"]);
    expect(directions("subió 3,5 millones")).toEqual(["up"]);
    expect(directions("cayó -3,2 puntos; está por debajo del 10 %")).toEqual([null, null]);
  });

  it("finds figures with percent signs", () =>
    expect(values("subió un 25 % y un 3,5%")).toEqual([[25], [3.5]]));

  it("attaches the multiplier word", () => {
    const [a, b, c] = extractNumbers("3,5 millones, 120 mil y 2 mil millones");
    expect([a?.multiplier, b?.multiplier, c?.multiplier]).toEqual([1e6, 1e3, 1e9]);
  });

  it("classifies glued suffixes", () => {
    const [a, b, c] = extractNumbers("3,5M, 3,5millones y 20km");
    expect([a?.multiplier, b?.multiplier, c?.multiplier]).toEqual([1e6, 1e6, 1]);
    expect(raws("3,5M")).toEqual(["3,5"]);
  });

  it("keeps unreadable numerals so the notary can object", () => {
    expect(extractNumbers("hay 1,234,567 parados")[0]?.readings).toEqual([]);
  });

  it("reads explicit minus signs but not hyphenated ranges", () => {
    expect(extractNumbers("cayó -3,2 puntos")[0]?.negative).toBe(true);
    expect(extractNumbers("cayó (-3,2)")[0]?.negative).toBe(true);
    expect(extractNumbers("entre 10-12 puntos").map((n) => n.negative)).toEqual([false, false]);
  });

  it("reads number words", () => {
    const m = extractNumbers("un millón, medio millón, dos mil millones, mil euros, la mitad y el triple");
    expect(m.map((n) => [n.readings[0]?.value, n.multiplier])).toEqual([
      [1, 1e6],
      [0.5, 1e6],
      [2, 1e9],
      [1, 1e3],
      [0.5, 1],
      [3, 1],
    ]);
  });

  describe("exemptions", () => {
    it("skips a year after a year context", () => {
      expect(values("En 2026 subió")).toEqual([]);
      expect(values("desde 2019 hasta 2026")).toEqual([]);
      expect(values("entre 2019 y 2026")).toEqual([]);
      expect(values("el 15 de octubre de 2026")).toEqual([]);
      expect(values("2026 fue un buen año")).toEqual([]);
    });
    it("checks a 1900-2100 integer that is a quantity", () => {
      expect(values("cobra 2000 euros")).toEqual([[2000]]);
      expect(values("más de 2000 euros")).toEqual([[2000]]);
      expect(values("en 2000 euros")).toEqual([[2000]]);
      expect(values("hay 2000 personas")).toEqual([[2000]]);
    });
    it("skips period labels", () => expect(values("en 2026T3, 2026M10 y T3")).toEqual([]));
    it("skips ordinals", () => expect(values("el 3.º, 2ª, 1er y 1.er puesto")).toEqual([]));
    it("skips ISO and day-month dates", () => {
      expect(values("el 2026-07-01")).toEqual([]);
      expect(values("el 15/10/2026 y el 15 de octubre")).toEqual([]);
    });
    it("skips series codes and refs", () => expect(values("serie EPA452434 [c1] [k2]")).toEqual([]));
    it("skips age bands and durations", () => {
      expect(values("de 16 a 64 años")).toEqual([]);
      expect(values("de 65 y más años y menores de 25 años")).toEqual([]);
      expect(values("en los últimos 12 meses, 3 trimestres y 45años")).toEqual([]);
    });
    it("skips base 100", () => expect(values("índice base 100")).toEqual([]));
  });

  it("does not erase real figures next to units", () => {
    expect(values("1500 m2 y 10 °C")).toEqual([[1500], [10]]);
  });

  it("keeps integers outside the year range", () =>
    expect(values("hay 2500 personas, 1800 euros")).toEqual([[2500], [1800]]));
  it("does not take a sentence full stop as a decimal point", () =>
    expect(values("Fue 10,18.")).toEqual([[10.18]]));
});

describe("helpers", () => {
  it("maps INE scale words to multipliers", () => {
    expect([scaleMultiplier(""), scaleMultiplier(" Miles "), scaleMultiplier("Millones")]).toEqual([
      1, 1e3, 1e6,
    ]);
  });
  it("formats with a decimal comma", () => expect(formatSpanish(10.18)).toBe("10,18"));
});
