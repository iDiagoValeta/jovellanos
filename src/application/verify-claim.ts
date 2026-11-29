/**
 * The use case: investigate a claim with the reasoning model and the INE tools, draft a dictamen,
 * have the notary verify every figure against the raw INE API, repair once, downgrade if needed.
 */

import type {
  Citation,
  Dictamen,
  NotaryObjection,
  Observation,
  SeriesPoint,
  TraceNode,
  TrailStep,
} from "../domain/dictamen.js";
import { CaseFile, type DraftDictamen } from "../domain/draft.js";
import { describeObservation, type NotaryReport, notarize, settleVerdict } from "../domain/notary.js";
import { formatSpanish } from "../domain/spanish-numbers.js";
import { CALCULATOR_SPEC, CALCULATOR_TOOL, type CalcTrace, runCalculator } from "./calculator.js";
import { mapLimit } from "./concurrency.js";
import type { DailyBudget } from "./daily-budget.js";
import { type ParsedDraft, parseDraft } from "./draft-parser.js";
import type {
  ChatMessage,
  Clock,
  DictamenRepository,
  IdGenerator,
  LedgerEntry,
  Logger,
  ProgressEvent,
  ReasoningModel,
  ResearchToolbox,
  ResearchToolboxFactory,
  StatisticsLedger,
  TokenUsage,
  ToolCall,
  ToolOutcome,
  ToolSpec,
  VerificationStatus,
  VerifyClaimPort,
} from "./ports/index.js";
import { DRAFT_INSTRUCTIONS, FORCE_DRAFT_NOTE, repairPrompt, retryPrompt, SYSTEM_PROMPT } from "./prompts.js";
import { RunRegistry, VERIFICATION_RUNS } from "./run-registry.js";

export const MIN_CLAIM_LENGTH = 5;
export const MAX_CLAIM_LENGTH = 500;
/**
 * Tries to get a valid draft JSON. Two were not enough: in a live run the model answered an
 * invalid verdict twice and the whole verification failed for a formatting slip.
 */
const DRAFT_ATTEMPTS = 3;

/** The claim is not acceptable; the driving adapter maps it to a 400. */
export class InvalidClaimError extends Error {}

/** Too many verifications in progress; the driving adapter maps it to a 429/503. */
export class TooManyRunsError extends Error {}

/** One verification used more model tokens than `maxTokensPerRun`; it ends without a verdict. */
export class TokenBudgetExceededError extends Error {}

export interface VerifyClaimDeps {
  readonly model: ReasoningModel;
  /** Opens one toolbox (one INE MCP session) per run and closes it when the run ends. */
  readonly toolboxes: ResearchToolboxFactory;
  readonly ledger: StatisticsLedger;
  readonly repository: DictamenRepository;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /** Investigation loop bound (model calls with tools). */
  readonly maxSteps: number;
  /** Whole-run deadline. Default 5 minutes. */
  readonly timeoutMs?: number;
  /** Verifications allowed to run at once. Default 4. */
  readonly maxConcurrent?: number;
  /** Receives internal failure details; clients only ever see a generic message. */
  readonly logger?: Logger;
  /** Model tokens (input plus output) one verification may use before it is stopped. Default: no cap. */
  readonly maxTokensPerRun?: number;
  /** Daily caps on verifications and spend, checked when a verification starts. Default: none. */
  readonly budget?: DailyBudget;
}

const DEFAULT_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_MAX_CONCURRENT = 4;
/** Observations of each cited series attached for the reader's chart. */
export const HISTORY_POINTS = 16;
/** Map nodes per dictamen; the case file stays complete, only the drawing is capped. */
/** Caps on text that reaches the trail from the model (tool names) or from INE (labels). */
export const MAX_TOOL_NAME_LENGTH = 64;
export const MAX_LABEL_LENGTH = 160;
export const MAX_SUMMARY_LENGTH = 300;
const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export const MAX_TRACE_NODES = 150;
/** Requests to the raw INE API in flight at once per verification. */
export const LEDGER_CONCURRENCY = 4;

const GENERIC_FAILURE = "No se ha podido completar la verificación. Inténtalo de nuevo en unos minutos.";
/** Each investigation takes its own path, so a retry often fits; a narrower claim needs fewer tables. */
export const TOKEN_CAP_FAILURE =
  "Esta verificación ha llegado al límite de uso del modelo y se ha detenido sin veredicto. Vuelve a intentarlo: cada investigación sigue su propio camino. Si se repite, escribe la afirmación de forma más concreta, con un periodo o un indicador.";

const DOWNGRADED_HEADLINE = "No se puede verificar esta afirmación con los datos del INE";
const DOWNGRADED_REASONING =
  "El borrador no ha pasado la comprobación del fedatario con la API del INE, así que no hay veredicto. Solo se muestran las cifras que sí se han podido comprobar.";

/** The call's arguments as an object; undefined when they are not a JSON object. */
function parseArgs(call: ToolCall): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = call.arguments.trim() === "" ? {} : JSON.parse(call.arguments);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Map nodes for the cited figures the drawing left out (16 observations per series, 12 series per
 * step, 150 nodes): the agent only cites at the end, so the caps cannot know which ones to keep. Only
 * citations the dictamen publishes, and only observations the case file holds (an INE tool returned
 * them); the series joins too when its table is on the map. Nothing is drawn from the model's text.
 */
function placeCited(
  draft: DraftDictamen,
  report: NotaryReport,
  entries: ReadonlyMap<string, LedgerEntry | null>,
  caseFile: CaseFile,
  known: ReadonlySet<string>,
): TraceNode[] {
  const out: TraceNode[] = [];
  const added = new Set<string>();
  for (const c of draft.citations) {
    const entry = entries.get(c.ref);
    if (!entry || report.objections.some((o) => o.ref === c.ref && o.code === "not_found")) continue;
    const { seriesCode, period } = entry.observation;
    const seen = caseFile.find(seriesCode, period);
    const id = `obs:${seriesCode}@${period}`;
    if (!seen || known.has(id) || added.has(id)) continue;
    const series = `series:${seriesCode}`;
    const table = seen.tableId ? `table:${seen.tableId}` : undefined;
    if (!known.has(series) && !added.has(series) && table && known.has(table)) {
      out.push({ id: series, kind: "series", label: seen.seriesName, code: seriesCode, parents: [table] });
      added.add(series);
    }
    out.push({
      id,
      kind: "observation",
      label: period,
      code: period,
      parents: [series],
      value: seen.value,
      unit: seen.unit,
      scale: seen.scale,
      period,
    });
    added.add(id);
  }
  return out;
}

/** Rejects when the signal aborts; never resolves otherwise. */
function abortion(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(new Error("aborted"));
    else signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  });
}

export class VerifyClaim implements VerifyClaimPort {
  private readonly registry = new RunRegistry(VERIFICATION_RUNS);
  /** Model tokens used so far by each running verification, keyed by its abort signal. */
  private readonly tokens = new WeakMap<AbortSignal, number>();

  constructor(private readonly deps: VerifyClaimDeps) {}

  async start(claim: string): Promise<{ readonly id: string }> {
    const text = claim.trim();
    if (text.length < MIN_CLAIM_LENGTH || text.length > MAX_CLAIM_LENGTH) {
      throw new InvalidClaimError(
        `The claim must have between ${MIN_CLAIM_LENGTH} and ${MAX_CLAIM_LENGTH} characters.`,
      );
    }
    if (this.registry.running >= (this.deps.maxConcurrent ?? DEFAULT_MAX_CONCURRENT)) {
      throw new TooManyRunsError("Too many verifications in progress. Try again in a moment.");
    }
    // Throws BudgetExhaustedError when the daily caps are spent; counts this verification otherwise.
    this.deps.budget?.admit();
    const id = this.deps.ids.next();
    const controller = this.registry.create(id);
    this.emit(id, { type: "started", id, claim: text, at: this.now() });
    // run() handles its own failures; the catch only guards against a bug there becoming an
    // unhandled rejection that would take the process down.
    this.run(id, text, controller).catch(() => {});
    return { id };
  }

  subscribe(id: string, listener: (event: ProgressEvent) => void): () => void {
    if (this.registry.has(id)) return this.registry.subscribe(id, listener, () => this.now());
    // Not in memory (never existed, or evicted after finishing): the repository decides.
    let cancelled = false;
    const deliver = (event: ProgressEvent): void => {
      if (cancelled) return;
      try {
        listener(event);
      } catch {
        // A broken subscriber must not surface as an unhandled rejection.
      }
    };
    this.deps.repository
      .get(id)
      .then((saved) => (saved ? { type: "final" as const, id, dictamen: saved } : this.unknownRun(id)))
      .catch(() => this.unknownRun(id))
      .then(deliver);
    return () => {
      cancelled = true;
    };
  }

  private unknownRun(id: string): ProgressEvent {
    return {
      type: "error",
      id,
      message: "No existe ninguna verificación con ese identificador.",
      at: this.now(),
    };
  }

  async status(id: string): Promise<VerificationStatus | null> {
    const known = this.registry.state(id);
    if (known === "failed") {
      // A run that ended without a dictamen is known while the registry keeps it: the reader who
      // reopens its link learns that it did not finish and why, not that it never existed.
      const events = this.registry.events(id);
      const started = events.find((e) => e.type === "started");
      const error = events.findLast((e) => e.type === "error");
      return {
        state: "failed",
        claim: started?.type === "started" ? started.claim : "",
        message: error?.type === "error" ? error.message : GENERIC_FAILURE,
      };
    }
    if (known?.state === "running") return known;
    if (known) return { state: "done", dictamen: known.result };
    const saved = await this.deps.repository.get(id);
    return saved ? { state: "done", dictamen: saved } : null;
  }

  /** Aborts every verification and waits (up to `timeoutMs`) until they have ended; for shutdown. */
  async shutdown(timeoutMs = 5000): Promise<void> {
    this.registry.abortAll();
    // Waits for the aborted investigations themselves, so their toolboxes (child processes) are closed.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    });
    await Promise.race([this.registry.idle(), deadline]);
    clearTimeout(timer);
  }

  /** Cancels a running verification; it ends with an `error` event. */
  abort(id: string): boolean {
    return this.registry.abort(id);
  }

  // -------------------------------------------------------------------------

  private now(): string {
    return this.deps.clock.now().toISOString();
  }

  private emit(id: string, event: ProgressEvent): void {
    this.registry.emit(id, event);
  }

  private async run(id: string, claim: string, controller: AbortController): Promise<void> {
    const startedAt = this.deps.clock.now().getTime();
    const timer = setTimeout(
      () => controller.abort(new Error("timeout")),
      this.deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
    try {
      // Raced against the abort signal: an adapter that ignores the signal and hangs must still
      // end the run.
      const work = this.investigate(id, claim, startedAt, controller.signal);
      this.registry.track(work);
      const dictamen = await Promise.race([work, abortion(controller.signal)]);
      await this.deps.repository.save(dictamen);
      this.emit(id, { type: "final", id, dictamen });
    } catch (e) {
      if (!controller.signal.aborted) this.deps.logger?.error(`verification ${id} failed`, e);
      this.emit(id, {
        type: "error",
        id,
        message: this.describeFailure(controller.signal, e),
        at: this.now(),
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /** What the reader sees. The cause (which may name internals) goes to the logger only. */
  private describeFailure(signal: AbortSignal, cause: unknown): string {
    if (cause instanceof TokenBudgetExceededError) return TOKEN_CAP_FAILURE;
    if (signal.aborted) {
      const timedOut = signal.reason instanceof Error && signal.reason.message === "timeout";
      return timedOut
        ? "La verificación ha tardado demasiado y se ha cancelado."
        : "La verificación se ha cancelado.";
    }
    return GENERIC_FAILURE;
  }

  private async investigate(
    id: string,
    claim: string,
    startedAt: number,
    signal: AbortSignal,
  ): Promise<Dictamen> {
    const trail: TrailStep[] = [];
    // Ids of the map nodes already reported: each one appears once per dictamen.
    const known = new Set<string>();
    let calcs = 0;
    const step = (
      kind: TrailStep["kind"],
      summary: string,
      tool?: string,
      reported: readonly TraceNode[] = [],
      uncapped = false,
    ): void => {
      // Each id once, never a node whose parents are not on the map (a cap may have dropped them),
      // and at most MAX_TRACE_NODES per dictamen (cited figures excepted, see placeCited).
      const nodes = reported.filter((n) => {
        if (known.has(n.id) || (!uncapped && known.size >= MAX_TRACE_NODES)) return false;
        if (!n.parents.every((p) => known.has(p))) return false;
        known.add(n.id);
        return true;
      });
      // Names come from the model (tool names) and from INE (labels): capped, so neither can flood
      // the trail, the stored dictamen or the reader's screen.
      const s: TrailStep = {
        at: this.now(),
        kind,
        summary: clip(summary, MAX_SUMMARY_LENGTH),
        ...(tool ? { tool: clip(tool, MAX_TOOL_NAME_LENGTH) } : {}),
        ...(nodes.length > 0
          ? { nodes: nodes.map((n) => ({ ...n, label: clip(n.label, MAX_LABEL_LENGTH) })) }
          : {}),
      };
      trail.push(s);
      this.emit(id, { type: "trail", id, step: s });
    };

    const caseFile = new CaseFile();
    const messages: ChatMessage[] = [
      { role: "system", content: SYSTEM_PROMPT },
      // The date lets the model read "latest", "this year" and "last year" the way the claim means them.
      { role: "user", content: `Today: ${this.now().slice(0, 10)}.\nClaim to verify: ${claim}` },
    ];

    // 1. Investigation loop, on a toolbox (INE MCP session) that belongs to this run.
    const toolbox = await this.deps.toolboxes.open();
    try {
      const tools: ToolSpec[] = [...(await toolbox.listTools()), CALCULATOR_SPEC];
      for (let n = 0; n < this.deps.maxSteps; n++) {
        signal.throwIfAborted();
        const turn = await this.complete({ messages, tools, signal });
        messages.push({
          role: "assistant",
          content: turn.content,
          ...(turn.toolCalls.length > 0 ? { toolCalls: turn.toolCalls } : {}),
          ...(turn.reasoning ? { reasoning: turn.reasoning } : {}),
        });
        if (turn.toolCalls.length === 0) break;
        for (const call of turn.toolCalls) {
          signal.throwIfAborted();
          const args = parseArgs(call);
          // Nodes earlier results already named (the operation whose tables are being listed) are drawn
          // now: the result can take over ten seconds.
          const announced =
            args && call.name !== CALCULATOR_TOOL ? (toolbox.announce?.(call.name, args) ?? []) : [];
          step("tool_call", `Consulto «${clip(call.name, MAX_TOOL_NAME_LENGTH)}»`, call.name, announced);
          const calc: CalcTrace = {
            n: calcs + 1,
            // Only an observation whose value is unique in the case file and already on the map.
            parentOf: (value) => {
              const [only, ...rest] = caseFile.withValue(value);
              const id = only && rest.length === 0 ? `obs:${only.seriesCode}@${only.period}` : undefined;
              return id && known.has(id) ? id : undefined;
            },
          };
          const outcome = await this.runTool(toolbox, call, args, signal, calc);
          caseFile.add(outcome.observations);
          if (outcome.nodes?.some((n) => n.kind === "calculation")) calcs++;
          step("tool_result", outcome.summary, call.name, outcome.nodes);
          messages.push({ role: "tool", toolCallId: call.id, content: outcome.content });
        }
        if (n === this.deps.maxSteps - 1) messages.push({ role: "user", content: FORCE_DRAFT_NOTE });
      }
    } finally {
      await toolbox.close().catch(() => {});
    }

    // 2. Draft turn (structured JSON), retries on invalid output.
    step("note", "Redacto el borrador del dictamen");
    messages.push({ role: "user", content: DRAFT_INSTRUCTIONS });
    let draft = await this.requestDraft(messages, signal, true);
    this.emit(id, { type: "drafted", id, verdict: draft.verdict, at: this.now() });

    // 3. Notarise, one repair round, re-notarise.
    step("note", "El fedatario comprueba cada cifra con la API del INE");
    let { report, entries } = await this.notarise(id, claim, draft, caseFile, signal);
    if (report.objections.length > 0) {
      step("note", `El fedatario ha encontrado ${report.objections.length} objeciones; pido una corrección`);
      messages.push({ role: "user", content: repairPrompt(report.objections) });
      const repaired = await this.requestDraft(messages, signal, false);
      if (repaired) {
        draft = repaired;
        this.emit(id, { type: "drafted", id, verdict: draft.verdict, at: this.now() });
        ({ report, entries } = await this.notarise(id, claim, draft, caseFile, signal));
      }
    }

    // 4. Cited figures the drawing caps left off the map join it now, from the case file only.
    const cited = placeCited(draft, report, entries, caseFile, known);
    if (cited.length > 0)
      step("note", "Añado al mapa las cifras citadas que faltaban", undefined, cited, true);

    return this.build(id, claim, draft, report, entries, trail, startedAt, signal);
  }

  /** Runs one tool call; a failing tool becomes an error result the model can react to. */
  private async runTool(
    toolbox: ResearchToolbox,
    call: ToolCall,
    args: Record<string, unknown> | undefined,
    signal: AbortSignal,
    calc: CalcTrace,
  ): Promise<ToolOutcome> {
    if (!args) {
      return {
        content: "Invalid arguments: expected a JSON object.",
        observations: [],
        summary: `Argumentos no válidos en «${clip(call.name, MAX_TOOL_NAME_LENGTH)}»`,
        isError: true,
      };
    }
    if (call.name === CALCULATOR_TOOL) return runCalculator(args, calc);
    try {
      return await toolbox.call(call.name, args, signal);
    } catch (e) {
      signal.throwIfAborted();
      return {
        content: `Tool failed: ${e instanceof Error ? e.message : String(e)}`,
        observations: [],
        summary: `La consulta «${clip(call.name, MAX_TOOL_NAME_LENGTH)}» ha fallado`,
        isError: true,
      };
    }
  }

  /**
   * Asks for the draft JSON. With `retry` an invalid answer gets more attempts and then throws;
   * without it (repair round) an invalid answer returns undefined and the previous draft stands.
   */
  private async requestDraft(
    messages: ChatMessage[],
    signal: AbortSignal,
    retry: true,
  ): Promise<DraftDictamen>;
  private async requestDraft(
    messages: ChatMessage[],
    signal: AbortSignal,
    retry: false,
  ): Promise<DraftDictamen | undefined>;
  private async requestDraft(
    messages: ChatMessage[],
    signal: AbortSignal,
    retry: boolean,
  ): Promise<DraftDictamen | undefined> {
    let parsed: ParsedDraft = { ok: false, error: "no answer" };
    for (let attempt = 0; attempt < (retry ? DRAFT_ATTEMPTS : 1); attempt++) {
      signal.throwIfAborted();
      const turn = await this.complete({ messages, json: true, signal });
      messages.push({
        role: "assistant",
        content: turn.content,
        ...(turn.reasoning ? { reasoning: turn.reasoning } : {}),
      });
      parsed = parseDraft(turn.content);
      if (parsed.ok) return parsed.draft;
      messages.push({ role: "user", content: retryPrompt(parsed.error) });
    }
    if (retry) throw new Error(`The model did not produce a valid draft: ${parsed.ok ? "" : parsed.error}`);
    return undefined;
  }

  /** One model request, charged to the run's token cap and to the daily spend. */
  private async complete(request: Parameters<ReasoningModel["complete"]>[0] & { signal: AbortSignal }) {
    const turn = await this.deps.model.complete(request);
    if (turn.usage) this.charge(request.signal, turn.usage);
    return turn;
  }

  private charge(signal: AbortSignal, usage: TokenUsage): void {
    this.deps.budget?.spend(usage);
    const used = (this.tokens.get(signal) ?? 0) + usage.inputTokens + usage.outputTokens;
    this.tokens.set(signal, used);
    const cap = this.deps.maxTokensPerRun;
    if (cap !== undefined && used > cap) {
      throw new TokenBudgetExceededError(`The verification used ${used} model tokens (cap ${cap})`);
    }
  }

  private async notarise(
    id: string,
    claim: string,
    draft: DraftDictamen,
    caseFile: CaseFile,
    signal: AbortSignal,
  ): Promise<{ report: NotaryReport; entries: ReadonlyMap<string, LedgerEntry | null> }> {
    const fetched = await mapLimit(draft.citations, LEDGER_CONCURRENCY, async (c) => {
      const known = caseFile.find(c.seriesCode, c.period);
      const date = c.date ?? known?.date;
      const entry = await this.deps.ledger.lookup(
        {
          seriesCode: c.seriesCode,
          period: c.period,
          ...(date ? { date } : {}),
          ...(known?.tableId ? { tableId: known.tableId } : {}),
        },
        signal,
      );
      return [c.ref, entry] as const;
    });
    const entries = new Map<string, LedgerEntry | null>(fetched);
    const ledger = new Map<string, Observation | null>(
      fetched.map(([ref, e]) => [ref, e?.observation ?? null]),
    );
    const report = notarize({ claim, draft, caseFile, ledger });

    for (const c of draft.citations) {
      const own = report.objections.filter((o) => o.ref === c.ref);
      const entry = entries.get(c.ref) ?? null;
      const ok = own.length === 0;
      const line = describeObservation(c.seriesCode, c.period, entry?.observation.value ?? c.value);
      const summary = ok
        ? `${line} ✓`
        : entry === null
          ? `${c.seriesCode}, ${c.period}: el INE no tiene ese dato ✗`
          : own.some((o) => o.code === "value_mismatch")
            ? `${c.seriesCode}, ${c.period}: el INE publica ${formatSpanish(entry.observation.value)}, no ${formatSpanish(c.value)} ✗`
            : `${line} ✗`;
      this.emit(id, { type: "notary", id, ref: c.ref, ok, summary, at: this.now() });
    }
    return { report, entries };
  }

  private async build(
    id: string,
    claim: string,
    draft: DraftDictamen,
    report: NotaryReport,
    entries: ReadonlyMap<string, LedgerEntry | null>,
    trail: readonly TrailStep[],
    startedAt: number,
    signal: AbortSignal,
  ): Promise<Dictamen> {
    const verdict = settleVerdict(draft.verdict, report.objections);
    const downgraded = report.objections.length > 0;

    // Canonical data comes from the ledger, never from the model.
    const citations: Citation[] = [];
    for (const c of draft.citations) {
      const entry = entries.get(c.ref);
      // `not_found` also covers a ledger answer about another series or period: never publish it.
      const answeredOther = report.objections.some((o) => o.ref === c.ref && o.code === "not_found");
      if (entry && !answeredOther) {
        // On downgrade the model's prose is only kept when it is grounded.
        const note = !downgraded || report.isGrounded(c.note) ? c.note : "";
        citations.push({
          ref: c.ref,
          observation: entry.observation,
          apiUrl: entry.apiUrl,
          ineUrl: entry.ineUrl,
          note,
        });
      }
    }
    const isVerified = (c: Citation) => !report.objections.some((o) => o.ref === c.ref);
    const histories = await this.histories(citations.filter(isVerified), signal);
    const withSeries = citations.map((c) => {
      const series = isVerified(c) ? histories.get(c.observation.seriesCode) : undefined;
      return series && series.length > 0 ? { ...c, series } : c;
    });
    const kept = new Set(citations.map((c) => c.ref));
    const computations = downgraded
      ? []
      : report.computations.filter((k) => k.inputs.every((input) => kept.has(input)));

    const now = this.deps.clock.now();
    return {
      id,
      claim,
      verdict,
      headline: downgraded ? DOWNGRADED_HEADLINE : draft.headline,
      reasoning: downgraded ? DOWNGRADED_REASONING : draft.reasoning,
      citations: withSeries,
      computations,
      caveats: downgraded ? draft.caveats.filter((c) => report.isGrounded(c)) : draft.caveats,
      trail,
      objections: report.objections as readonly NotaryObjection[],
      model: this.deps.model.name,
      createdAt: now.toISOString(),
      durationMs: now.getTime() - startedAt,
    };
  }

  /**
   * Chart context for verified citations only. Best effort: a failure here must never fail the
   * dictamen, and a missing chart is not an error for the reader.
   */
  private async histories(
    verified: readonly Citation[],
    signal: AbortSignal,
  ): Promise<Map<string, readonly SeriesPoint[]>> {
    const codes = [...new Set(verified.map((c) => c.observation.seriesCode))];
    const out = new Map<string, readonly SeriesPoint[]>();
    await mapLimit(codes, LEDGER_CONCURRENCY, async (code) => {
      try {
        out.set(code, await this.deps.ledger.history(code, HISTORY_POINTS, signal));
      } catch {
        // Chart only.
      }
    });
    return out;
  }
}
