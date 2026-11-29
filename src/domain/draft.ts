import type { Computation, Observation, Verdict } from "./dictamen.js";

/** A citation as the model wrote it: untrusted until the notary compares it with the ledger. */
export interface DraftCitation {
  readonly ref: string;
  readonly seriesCode: string;
  readonly period: string;
  /** ISO date of the observation, when the model knows it. */
  readonly date?: string;
  readonly value: number;
  readonly note: string;
}

/** The model's proposed dictamen before notarisation. */
export interface DraftDictamen {
  readonly verdict: Verdict;
  readonly headline: string;
  readonly reasoning: string;
  readonly citations: readonly DraftCitation[];
  readonly computations: readonly Computation[];
  readonly caveats: readonly string[];
}

/** Observations seen during the investigation, one per series + period. */
export class CaseFile {
  private readonly byKey = new Map<string, Observation>();

  add(observations: readonly Observation[]): void {
    for (const o of observations) {
      const key = `${o.seriesCode}|${o.period}`;
      if (!this.byKey.has(key)) this.byKey.set(key, o);
    }
  }

  hasSeries(seriesCode: string): boolean {
    for (const o of this.byKey.values()) if (o.seriesCode === seriesCode) return true;
    return false;
  }

  find(seriesCode: string, period: string): Observation | undefined {
    return this.byKey.get(`${seriesCode}|${period}`);
  }

  /** Observations with exactly this value (a calculation input may match several). */
  withValue(value: number): Observation[] {
    return [...this.byKey.values()].filter((o) => o.value === value);
  }

  get size(): number {
    return this.byKey.size;
  }
}
