import { describe, expect, it } from "vitest";
import { statusFor } from "./live";

const note = (summary: string) =>
  ({ type: "trail", id: "d", step: { at: "2026-11-28T10:00:00Z", kind: "note", summary } }) as const;

describe("the live status line", () => {
  it("after the notary, a note leaves the run preparing the dictamen, not deciding a next step", () => {
    const placed = statusFor(note("Añado al mapa las cifras citadas que faltaban"), true);
    expect(placed.done?.text).toBe("Añado al mapa las cifras citadas que faltaban");
    expect(placed.pending).toBe("Preparo el dictamen…");
  });

  it("before the notary, a note still means the agent goes on", () => {
    expect(statusFor(note("Algo más"), false).pending).toBe("Decido el siguiente paso…");
  });
});
