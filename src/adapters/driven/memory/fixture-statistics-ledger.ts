import type { LedgerEntry, LedgerQuery, StatisticsLedger } from "../../../application/ports/index.js";
import type { SeriesPoint } from "../../../domain/dictamen.js";

/** Serves fixed ledger entries keyed by series code + period and records the queries. */
export class FixtureStatisticsLedger implements StatisticsLedger {
  readonly queries: LedgerQuery[] = [];
  private readonly entries = new Map<string, LedgerEntry>();

  /** Series returned by `history`, keyed by series code. */
  private readonly histories = new Map<string, readonly SeriesPoint[]>();
  historyFails = false;

  constructor(
    entries: readonly LedgerEntry[],
    histories: Readonly<Record<string, readonly SeriesPoint[]>> = {},
  ) {
    for (const [code, points] of Object.entries(histories)) this.histories.set(code, points);
    for (const e of entries) this.entries.set(`${e.observation.seriesCode}|${e.observation.period}`, e);
  }

  async lookup(query: LedgerQuery): Promise<LedgerEntry | null> {
    this.queries.push(query);
    return this.entries.get(`${query.seriesCode}|${query.period}`) ?? null;
  }

  async history(seriesCode: string, n: number): Promise<readonly SeriesPoint[]> {
    if (this.historyFails) throw new Error("history unavailable");
    return (this.histories.get(seriesCode) ?? []).slice(-n);
  }
}
