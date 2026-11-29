import { describe, expect, it } from "vitest";
import { mcpObservations } from "../../test/support/ine-fixtures.js";
import type { Citation, Dictamen, Observation } from "./dictamen.js";
import { extractNumbers, type MentionedNumber } from "./spanish-numbers.js";
import { citedRefs, threadFigures } from "./thread.js";
import { describeProblem, groundInThread } from "./thread-grounding.js";

const { t3, t2 } = mcpObservations(); // EPA452434: 10.18 (2026T3), 9.87 (2026T2), rates

const cite = (ref: string, observation: Observation): Citation => ({
  ref,
  observation,
  apiUrl: `https://servicios.ine.es/x/${ref}`,
  ineUrl: "https://www.ine.es/t",
  note: "",
});

const dictamen = (id: string, over: Partial<Dictamen> = {}): Dictamen => ({
  id,
  claim: `Afirmación ${id}`,
  verdict: "justified",
  headline: "Titular",
  reasoning: "Razonamiento",
  citations: [cite("c1", t3), cite("c2", t2)],
  computations: [{ ref: "k1", kind: "difference", inputs: ["c2", "c1"], result: 0.31, label: "Variación" }],
  caveats: [],
  trail: [],
  objections: [],
  model: "m",
  createdAt: "2026-11-28T10:00:00.000Z",
  durationMs: 1,
  ...over,
});

const births: Observation = {
  seriesCode: "MNP1",
  seriesName: "Nacimientos. Total Nacional.",
  period: "2024",
  date: "2024-01-01",
  value: 318.005,
  unit: "Personas",
  scale: "Miles",
};
const population: Observation = {
  seriesCode: "ECP1",
  seriesName: "Población residente.",
  period: "2026T3",
  date: "2026-07-01",
  value: 49.4,
  unit: "Personas",
  scale: "Millones",
};

/** The critic's figures: youth unemployment 24,87 % and 2.481,3 thousand people (scale Miles). */
const youth: Observation = { ...t3, seriesCode: "EPA9", period: "2025", date: "2025-01-01", value: 24.87 };
const unemployed: Observation = {
  seriesCode: "EPA7",
  seriesName: "Parados. Total Nacional.",
  period: "2026T3",
  date: "2026-07-01",
  value: 2481.3,
  unit: "Personas",
  scale: "Miles",
};

describe("threadFigures", () => {
  it("numbers the verified figures of every dictamen across the thread, in order", () => {
    const figures = threadFigures([
      dictamen("a"),
      dictamen("b", { citations: [cite("c1", births)], computations: [] }),
    ]);
    expect(figures.sources.map((s) => [s.ref, s.dictamenId, s.localRef])).toEqual([
      ["c1", "a", "c1"],
      ["c2", "a", "c2"],
      ["c3", "b", "c1"],
    ]);
    expect(figures.calculations).toEqual([
      expect.objectContaining({
        ref: "k1",
        dictamenId: "a",
        localRef: "k1",
        inputs: ["c2", "c1"],
        result: 0.31,
      }),
    ]);
    expect(figures.sources[2]?.claim).toBe("Afirmación b");
  });

  it("leaves a downgraded dictamen out whole, even the citations the ledger confirmed", () => {
    const downgraded = dictamen("a", {
      verdict: "unverifiable",
      objections: [{ code: "bad_arithmetic", ref: "k1", detail: "x" }],
    });
    expect(threadFigures([downgraded])).toEqual({ sources: [], calculations: [] });
    const figures = threadFigures([downgraded, dictamen("b", { computations: [] })]);
    expect(figures.sources.map((s) => [s.ref, s.dictamenId])).toEqual([
      ["c1", "b"],
      ["c2", "b"],
    ]);
  });

  it("keeps a computation only when all its inputs are kept", () => {
    const missingInput = dictamen("a", {
      computations: [{ ref: "k1", kind: "difference", inputs: ["c2", "c9"], result: 1, label: "" }],
    });
    expect(threadFigures([missingInput]).calculations).toEqual([]);
  });
});

describe("citedRefs", () => {
  it("lists known thread refs in order of first mention, once", () => {
    const figures = threadFigures([dictamen("a")]);
    expect(citedRefs("10,18 [C1] y luego [k1], otra vez [c1] y [c9]", figures)).toEqual(["c1", "k1"]);
  });
});

describe("groundInThread", () => {
  // c1 10,18 (2026T3), c2 9,87 (2026T2), k1 +0,31; c3 24,87 (2025); c4 2.481,3 miles of people (2026T3).
  const grounding = groundInThread(
    threadFigures([
      dictamen("a"),
      dictamen("b", {
        citations: [cite("c1", youth), cite("c2", unemployed), cite("c3", population)],
        computations: [],
      }),
    ]),
  );
  const reasons = (text: string) => grounding.problems(text).map((p) => `${p.reason}:${p.raw}`);

  it("accepts each figure with its own reference, rounded as shown", () => {
    expect(
      reasons(
        "La tasa de paro fue del 10,18 % en el tercer trimestre de 2026 [c1], frente al 9,87 % del trimestre anterior [c2]: 0,31 puntos más [k1].",
      ),
    ).toEqual([]);
    expect(
      reasons(
        "Un paro en torno al 10 % [c1]; 2.481,3 miles de personas [c4], es decir, 2.481.300 personas [c4].",
      ),
    ).toEqual([]);
    expect(reasons("Sin cifras, solo razonamiento: faltan los salarios reales y los precios.")).toEqual([]);
  });

  it("rejects a figure without a reference right after it (critic: «La inflación fue del 10 %»)", () => {
    expect(reasons("La inflación fue del 10 %.")).toEqual(["no_reference:10"]);
    expect(reasons("Los salarios reales cayeron un 24,9 %.")).toEqual(["no_reference:24,9"]);
    expect(reasons("La renta media es de 2.481 euros.")).toEqual(["no_reference:2.481"]);
    // The reference must come before any other figure and before the sentence ends.
    expect(reasons("La inflación fue del 10 %, y el paro del 10,18 % [c1].")).toEqual(["no_reference:10"]);
    expect(reasons("El paro fue del 10,18 %. Lo dice el INE [c1].")).toEqual(["no_reference:10,18"]);
  });

  it("rejects a figure that is not the value of the reference it carries", () => {
    expect(reasons("La tasa fue del 10,18 % [c2].")).toEqual(["wrong_reference:10,18"]);
    // A claim's threshold is not a verified figure: 25 next to the 24,87 % of c3 needs c3 itself.
    expect(reasons("Supera el 25 % [c1].")).toEqual(["wrong_reference:25"]);
  });

  it("rejects a figure written with a unit its reference does not have", () => {
    expect(reasons("La renta media es de 2.481 euros [c4].")).toEqual(["wrong_unit:2.481"]);
    expect(reasons("Hay 2.481,3 % de parados [c4].")).toEqual(["wrong_unit:2.481,3"]);
  });

  it("rejects quantities spelled in words", () => {
    expect(reasons("El paro juvenil ronda el veinticinco por ciento.")).toEqual([
      "spelled_quantity:por ciento",
    ]);
    expect(reasons("Casi uno de cada cuatro jóvenes está en paro.")).toContain("spelled_quantity:de cada");
    expect(reasons("Hay dos millones y medio de parados.")).toEqual(
      expect.arrayContaining(["spelled_quantity:y medio", "no_reference:dos millones"]),
    );
    expect(reasons("Es casi un tercio del total.")).toEqual(["spelled_quantity:un tercio"]);
    expect(reasons("El paro bajó un punto.")).toEqual(["spelled_quantity:un punto"]);
    // Counts of things are not quantities of the data.
    expect(reasons("Faltan dos indicadores, como hace diez años.")).toEqual([]);
  });

  it("names only years of verified periods, with or without year context", () => {
    expect(reasons("El paro es el más bajo desde 2008.")).toEqual(["unverified_year:2008"]);
    expect(reasons("En 2013 era peor.")).toEqual(["unverified_year:2013"]);
    expect(reasons("Desde 2025 y hasta 2026 la tasa cambió.")).toEqual([]);
    expect(reasons("Parados 2026.")).toEqual([]);
  });

  it("keeps the direction a rise or fall word gives a figure, and INE's scale", () => {
    expect(reasons("El paro subió 0,31 puntos [k1].")).toEqual([]);
    expect(reasons("El paro bajó 0,31 puntos [k1].")).toEqual(["wrong_reference:0,31"]);
    expect(reasons("Son 2,4813 millones de personas [c4].")).toEqual([]);
    expect(reasons("La población es de 49,4 millones de personas [c5].")).toEqual([]);
    expect(reasons("Son 2,4813 mil millones de personas [c4].")).toEqual(["wrong_reference:2,4813"]);
  });

  it("reads the unit of a computation from its inputs", () => {
    const cost = (value: number, period: string): Observation => ({
      seriesCode: "ETCL1",
      seriesName: "Coste laboral por trabajador.",
      period,
      date: `${period.slice(0, 4)}-04-01`,
      value,
      unit: "Euros",
      scale: "",
    });
    const g = groundInThread(
      threadFigures([
        dictamen("e", {
          citations: [cite("c1", cost(3256.6, "2025T2")), cite("c2", cost(3388.15, "2026T2"))],
          computations: [
            { ref: "k1", kind: "difference", inputs: ["c1", "c2"], result: 131.55, label: "Subida" },
            { ref: "k2", kind: "percent_change", inputs: ["c1", "c2"], result: 4.04, label: "Subida" },
          ],
        }),
      ]),
    );
    const reasons = (text: string) => g.problems(text).map((p) => `${p.reason}:${p.raw}`);
    expect(reasons("Subió 131,55 euros [k1], un 4,04 % [k2], hasta 3.388,15 euros [c2].")).toEqual([]);
    expect(reasons("Subió un 131,55 % [k1].")).toEqual(["wrong_unit:131,55"]);
    expect(reasons("Fueron 4,04 euros [k2].")).toEqual(["wrong_unit:4,04"]);
  });

  it("knows which figures of a message are verified", () => {
    const [verified] = extractNumbers("un 10,18 %");
    const [other] = extractNumbers("un 40 %");
    expect(grounding.isVerifiedFigure(verified as MentionedNumber)).toBe(true);
    expect(grounding.isVerifiedFigure(other as MentionedNumber)).toBe(false);
  });

  it("describes each problem for the repair prompt, naming the reference a listed figure lacks", () => {
    expect(
      grounding
        .problems("10 %. 10,18 [c2]. 2.481 euros [c4]. por ciento. 2008. 9,87 %. 5,5 %.")
        .map(describeProblem),
    ).toEqual([
      // "10" is the claim's threshold, only a rounding of 10,18: no reference is suggested for it.
      '"10" has no reference right after it; it is not a verified figure: remove it',
      '"10,18" is not the value of [c2]; it is the value of [c1]: write [c1] right after it, before any other number and in the same sentence',
      '"2.481" is written with a unit that [c4] does not have; write the unit that figure is listed with',
      '"9,87" has no reference right after it; it is the value of [c2]: write [c2] right after it, before any other number and in the same sentence',
      '"5,5" has no reference right after it; it is not a verified figure: remove it',
      '"por ciento" states a quantity in words; write a listed figure in digits with its reference, or say it without a quantity',
      "2008 is not the year of any verified figure; remove it",
    ]);
  });
});

describe("groundInThread: rates per thousand", () => {
  // The owner's dictamen: INE publishes both figures per thousand (IDB85490, IDB55340, 2025).
  const perThousand = (seriesCode: string, value: number, unit: string, seriesName: string): Observation => ({
    seriesCode,
    seriesName,
    period: "2025",
    date: "2025-01-01",
    value,
    unit,
    scale: "",
  });
  const births = perThousand(
    "IDB85490",
    725.96,
    "Nacidos por mil defunciones",
    "Total Nacional, Indicadores de crecimiento y estructura de la población, Nacidos por cada 1000 defunciones, Total",
  );
  const growth = perThousand(
    "IDB55340",
    -2.46,
    "Crecimiento por mil habitantes",
    "Indicadores de crecimiento y estructura de la población. Total Nacional.",
  );
  const grounding = groundInThread(
    threadFigures([dictamen("a", { citations: [cite("c1", births), cite("c2", growth)], computations: [] })]),
  );
  const reasons = (text: string) => grounding.problems(text).map((p) => `${p.reason}:${p.raw}`);

  it("reads the denominator of a verified unit as part of the unit, not as a figure", () => {
    // The first draft of the owner's thread, refused before for "mil" and "mil defunciones".
    expect(
      reasons(
        "En 2025 nacieron en España 725,96 niños por cada mil defunciones [c1] y el crecimiento vegetativo fue negativo, de -2,46 por mil habitantes [c2].",
      ),
    ).toEqual([]);
    expect(reasons("Fueron 725,96 nacidos por cada 1000 defunciones [c1].")).toEqual([]);
    expect(reasons("Fueron 725,96 nacidos por cada 1.000 defunciones [c1].")).toEqual([]);
  });

  it("still checks the figure, its reference and every other quantity around the unit", () => {
    expect(reasons("Hubo 725,96 nacimientos por cada mil defunciones.")).toEqual(["no_reference:725,96"]);
    expect(reasons("Hubo 725,96 nacimientos por cada mil defunciones [c2].")).toEqual([
      "wrong_reference:725,96",
    ]);
    expect(reasons("Hubo 700 nacimientos por cada mil defunciones [c1].")).toEqual(["wrong_reference:700"]);
    expect(reasons("Murieron mil personas por cada mil habitantes [c2].")).toContain(
      "spelled_quantity:mil personas              habitantes",
    );
    // A denominator no verified unit has is a figure like any other.
    expect(reasons("Hay 725,96 médicos por cada 100.000 habitantes [c1].")).toEqual([
      "no_reference:725,96",
      "wrong_reference:100.000",
    ]);
  });

  it("refuses the same denominator when no verified figure is published in it", () => {
    const rates = groundInThread(threadFigures([dictamen("a")]));
    expect(rates.problems("La tasa fue del 10,18 % [c1], unos 101 parados por cada mil habitantes.")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ raw: "mil", reason: "no_reference" }),
        expect.objectContaining({ raw: "mil habitantes", reason: "spelled_quantity" }),
      ]),
    );
  });
});

describe("groundInThread: a figure-free reply", () => {
  const grounding = groundInThread(threadFigures([dictamen("a")]));
  const reasons = (text: string) => grounding.figureFreeProblems(text).map((p) => `${p.reason}:${p.raw}`);

  it("accepts words over the references, and the year of a verified period", () => {
    expect(
      reasons(
        "En 2026 el paro sigue por encima de lo que decía la frase [c1] y bajó respecto al trimestre anterior [k1].\n\nHay dos indicadores que ayudarían: la EPA y el IPC.",
      ),
    ).toEqual([]);
  });

  it("refuses any number, even a verified one with its reference", () => {
    expect(reasons("La tasa fue del 10,18 % [c1].")).toEqual(["figure_in_figure_free:10,18"]);
    expect(reasons("Afecta a mil familias.")).toEqual(["no_reference:mil"]);
    expect(reasons("Es la mitad que antes.")).toEqual(["no_reference:mitad"]);
    expect(reasons("Miles de personas siguen en paro [c1].")).toEqual(["figure_in_figure_free:Miles"]);
    expect(reasons("El crecimiento fue cero y hay decenas de casos.")).toEqual([
      "figure_in_figure_free:cero",
      "figure_in_figure_free:decenas",
    ]);
    expect(reasons("Uno de cada diez [c1].")).toContain("spelled_quantity:de cada");
    expect(reasons("Como en 2019.")).toEqual(["unverified_year:2019"]);
  });
});
