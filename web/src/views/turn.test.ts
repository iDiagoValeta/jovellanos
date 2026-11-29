import { describe, expect, it } from "vitest";
import { turnStatus } from "./turn";

const at = "2026-11-28T10:00:00Z";

describe("the status line of a follow-up", () => {
  it("says what kind of answer is being prepared, in plain words", () => {
    expect(turnStatus({ type: "started", id: "t", threadId: "d", question: "¿?", at })).toBe(
      "Leo tu mensaje…",
    );
    expect(turnStatus({ type: "classified", id: "t", intent: "discuss", at })).toBe(
      "Razono con las cifras ya comprobadas en esta conversación…",
    );
    expect(turnStatus({ type: "classified", id: "t", intent: "verify", claim: "El paro baja", at })).toBe(
      "Lo compruebo como una afirmación nueva: «El paro baja»",
    );
    expect(turnStatus({ type: "checking", id: "t", ok: false, summary: "x", at })).toMatch(/la corrijo/);
    expect(turnStatus({ type: "error", id: "t", message: "x", at })).toBeNull();
  });
});
