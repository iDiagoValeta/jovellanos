import { describe, expect, it } from "vitest";
import { mcpObservations } from "../../test/support/ine-fixtures.js";
import type { Observation } from "./dictamen.js";
import { CaseFile, type DraftDictamen } from "./draft.js";
import { notarize, periodOrder, settleVerdict, shownDecimals } from "./notary.js";

const { t3, t2 } = mcpObservations();

const draft = (overrides: Partial<DraftDictamen> = {}): DraftDictamen => ({
  verdict: "justified",
  headline: "El paro supera el 10 %",
  reasoning: "La tasa de paro fue 10,18 en 2026T3 [c1] y 9,87 en 2026T2 [c2]: subió 0,31 puntos [k1].",
  citations: [
    { ref: "c1", seriesCode: t3.seriesCode, period: t3.period, value: t3.value, note: "" },
    { ref: "c2", seriesCode: t2.seriesCode, period: t2.period, value: t2.value, note: "" },
  ],
  computations: [{ ref: "k1", kind: "difference", inputs: ["c2", "c1"], result: 0.31, label: "Variación" }],
  caveats: [],
  ...overrides,
});

const seen = () => {
  const file = new CaseFile();
  file.add([t3, t2]);
  return file;
};
const truth = (): Map<string, Observation | null> =>
  new Map([
    ["c1", t3],
    ["c2", t2],
  ]);
const codes = (d: DraftDictamen, ledger = truth(), caseFile = seen()) =>
  notarize({ draft: d, caseFile, ledger }).objections.map((o) => `${o.code}${o.ref ? `:${o.ref}` : ""}`);

describe("notarize", () => {
  it("clears a faithful draft", () => expect(codes(draft())).toEqual([]));

  it("flags a series that never appeared in the case file", () => {
    const d = draft({
      citations: [{ ref: "c1", seriesCode: "EPA999999", period: "2026T3", value: 10.18, note: "" }],
      computations: [],
    });
    expect(codes(d, new Map([["c1", t3]]))).toContain("unseen_series:c1");
  });

  it("flags an observation the ledger does not have", () => {
    const ledger = truth();
    ledger.set("c2", null);
    expect(codes(draft(), ledger)).toContain("not_found:c2");
  });

  it("flags a value that differs from the ledger", () => {
    const d = draft();
    const first = d.citations[0];
    if (!first) throw new Error("fixture");
    const wrong = draft({ citations: [{ ...first, value: 10.2 }, ...d.citations.slice(1)] });
    expect(codes(wrong)).toContain("value_mismatch:c1");
  });

  it("tolerates float noise but not a real difference in the ledger comparison", () => {
    const ledger = truth();
    ledger.set("c1", { ...t3, value: t3.value * (1 + 1e-12) });
    expect(codes(draft(), ledger)).toEqual([]);
    ledger.set("c1", { ...t3, value: 10.19 });
    expect(codes(draft(), ledger)).toContain("value_mismatch:c1");
  });

  describe("arithmetic", () => {
    const withResult = (result: number, kind: "difference" | "percent_change" = "difference") =>
      draft({ computations: [{ ref: "k1", kind, inputs: ["c2", "c1"], result, label: "" }] });

    it("accepts the model's value rounded to its own decimals and publishes the exact one", () => {
      const report = notarize({ draft: withResult(0.3), caseFile: seen(), ledger: truth() });
      expect(report.objections).toEqual([]); // the text says 0,31: grounded by the exact result
      expect(report.computations[0]?.result).toBe(0.31);
      expect(codes(withResult(0.31))).toEqual([]);
    });

    it("flags a result off by more than its rounding", () => {
      expect(codes(withResult(0.41))).toContain("bad_arithmetic:k1");
      expect(codes(withResult(0.35))).toContain("bad_arithmetic:k1");
    });

    it("flags percent_change recomputed wrongly", () => {
      const d = withResult(4, "percent_change");
      expect(codes(d)).toContain("bad_arithmetic:k1");
    });

    it("flags an unknown input and an undefined operation", () => {
      const unknown = draft({
        computations: [{ ref: "k1", kind: "difference", inputs: ["c1", "c9"], result: 0.31, label: "" }],
      });
      expect(codes(unknown)).toContain("bad_arithmetic:k1");
      const zero = draft({
        computations: [{ ref: "k1", kind: "difference", inputs: ["c1"], result: 0, label: "" }],
      });
      expect(codes(zero)).toContain("bad_arithmetic:k1");
    });
  });

  describe("numeric grounding", () => {
    const text = (reasoning: string, headline = "El paro es alto") =>
      draft({ headline, reasoning, computations: [] });

    it("accepts Spanish formats of cited values", () => {
      expect(codes(text("Fue 10,18 [c1] y 10.18 y 9,87."))).toEqual([]);
    });

    it("accepts a rounded mention", () => expect(codes(text("Roza el 10,2 %."))).toEqual([]));

    it("flags a number backed by nothing", () => {
      expect(codes(text("El paro llegó al 12,5 %."))).toEqual(["ungrounded_number"]);
      expect(codes(text("ok", "Un 14 % de paro"))).toEqual(["ungrounded_number"]);
    });

    it("grounds computation results, exact or as the model wrote them", () => {
      expect(codes(draft({ reasoning: "Subió 0,31 puntos [k1]." }))).toEqual([]);
    });

    it("ignores years, period labels, ordinals and refs", () => {
      expect(codes(text("En 2026 y en 2026T3, el 3.º trimestre [c1] y [k1]; datos desde 2019."))).toEqual([]);
    });

    it("is scale-aware for millones and miles", () => {
      const personas: Observation = {
        ...t3,
        seriesCode: "EPA1",
        value: 3500,
        unit: "Personas",
        scale: "Miles",
      };
      const d: DraftDictamen = {
        verdict: "justified",
        headline: "Hay 3,5 millones de parados",
        reasoning: "Son 3.500 miles de personas [c1], unos 3500000 en total.",
        citations: [{ ref: "c1", seriesCode: "EPA1", period: t3.period, value: 3500, note: "" }],
        computations: [],
        caveats: [],
      };
      const file = new CaseFile();
      file.add([personas]);
      expect(notarize({ draft: d, caseFile: file, ledger: new Map([["c1", personas]]) }).objections).toEqual(
        [],
      );
      const wrong = { ...d, headline: "Hay 4,5 millones de parados" };
      expect(
        notarize({ draft: wrong, caseFile: file, ledger: new Map([["c1", personas]]) }).objections.map(
          (o) => o.code,
        ),
      ).toEqual(["ungrounded_number"]);
    });
  });

  describe("missing citations", () => {
    for (const verdict of ["justified", "unjustified", "misleading"] as const) {
      it(`flags ${verdict} without citations`, () => {
        const d = draft({
          verdict,
          citations: [],
          computations: [],
          reasoning: "Sin cifras.",
          headline: "Sin cifras",
        });
        expect(codes(d, new Map())).toEqual(["missing_citation"]);
      });
    }
    it("lets unverifiable stand without citations", () => {
      const d = draft({
        verdict: "unverifiable",
        citations: [],
        computations: [],
        reasoning: "El INE no publica eso.",
        headline: "Sin datos",
      });
      expect(codes(d, new Map())).toEqual([]);
    });
  });
});

describe("every reader-facing string is grounded", () => {
  it("flags ungrounded figures in caveats, citation notes and computation labels", () => {
    const base = draft();
    const [c1, c2] = base.citations;
    const [k1] = base.computations;
    if (!c1 || !c2 || !k1) throw new Error("fixture");
    expect(codes(draft({ caveats: ["El paro real ronda el 17 %."] }))).toEqual(["ungrounded_number"]);
    expect(codes(draft({ citations: [{ ...c1, note: "Un 14 % de paro" }, c2] }))).toEqual([
      "ungrounded_number",
    ]);
    expect(codes(draft({ computations: [{ ...k1, label: "Subida de 7 puntos" }] }))).toEqual([
      "ungrounded_number",
    ]);
    expect(codes(draft({ caveats: ["Dato del 10,18 %, definitivo."] }))).toEqual([]);
  });

  it("exposes isGrounded for the application", () => {
    const report = notarize({ draft: draft(), caseFile: seen(), ledger: truth() });
    expect(report.isGrounded("Fue 10,18")).toBe(true);
    expect(report.isGrounded("Fue 17")).toBe(false);
  });

  it("counts figures quoted from the claim as grounded", () => {
    const d = draft({ reasoning: "Estamos lejos del 5 % de la afirmación [c1]." });
    expect(notarize({ draft: d, caseFile: seen(), ledger: truth() }).objections.map((o) => o.code)).toEqual([
      "ungrounded_number",
    ]);
    const withClaim = notarize({
      claim: "El paro es inferior al 5 %",
      draft: d,
      caseFile: seen(),
      ledger: truth(),
    });
    expect(withClaim.objections).toEqual([]);
  });

  it("applies scale rules to claim figures too", () => {
    const d = draft({ reasoning: "Lejos de los 3,5 millones que dices [c1]." });
    const withClaim = (claim: string) =>
      notarize({ claim, draft: d, caseFile: seen(), ledger: truth() }).objections;
    expect(withClaim("Hay 3.500.000 parados")).toEqual([]);
    expect(withClaim("Hay 3.500 parados")).toHaveLength(1);
  });
});

describe("ledger entry identity", () => {
  it("rejects an entry for another period even with the same value", () => {
    const ledger = truth();
    ledger.set("c1", { ...t2, value: t3.value });
    expect(codes(draft(), ledger)).toContain("not_found:c1");
  });

  it("rejects an entry for another series", () => {
    const ledger = truth();
    ledger.set("c1", { ...t3, seriesCode: "EPA000000" });
    expect(codes(draft(), ledger)).toContain("not_found:c1");
  });

  it("normalises the period label", () => {
    const ledger = truth();
    ledger.set("c1", { ...t3, period: "2026 t3" });
    expect(codes(draft(), ledger)).toEqual([]);
  });
});

describe("numeric grounding rules", () => {
  const mk = (value: number, scale = "", unit = "Tasas"): Observation => ({ ...t3, value, scale, unit });
  const ungrounded = (text: string, obs: Observation = t3) => {
    const file = new CaseFile();
    file.add([obs]);
    const d = draft({
      headline: "Titular",
      reasoning: text,
      computations: [],
      citations: [{ ref: "c1", seriesCode: obs.seriesCode, period: obs.period, value: obs.value, note: "" }],
    });
    return notarize({ draft: d, caseFile: file, ledger: new Map([["c1", obs]]) }).objections.map(
      (o) => o.code,
    );
  };

  it("fails closed on unreadable numerals", () => {
    expect(ungrounded("Eran 1,234,567 [c1]", mk(1234567))).toEqual(["ungrounded_number"]);
    expect(ungrounded("Eran 1.2.3 [c1]")).toEqual(["ungrounded_number"]);
  });

  it("reads glued suffixes", () => {
    const people = mk(3500000, "", "Personas");
    expect(ungrounded("Son 3,5M [c1]", people)).toEqual([]);
    expect(ungrounded("Son 3,5millones [c1]", people)).toEqual([]);
    expect(ungrounded("Son 4,5M [c1]", people)).toEqual(["ungrounded_number"]);
    expect(ungrounded("Son 20km [c1]")).toEqual(["ungrounded_number"]);
  });

  it("grounds a bare year that is the year of a cited period", () => {
    const births: Observation = {
      ...t3,
      seriesCode: "MNP1",
      period: "2025",
      value: 321684,
      unit: "Nacimientos",
    };
    expect(ungrounded("Nacimientos 2025 [c1]", births)).toEqual([]);
    expect(ungrounded("Cifra del periodo 2026 [c1]")).toEqual([]); // 2026T3
    expect(ungrounded("Cifra del periodo 2026 [c1]", { ...t3, period: "2026M10" })).toEqual([]);
    expect(ungrounded("Población de 2026, nada más", { ...t3, period: "1 de octubre de 2026" })).toEqual([]);
  });

  it("still objects to a bare year no cited period vouches for", () => {
    expect(ungrounded("Cifra del periodo 2019 [c1]")).toEqual(["ungrounded_number"]);
    expect(ungrounded("Nacimientos 2025 [c1]", { ...t3, period: "2024", value: 1 })).toEqual([
      "ungrounded_number",
    ]);
  });

  it("does not let a cited year ground a quantity with a unit or scale", () => {
    expect(ungrounded("Cobran 2025 euros [c1]", { ...t3, period: "2025" })).toEqual(["ungrounded_number"]);
    expect(ungrounded("Son 2025 millones [c1]", { ...t3, period: "2025" })).toEqual(["ungrounded_number"]);
  });

  it("checks a quantity that looks like a year", () => {
    expect(ungrounded("Cobran 2000 euros [c1]")).toEqual(["ungrounded_number"]);
    expect(ungrounded("Cobran 2000 euros [c1]", mk(2000, "", "Euros"))).toEqual([]);
    expect(ungrounded("En 2026 [c1] subió a 10,18")).toEqual([]);
  });

  it("reads 3.500 as 3500 only, never as 3.5", () => {
    expect(ungrounded("Hay 3.500 [c1]", mk(3.5))).toEqual(["ungrounded_number"]);
    expect(ungrounded("Hay 3.500 [c1]", mk(3500))).toEqual([]);
  });

  it("compares a scaled mention only scaled", () => {
    expect(ungrounded("Hay 3,5 millones [c1]", mk(3.5))).toEqual(["ungrounded_number"]);
    expect(ungrounded("Hay 3,5 millones [c1]", mk(3.5, "Millones", "Personas"))).toEqual([]);
    expect(ungrounded("Hay 3,5 millones [c1]", mk(3500, "Miles", "Personas"))).toEqual([]);
  });

  it("requires a negative target for an explicit minus", () => {
    expect(ungrounded("Cayó -3,2 puntos [c1]", mk(3.2))).toEqual(["ungrounded_number"]);
    expect(ungrounded("Cayó -3,2 puntos [c1]", mk(-3.2))).toEqual([]);
    expect(ungrounded("Bajó un 3,2 % [c1]", mk(-3.2))).toEqual([]);
  });

  it("does not let a change contradict the direction the text gives it", () => {
    const k1 = (inputs: string[], result: number, kind: "difference" | "percent_change" = "difference") => ({
      ref: "k1",
      kind,
      inputs,
      result,
      label: "Variación",
    });
    const say = (reasoning: string, computation: ReturnType<typeof k1>) =>
      codes(draft({ headline: "Titular", reasoning, computations: [computation] }));
    // c1 is 2026T3 and c2 2026T2: inputs (c1, c2) run back in time, which is an objection of its own
    // (see "a change over time"); these cases check the wording on top of it.
    // The live case: inputs (10,18 -> 9,87) give -0,31 while the text says the rate rose.
    expect(say("Fue 10,18 [c1] y 9,87 [c2]: subió 0,31 puntos [k1].", k1(["c1", "c2"], -0.31))).toEqual([
      "bad_arithmetic:k1",
      "ungrounded_number",
    ]);
    expect(say("Fue 10,18 [c1] y 9,87 [c2]: una caída de 0,31 puntos [k1].", k1(["c2", "c1"], 0.31))).toEqual(
      ["ungrounded_number"],
    );
    expect(
      say("Fue 10,18 [c1] y 9,87 [c2]: ha aumentado en 0,31 puntos [k1].", k1(["c2", "c1"], 0.31)),
    ).toEqual([]);
    // The rate rose from 9,87 (T2) to 10,18 (T3): reversed inputs no longer let "bajó" through.
    expect(say("Fue 10,18 [c1] y 9,87 [c2]: bajó 0,31 puntos [k1].", k1(["c1", "c2"], -0.31))).toEqual([
      "bad_arithmetic:k1",
    ]);
    expect(
      say("Fue 10,18 [c1] y 9,87 [c2]: cayó un 3 % [k1].", k1(["c1", "c2"], -3.04519, "percent_change")),
    ).toEqual(["bad_arithmetic:k1"]);
    // Levels after a direction word, and an unrelated word in between, are not changes.
    expect(say("Bajó del 10,18 % [c1] al 9,87 % [c2], 0,31 menos [k1].", k1(["c1", "c2"], -0.31))).toEqual([
      "bad_arithmetic:k1",
    ]);
    expect(
      say("Fue 10,18 [c1] y 9,87 [c2]: un crecimiento negativo de 0,31 [k1].", k1(["c1", "c2"], -0.31)),
    ).toEqual(["bad_arithmetic:k1"]);
  });

  it("orders standard period labels in time, and only those", () => {
    expect(periodOrder("2026T3")).toEqual({ frequency: "T", index: 2026 * 12 + 3 });
    expect(periodOrder("2025 m10")).toEqual({ frequency: "M", index: 2025 * 12 + 10 });
    expect(periodOrder("2011")).toEqual({ frequency: "A", index: 2011 });
    for (const label of ["2026T5", "2025M13", "2025S3", "1 de octubre de 2026", "2026W05"])
      expect(periodOrder(label)).toBeUndefined();
  });

  it("does not judge the order of a change the ledger did not vouch for", () => {
    const ledger = truth();
    ledger.set("c2", null);
    const d = draft({
      headline: "Titular",
      reasoning: "Fue 10,18 [c1] y 9,87 [c2] [k1].",
      computations: [
        { ref: "k1", kind: "difference", inputs: ["c1", "c2"], result: -0.31, label: "Variación" },
      ],
    });
    // not_found for c2; no order objection on top of it.
    expect(codes(d, ledger)).toEqual(["not_found:c2"]);
    const weekly = new Map<string, Observation | null>([
      ["c1", { ...t3, period: "2026W05" }],
      ["c2", { ...t2, period: "2026W04" }],
    ]);
    const w = draft({
      headline: "Titular",
      reasoning: "Fue 10,18 [c1] y 9,87 [c2] [k1].",
      citations: [
        { ref: "c1", seriesCode: t3.seriesCode, period: "2026W05", value: t3.value, note: "" },
        { ref: "c2", seriesCode: t2.seriesCode, period: "2026W04", value: t2.value, note: "" },
      ],
      computations: [
        { ref: "k1", kind: "difference", inputs: ["c1", "c2"], result: -0.31, label: "Variación" },
      ],
    });
    expect(codes(w, weekly)).toEqual([]);
  });

  it("rejects a change over time of one series computed from the later period back", () => {
    const k = (inputs: string[], result: number, kind: "difference" | "percent_change" = "difference") =>
      draft({
        headline: "Titular",
        reasoning: "Fue 10,18 [c1] y 9,87 [c2] [k1].",
        computations: [{ ref: "k1", kind, inputs, result, label: "Variación" }],
      });
    expect(codes(k(["c2", "c1"], 0.31))).toEqual([]);
    expect(codes(k(["c1", "c2"], -0.31))).toEqual(["bad_arithmetic:k1"]);
    expect(codes(k(["c1", "c2"], -3.04519, "percent_change"))).toEqual(["bad_arithmetic:k1"]);
    const [objection] = notarize({
      draft: k(["c1", "c2"], -0.31),
      caseFile: seen(),
      ledger: truth(),
    }).objections;
    expect(objection?.detail).toMatch(/earlier period first/);
    // Not a change over time: two series (two regions), a ratio, or periods of different frequency.
    const other: Observation = { ...t2, seriesCode: "EPA452435" };
    const file = new CaseFile();
    file.add([t3, other]);
    const twoSeries = draft({
      headline: "Titular",
      reasoning: "Fue 10,18 [c1] y 9,87 [c2] [k1].",
      citations: [
        { ref: "c1", seriesCode: t3.seriesCode, period: t3.period, value: t3.value, note: "" },
        { ref: "c2", seriesCode: other.seriesCode, period: other.period, value: other.value, note: "" },
      ],
      computations: [{ ref: "k1", kind: "difference", inputs: ["c1", "c2"], result: -0.31, label: "Brecha" }],
    });
    const ledger = new Map<string, Observation | null>([
      ["c1", t3],
      ["c2", other],
    ]);
    expect(codes(twoSeries, ledger, file)).toEqual([]);
    const annual: Observation = { ...t2, period: "2025" };
    const mixed = new Map<string, Observation | null>([
      ["c1", t3],
      ["c2", annual],
    ]);
    const d = draft({
      headline: "Titular",
      reasoning: "Fue 10,18 [c1] y 9,87 [c2] [k1].",
      citations: [
        { ref: "c1", seriesCode: t3.seriesCode, period: t3.period, value: t3.value, note: "" },
        { ref: "c2", seriesCode: t2.seriesCode, period: "2025", value: t2.value, note: "" },
      ],
      computations: [
        { ref: "k1", kind: "difference", inputs: ["c1", "c2"], result: -0.31, label: "Variación" },
      ],
    });
    expect(codes(d, mixed)).toEqual([]);
  });

  it("explains a sign contradiction so the repair round can fix the inputs", () => {
    const d = draft({
      headline: "Titular",
      reasoning: "Fue 10,18 [c1] y 9,87 [c2]: subió 0,31 puntos [k1].",
      computations: [
        { ref: "k1", kind: "difference", inputs: ["c1", "c2"], result: -0.31, label: "Variación" },
      ],
    });
    const objection = notarize({ draft: d, caseFile: seen(), ledger: truth() }).objections.find(
      (o) => o.code === "ungrounded_number",
    );
    expect(objection?.detail).toMatch(/rise.*opposite sign/);
  });

  it("covers number words", () => {
    expect(ungrounded("Son un millón [c1]", mk(1, "Millones", "Personas"))).toEqual([]);
    expect(ungrounded("Son medio millón [c1]", mk(500, "Miles", "Personas"))).toEqual([]);
    expect(ungrounded("Son dos millones [c1]", mk(500, "Miles", "Personas"))).toEqual(["ungrounded_number"]);
    expect(ungrounded("Es el doble [c1]", mk(2, "", "Ratio"))).toEqual([]);
    expect(ungrounded("Es la mitad [c1]", mk(7))).toEqual(["ungrounded_number"]);
  });

  it("does not erase real figures next to units", () => {
    expect(ungrounded("Son 1500 m2 [c1]")).toEqual(["ungrounded_number"]);
    expect(ungrounded("Hacen 25 °C [c1]")).toEqual(["ungrounded_number"]);
  });

  it("exempts age bands, durations, dates and base 100", () => {
    for (const text of [
      "Entre 16 a 64 años [c1].",
      "De los de 25 años [c1].",
      "En 12 meses y 3 trimestres [c1].",
      "El 15 de octubre [c1] y el 15/10/2026.",
      "Índice base 100 [c1].",
      "Entre 2019 y 2026 [c1].",
    ]) {
      expect(ungrounded(text)).toEqual([]);
    }
  });
});

describe("computation inputs", () => {
  it("rejects mixed units or scales", () => {
    const people: Observation = { ...t2, unit: "Personas", scale: "Miles" };
    const ledger = new Map<string, Observation | null>([
      ["c1", t3],
      ["c2", people],
    ]);
    const file = new CaseFile();
    file.add([t3, people]);
    const d = draft({
      citations: [
        { ref: "c1", seriesCode: t3.seriesCode, period: t3.period, value: t3.value, note: "" },
        { ref: "c2", seriesCode: people.seriesCode, period: people.period, value: people.value, note: "" },
      ],
    });
    const objections = notarize({ draft: d, caseFile: file, ledger }).objections;
    expect(objections.map((o) => `${o.code}:${o.ref}`)).toContain("bad_arithmetic:k1");
    expect(objections.find((o) => o.code === "bad_arithmetic")?.detail).toContain("unit or scale");
  });
});

describe("settleVerdict", () => {
  it("keeps the verdict when nothing is left", () =>
    expect(settleVerdict("justified", [])).toBe("justified"));
  it("downgrades to unverifiable when objections remain", () => {
    expect(settleVerdict("justified", [{ code: "not_found", detail: "x" }])).toBe("unverifiable");
  });
});

describe("shownDecimals", () => {
  it("counts the decimals a number shows", () => {
    expect([shownDecimals(10), shownDecimals(4.5), shownDecimals(0.31), shownDecimals(1e-7)]).toEqual([
      0, 1, 2, 7,
    ]);
  });
});

// Added after test/mutation/run.ts showed these checks could be switched off without a test failing.
describe("notary survivors of the mutation run", () => {
  const withCitedValue = (ref: string, value: number): DraftDictamen => {
    const d = draft();
    return { ...d, citations: d.citations.map((c) => (c.ref === ref ? { ...c, value } : c)) };
  };
  const objectionCodes = (d: DraftDictamen, ledger = truth(), caseFile = seen()) =>
    codes(d, ledger, caseFile);

  it("never feeds the arithmetic with a ledger answer about another period", () => {
    const ledger = truth();
    ledger.set("c1", t2); // 2026T3 cited, 2026T2 answered: its 9,87 must not become the operand of k1
    expect(objectionCodes(draft(), ledger)).toEqual(["not_found:c1"]);
  });

  it("computes over the ledger's value, not the value the model cited", () => {
    const d = withCitedValue("c1", 10.2); // the model misquotes 10,18; k1 = 10,18 - 9,87 is right
    const report = notarize({ draft: d, caseFile: seen(), ledger: truth() });
    expect(report.objections.map((o) => `${o.code}:${o.ref ?? ""}`)).toEqual(["value_mismatch:c1"]);
    expect(report.computations[0]?.result).toBe(0.31);
  });

  it("rejects a computation result that is not a finite number", () => {
    for (const result of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const d = draft({
        computations: [{ ref: "k1", kind: "difference", inputs: ["c2", "c1"], result, label: "" }],
      });
      expect(objectionCodes(d)).toContain("bad_arithmetic:k1");
    }
  });

  it("does not let the model's own period label vouch for a bare year", () => {
    const d = draft({
      headline: "Titular",
      reasoning: "Cifra del periodo 2019 [c1].",
      computations: [],
      citations: [{ ref: "c1", seriesCode: "EPA999999", period: "2019T1", value: 1, note: "" }],
    });
    // Neither the ledger nor the case file has that observation: only the model claims 2019.
    expect(objectionCodes(d, new Map([["c1", null]]))).toContain("ungrounded_number");
  });
});
