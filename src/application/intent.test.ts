import { describe, expect, it } from "vitest";
import type { MentionedNumber } from "../domain/spanish-numbers.js";
import {
  type Classification,
  claimFrom,
  decideIntent,
  isConditional,
  isJudgement,
  parseClassification,
  positive,
  unverifiedStatistics,
} from "./intent.js";

describe("parseClassification", () => {
  it("accepts the three intents with the exact schema", () => {
    expect(parseClassification('{"intent":"discuss","claim":"","multiple":false}')).toEqual({
      ok: true,
      value: { intent: "discuss" },
    });
    expect(parseClassification('{"intent":"out_of_scope","claim":"El paro baja","multiple":false}')).toEqual({
      ok: true,
      value: { intent: "out_of_scope" },
    });
    expect(
      parseClassification(
        '```json\n{"intent":"verify","claim":"  El paro en Andalucía baja  ","multiple":true}\n```',
      ),
    ).toEqual({ ok: true, value: { intent: "verify", claim: "El paro en Andalucía baja", multiple: true } });
    // A discuss may carry the fact it states, for a heuristic that turns it into a verify.
    expect(
      parseClassification('{"intent":"discuss","claim":"El paro juvenil es del 40 %","multiple":true}'),
    ).toEqual({
      ok: true,
      value: { intent: "discuss", claim: "El paro juvenil es del 40 %", multiple: true },
    });
  });

  it("rejects anything outside the schema, with a reason for the retry", () => {
    const error = (text: string) => {
      const parsed = parseClassification(text);
      return parsed.ok ? "ok" : parsed.error;
    };
    expect(error("no json")).toBe("not valid JSON");
    expect(error("[1]")).toBe("the answer must be a JSON object");
    expect(error('{"intent":"chat","claim":"","multiple":false}')).toMatch(/"intent" must be one of/);
    expect(error('{"intent":"discuss","multiple":false}')).toBe('"claim" must be a string');
    expect(error('{"intent":"discuss","claim":""}')).toBe('"multiple" must be true or false');
    expect(error('{"intent":"discuss","claim":"","multiple":false,"why":"x"}')).toBe("unknown keys: why");
    expect(error('{"intent":"verify","claim":"no","multiple":false}')).toMatch(/between 5 and 300/);
  });
});

/** As the thread grounding answers it: only 10,18 is verified in these tests. */
const verified = (m: MentionedNumber) => m.raw === "10,18";
const model = (intent: Classification["intent"], claim?: string, multiple?: boolean): Classification => ({
  intent,
  ...(claim ? { claim } : {}),
  ...(multiple ? { multiple } : {}),
});

describe("decideIntent: the critic's misroutes", () => {
  it("«¿Es cierto que se vive peor?» is a value judgement: discussed, never verified", () => {
    const message = "¿Es cierto que se vive peor?";
    expect(decideIntent(message, model("verify", "Se vive peor"), verified)).toEqual({ intent: "discuss" });
    expect(decideIntent(message, undefined, verified)).toEqual({ intent: "discuss" });
  });

  it("«¿No es verdad que el paro juvenil es del 40 %…» verifies the positive claim, not the negation", () => {
    const message = "¿No es verdad que el paro juvenil es del 40 %, y eso es terrible?";
    expect(
      decideIntent(message, model("verify", "No es verdad que el paro juvenil es del 40 %", true), verified),
    ).toEqual({
      intent: "verify",
      claim: "El paro juvenil es del 40 %",
      multiple: true,
    });
    // Without the model, the reader's own words, made positive and without the judgement.
    expect(decideIntent(message, undefined, verified)).toEqual({
      intent: "verify",
      claim: "El paro juvenil es del 40 %",
    });
  });

  it("«¿Es verdad que eso es preocupante?» is a judgement: discussed", () => {
    expect(
      decideIntent("¿Es verdad que eso es preocupante?", model("verify", "Eso es preocupante"), verified),
    ).toEqual({
      intent: "discuss",
    });
  });

  it("«Si el paro bajara al 9 %…» is a hypothesis: discussed, even with a figure", () => {
    expect(
      decideIntent(
        "Si el paro bajara al 9 %, ¿sería mejor?",
        model("verify", "El paro bajaría al 9 %"),
        verified,
      ),
    ).toEqual({ intent: "discuss" });
    expect(decideIntent("¿Y si el paro bajara al 9 %?", undefined, verified)).toEqual({ intent: "discuss" });
  });
});

describe("decideIntent: the rest", () => {
  it("verifies a statistic the thread has not verified, with the model's claim", () => {
    expect(
      decideIntent(
        "Pero los precios han subido un 20 %",
        model("discuss", "Los precios han subido un 20 %"),
        verified,
      ),
    ).toEqual({ intent: "verify", claim: "Los precios han subido un 20 %" });
  });

  it("keeps a discuss whose figures are verified or are not statistics", () => {
    expect(decideIntent("¿Un 10,18 % es mucho?", model("discuss"), verified)).toEqual({ intent: "discuss" });
    expect(decideIntent("¿Eso es mucho para 2 personas?", model("discuss"), verified)).toEqual({
      intent: "discuss",
    });
  });

  it("follows the model otherwise, with verify claims made positive", () => {
    expect(
      decideIntent("¿Y en Andalucía?", model("verify", "El paro en Andalucía ha bajado"), verified),
    ).toEqual({
      intent: "verify",
      claim: "El paro en Andalucía ha bajado",
    });
    expect(decideIntent("Dame una receta para 4 personas", model("out_of_scope"), verified)).toEqual({
      intent: "out_of_scope",
    });
    // Out of scope stays out of scope even with a statistic.
    expect(decideIntent("Una receta con un 20 % de grasa", model("out_of_scope"), verified)).toEqual({
      intent: "out_of_scope",
    });
    expect(decideIntent("¿Por qué pasa?", model("discuss", undefined, true), verified)).toEqual({
      intent: "discuss",
      multiple: true,
    });
    expect(decideIntent("¿Y hace diez años?", model("verify"), verified)).toEqual({
      intent: "verify",
      claim: "Y hace diez años",
    });
  });

  it("discusses what nothing decides when the model gave no answer", () => {
    expect(decideIntent("¿Por qué pasa esto?", undefined, verified)).toEqual({ intent: "discuss" });
  });
});

describe("text helpers", () => {
  it("tells hypotheses and value judgements apart from facts", () => {
    expect(isConditional("Si el paro bajara al 9 %, ¿sería mejor?")).toBe(true);
    expect(isConditional("Suponiendo que el IPC baje, ¿qué pasa?")).toBe(true);
    expect(isConditional("Sí, ¿y en Andalucía?")).toBe(false);
    expect(isJudgement("¿Se vive mejor o peor?")).toBe(true);
    expect(isJudgement("¿Debería el Gobierno hacer algo?")).toBe(true);
    expect(isJudgement("¿El paro es mayor en Andalucía?")).toBe(false);
  });

  it("finds statistics of the message the thread has not verified", () => {
    expect(
      unverifiedStatistics("el paro es del 40 % y el 10,18 % de antes", verified).map((m) => m.raw),
    ).toEqual(["40"]);
    expect(unverifiedStatistics("para 2 personas en 2015", verified)).toEqual([]);
    expect(
      unverifiedStatistics("hay 3 millones de parados y cuesta 900 euros", verified).map((m) => m.raw),
    ).toEqual(["3", "900"]);
  });

  it("makes negated claims positive and the reader's words a claim", () => {
    expect(positive("No es verdad que el paro sube")).toBe("El paro sube");
    expect(positive("el paro sube")).toBe("El paro sube");
    expect(claimFrom("¿el paro en Andalucía es mayor?")).toBe("El paro en Andalucía es mayor");
    expect(claimFrom("verifica si los salarios suben")).toBe("Los salarios suben");
    expect(claimFrom("¿Es verdad que hay más ocupados que nunca?")).toBe("Hay más ocupados que nunca");
    expect(claimFrom("a".repeat(400))).toHaveLength(300);
  });
});
