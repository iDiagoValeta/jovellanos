/**
 * The conversation use case. A reader continues a published dictamen in a thread of their own (its
 * own random id: the dictamen stays an immutable record). Each message is classified (model plus
 * heuristics) and then
 * - discuss: answered with no tools over the figures the thread verified in dictámenes that made a
 *   ruling; every figure must carry its reference and match it (one repair round, then one try at a
 *   reply with no figure at all, else a fixed refusal for the whole reply), and a dictamen the notary
 *   downgraded is never concluded on;
 * - verify: settled by a new verification (VerifyClaim) whose dictamen joins the thread;
 * - out_of_scope: a fixed reply that says what Jovellanos can and cannot do.
 */

import type { Dictamen, Verdict } from "../domain/dictamen.js";
import {
  citedRefs,
  isDowngraded,
  type ThreadCalculation,
  type ThreadFigures,
  type ThreadSource,
  type Turn,
  threadFigures,
} from "../domain/thread.js";
import { describeProblem, groundInThread, type ThreadGrounding } from "../domain/thread-grounding.js";
import { BudgetExhaustedError, type DailyBudget } from "./daily-budget.js";
import { type Classification, decideIntent, parseClassification } from "./intent.js";
import type {
  ChatMessage,
  Clock,
  ConversationPort,
  IdGenerator,
  Logger,
  ReasoningModel,
  ThreadRepository,
  ThreadView,
  TokenUsage,
  TurnEvent,
  TurnView,
  VerificationAdmission,
  VerifyClaimPort,
} from "./ports/index.js";
import {
  CLASSIFY_PROMPT,
  DISCUSS_FIGURE_FREE_PROMPT,
  DISCUSS_PROMPT,
  discussRepairPrompt,
  NO_RULING_REPLY,
  noRulingNotice,
  OUT_OF_SCOPE_REPLY,
  retryPrompt,
  UNGROUNDED_REPLY,
} from "./prompts.js";
import { RunRegistry } from "./run-registry.js";
import { InvalidClaimError, TooManyRunsError } from "./verify-claim.js";

/** "¿Por qué?" must fit; the cap is the claim's. */
export const MIN_MESSAGE_LENGTH = 3;
export const MAX_MESSAGE_LENGTH = 500;
/** Follow-ups per thread: the context the model reads stays bounded. */
export const MAX_TURNS = 20;
const CLASSIFY_ATTEMPTS = 2;
const DEFAULT_TIMEOUT_MS = 90_000;
const DEFAULT_MAX_CONCURRENT = 8;
/** A turn is two to five short model requests; this only stops a runaway. */
const DEFAULT_MAX_TOKENS_PER_TURN = 80_000;
/** Earlier turns quoted to the model, newest last. */
const HISTORY_TURNS = 6;
/** Finished turns kept in memory for replay (they stay in the repository). */
export const MAX_KEPT_TURNS = 200;

/** The message is not acceptable; the driving adapter maps it to a 400. */
export class InvalidMessageError extends Error {}
/** No such thread (or the dictamen it continues is gone); a 404. */
export class ThreadNotFoundError extends Error {}
/** No published dictamen with that id to continue; a 404. */
export class DictamenNotFoundError extends Error {}
/** The dictamen is still running, a turn is being answered, or a verification a turn started runs; a 409. */
export class ThreadBusyError extends Error {
  constructor(readonly reason: "root" | "turn" | "verification") {
    super(`Thread busy: ${reason}`);
  }
}
/** The thread has MAX_TURNS follow-ups; a 409. */
export class ThreadFullError extends Error {}

/** A turn that ends with a message the reader should read as is (a refused verification). */
class TurnRefused extends Error {}
class TurnTokensExceeded extends Error {}

export interface ConverseDeps {
  readonly model: ReasoningModel;
  /** Verifications: read the thread's dictámenes and start the ones verify turns ask for. */
  readonly verify: VerifyClaimPort;
  readonly threads: ThreadRepository;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger?: Logger;
  /** The daily spend cap applies to turns too (they are not verifications, so they spend no run). */
  readonly budget?: DailyBudget;
  readonly timeoutMs?: number;
  readonly maxConcurrent?: number;
  readonly maxTokensPerTurn?: number;
}

const VERDICT_WORD: Record<Verdict, string> = {
  justified: "Justificada",
  unjustified: "No justificada",
  misleading: "Matizable",
  unverifiable: "Sin datos en el INE",
};

const FAILED = "No he podido responder. Inténtalo de nuevo en unos minutos.";
const TIMED_OUT = "La respuesta ha tardado demasiado y se ha cancelado.";
const CANCELLED = "La respuesta se ha cancelado.";
const TOO_MANY_TOKENS = "Esta respuesta ha llegado al límite de uso del modelo y se ha detenido.";
const VERIFY_REFUSED: Record<"runs" | "spend" | "busy" | "invalid", string> = {
  runs: "Jovellanos ha llegado a su límite diario de verificaciones. Vuelve a intentarlo más tarde.",
  spend: "Jovellanos ha llegado a su límite diario de gasto. Vuelve a intentarlo más tarde.",
  busy: "Hay demasiadas verificaciones en curso. Inténtalo en un momento.",
  invalid: "No he podido convertir tu mensaje en una afirmación que comprobar. Escríbela de otra forma.",
};

/** Plain text: no markdown emphasis, headings or bullets; references in lower case. */
export function plainReply(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\*\*|__/g, "")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/\[([ck]\d+)\]/gi, (_, ref: string) => `[${ref.toLowerCase()}]`)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Drops references the thread does not have ("[c9]"), so the reader never sees a dead one. */
function knownRefsOnly(text: string, figures: ThreadFigures): string {
  const known = new Set([...figures.sources.map((s) => s.ref), ...figures.calculations.map((k) => k.ref)]);
  return text.replace(/\s?\[([ck]\d+)\]/g, (whole, ref: string) => (known.has(ref) ? whole : ""));
}

const EXACT = new Intl.NumberFormat("es-ES", { useGrouping: "always", maximumFractionDigits: 12 });
const SHOWN = new Intl.NumberFormat("es-ES", { useGrouping: "always", maximumFractionDigits: 2 });
/**
 * Figures as the model should copy them, like the dictamen shows them: an INE value exactly as
 * published ("318.005", "3.388,15", "10,18"), a computation to two decimals ("-23,46", not
 * "-23,4614194961"). The grounding reads all these forms and their rounding.
 */
export const spanish = (n: number, decimals: "exact" | "shown" = "exact"): string =>
  (decimals === "exact" ? EXACT : SHOWN).format(n).replace("−", "-");

function figureLine(s: ThreadSource): string {
  const o = s.observation;
  const unit = [o.unit, o.scale].filter((x) => x.trim() !== "").join(", ");
  return `[${s.ref}] ${o.seriesName} (${o.seriesCode}), ${o.period}: ${spanish(o.value)}${unit ? ` (${unit})` : ""}`;
}

function calculationLine(k: ThreadCalculation): string {
  return `[${k.ref}] ${k.label} (${k.kind} of ${k.inputs.join(", ")}) = ${spanish(k.result, "shown")}`;
}

export class Converse implements ConversationPort {
  private readonly registry = new RunRegistry<TurnEvent, Turn>({
    resultOf: (e) => (e.type === "final" ? e.turn : undefined),
    unknown: (id, at) => ({ type: "error", id, message: "No existe esa respuesta.", at }),
    maxFinished: MAX_KEPT_TURNS,
  });
  /** The turn each thread is answering now. */
  private readonly active = new Map<string, { readonly id: string; readonly question: string }>();
  private readonly threadByTurn = new Map<string, string>();

  constructor(private readonly deps: ConverseDeps) {}

  /** A new thread that continues a published dictamen, for the reader who asked. */
  async open(dictamenId: string): Promise<{ readonly threadId: string }> {
    const root = await this.deps.verify.status(dictamenId);
    // A run that ended without a dictamen has nothing to continue.
    if (root === null || root.state === "failed")
      throw new DictamenNotFoundError(`No dictamen ${dictamenId}`);
    if (root.state === "running") throw new ThreadBusyError("root");
    const threadId = this.deps.ids.next();
    await this.deps.threads.create({ id: threadId, dictamenId, createdAt: this.now() });
    return { threadId };
  }

  async post(
    threadId: string,
    message: string,
    options: { readonly admit?: VerificationAdmission } = {},
  ): Promise<{ readonly turnId: string }> {
    const question = message.trim();
    if (question.length < MIN_MESSAGE_LENGTH || question.length > MAX_MESSAGE_LENGTH) {
      throw new InvalidMessageError(
        `The message must have between ${MIN_MESSAGE_LENGTH} and ${MAX_MESSAGE_LENGTH} characters.`,
      );
    }
    const thread = await this.deps.threads.get(threadId);
    if (thread === null) throw new ThreadNotFoundError(`No thread ${threadId}`);
    const root = await this.deps.verify.status(thread.dictamenId);
    if (root === null || root.state === "failed")
      throw new ThreadNotFoundError(`Thread ${threadId} lost its dictamen`);
    if (root.state === "running") throw new ThreadBusyError("root");
    if (this.active.has(threadId)) throw new ThreadBusyError("turn");
    const turns = thread.turns;
    if (turns.length >= MAX_TURNS) throw new ThreadFullError(`Thread ${threadId} is full`);
    const lastVerify = turns.findLast((t) => t.dictamenId !== undefined);
    if (lastVerify?.dictamenId && (await this.deps.verify.status(lastVerify.dictamenId))?.state === "running")
      throw new ThreadBusyError("verification");
    // Re-checked after the awaits, then claimed synchronously: two posts cannot both start a turn.
    if (this.active.has(threadId)) throw new ThreadBusyError("turn");
    if (this.registry.running >= (this.deps.maxConcurrent ?? DEFAULT_MAX_CONCURRENT)) {
      throw new TooManyRunsError("Too many conversation turns in progress. Try again in a moment.");
    }
    this.deps.budget?.checkSpend();

    const id = this.deps.ids.next();
    const controller = this.registry.create(id);
    this.active.set(threadId, { id, question });
    this.threadByTurn.set(id, threadId);
    // The registry forgets old finished turns; this map follows it, so it cannot grow without bound.
    if (this.threadByTurn.size > 2 * MAX_KEPT_TURNS)
      for (const turnId of this.threadByTurn.keys())
        if (!this.registry.has(turnId)) this.threadByTurn.delete(turnId);
    this.registry.emit(id, { type: "started", id, threadId, question, at: this.now() });
    const work = this.answer(id, threadId, question, root.dictamen, turns, options.admit, controller);
    this.registry.track(work);
    return { turnId: id };
  }

  subscribe(turnId: string, listener: (event: TurnEvent) => void): () => void {
    return this.registry.subscribe(turnId, listener, () => this.now());
  }

  threadOf(turnId: string): string | undefined {
    return this.threadByTurn.get(turnId);
  }

  async thread(threadId: string): Promise<ThreadView | null> {
    const thread = await this.deps.threads.get(threadId);
    if (thread === null) return null;
    const root = await this.deps.verify.status(thread.dictamenId);
    if (root === null || root.state !== "done") return null;
    const views: TurnView[] = [];
    for (const t of thread.turns) {
      if (t.dictamenId === undefined) {
        views.push(t);
        continue;
      }
      const s = await this.deps.verify.status(t.dictamenId);
      views.push(
        s === null || s.state === "failed"
          ? { ...t, dictamenState: "missing" }
          : s.state === "running"
            ? { ...t, dictamenState: "running" }
            : { ...t, dictamenState: "done", dictamen: s.dictamen },
      );
    }
    return {
      id: threadId,
      dictamenId: thread.dictamenId,
      root: root.dictamen,
      turns: views,
      pending: this.active.get(threadId) ?? null,
    };
  }

  /** Aborts every turn and waits (up to `timeoutMs`) until they have ended; for shutdown. */
  async shutdown(timeoutMs = 5000): Promise<void> {
    this.registry.abortAll();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.registry.idle(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
    clearTimeout(timer);
  }

  // -------------------------------------------------------------------------

  private now(): string {
    return this.deps.clock.now().toISOString();
  }

  private async answer(
    id: string,
    threadId: string,
    question: string,
    root: Dictamen,
    earlier: readonly Turn[],
    admit: VerificationAdmission | undefined,
    controller: AbortController,
  ): Promise<void> {
    const startedAt = this.deps.clock.now().getTime();
    const signal = controller.signal;
    const timer = setTimeout(
      () => controller.abort(new Error("timeout")),
      this.deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
    const budget = { tokens: 0 };
    try {
      // The thread's dictámenes, in order: what it has verified so far.
      const dictamenes: Dictamen[] = [root];
      for (const t of earlier) {
        if (!t.dictamenId) continue;
        const s = await this.deps.verify.status(t.dictamenId);
        if (s?.state === "done") dictamenes.push(s.dictamen);
      }
      const figures = threadFigures(dictamenes);
      const grounding = groundInThread(figures);

      const classification = await this.classify(
        question,
        dictamenes,
        figures,
        earlier,
        grounding,
        signal,
        budget,
      );
      this.registry.emit(id, {
        type: "classified",
        id,
        intent: classification.intent,
        ...(classification.claim && classification.intent === "verify"
          ? { claim: classification.claim }
          : {}),
        at: this.now(),
      });

      const base = {
        id,
        threadId,
        seq: earlier.length + 1,
        question,
        intent: classification.intent,
        createdAt: new Date(startedAt).toISOString(),
        model: this.deps.model.name,
        ...(classification.multiple ? { multiple: true } : {}),
      };
      let turn: Turn;
      if (classification.intent === "verify") {
        const claim = classification.claim ?? question;
        const dictamenId = await this.startVerification(claim, admit);
        turn = { ...base, claim, dictamenId, durationMs: this.elapsed(startedAt) };
      } else if (classification.intent === "out_of_scope") {
        turn = { ...base, reply: OUT_OF_SCOPE_REPLY, durationMs: this.elapsed(startedAt) };
      } else {
        const reply = await this.discuss(
          id,
          question,
          dictamenes,
          figures,
          earlier,
          grounding,
          signal,
          budget,
        );
        turn = { ...base, ...reply, durationMs: this.elapsed(startedAt) };
      }
      // A verify turn is saved even if aborted now: its verification has started and must stay findable.
      if (classification.intent !== "verify") signal.throwIfAborted();
      await this.deps.threads.saveTurn(turn);
      this.registry.emit(id, { type: "final", id, turn });
    } catch (e) {
      if (!(e instanceof TurnRefused) && !signal.aborted) this.deps.logger?.error(`turn ${id} failed`, e);
      this.registry.emit(id, { type: "error", id, message: this.describeFailure(signal, e), at: this.now() });
    } finally {
      clearTimeout(timer);
      if (this.active.get(threadId)?.id === id) this.active.delete(threadId);
    }
  }

  private elapsed(startedAt: number): number {
    return this.deps.clock.now().getTime() - startedAt;
  }

  private describeFailure(signal: AbortSignal, cause: unknown): string {
    if (cause instanceof TurnRefused) return cause.message;
    if (cause instanceof TurnTokensExceeded) return TOO_MANY_TOKENS;
    if (signal.aborted) {
      const timedOut = signal.reason instanceof Error && signal.reason.message === "timeout";
      return timedOut ? TIMED_OUT : CANCELLED;
    }
    return FAILED;
  }

  /** The model's answer (two tries), then the heuristics of `decideIntent` over it. */
  private async classify(
    question: string,
    dictamenes: readonly Dictamen[],
    figures: ThreadFigures,
    earlier: readonly Turn[],
    grounding: ThreadGrounding,
    signal: AbortSignal,
    budget: { tokens: number },
  ): Promise<Classification> {
    const messages: ChatMessage[] = [
      { role: "system", content: CLASSIFY_PROMPT },
      {
        role: "user",
        content: `${digest(dictamenes, figures, earlier)}\n\nReader's new message: ${question}`,
      },
    ];
    let model: Classification | undefined;
    for (let attempt = 0; attempt < CLASSIFY_ATTEMPTS && !model; attempt++) {
      signal.throwIfAborted();
      const turn = await this.complete({ messages, json: true, signal }, budget);
      const parsed = parseClassification(turn.content);
      if (parsed.ok) model = parsed.value;
      else
        messages.push(
          { role: "assistant", content: turn.content },
          { role: "user", content: retryPrompt(parsed.error) },
        );
    }
    return decideIntent(question, model, grounding.isVerifiedFigure);
  }

  private async startVerification(claim: string, admit: VerificationAdmission | undefined): Promise<string> {
    const admission = admit?.() ?? { ok: true as const, refund: () => {} };
    if (!admission.ok) throw new TurnRefused(admission.message);
    try {
      return (await this.deps.verify.start(claim)).id;
    } catch (e) {
      admission.refund();
      if (e instanceof BudgetExhaustedError) throw new TurnRefused(VERIFY_REFUSED[e.reason]);
      if (e instanceof TooManyRunsError) throw new TurnRefused(VERIFY_REFUSED.busy);
      if (e instanceof InvalidClaimError) throw new TurnRefused(VERIFY_REFUSED.invalid);
      throw e;
    }
  }

  /**
   * The discuss reply: no tools, only the figures of dictámenes that made a ruling. A downgraded
   * dictamen is left out of what the model reads and gets a fixed notice; with none left, a fixed
   * reply and no model call. The reply is grounded (every figure with its own reference); one
   * repair round; if it still fails, one figure-free reply; if that fails too, the fixed refusal
   * replaces the whole reply, because removing sentences could leave a conclusion without its basis.
   */
  private async discuss(
    id: string,
    question: string,
    dictamenes: readonly Dictamen[],
    figures: ThreadFigures,
    earlier: readonly Turn[],
    grounding: ThreadGrounding,
    signal: AbortSignal,
    budget: { tokens: number },
  ): Promise<Pick<Turn, "reply" | "sources" | "calculations" | "notices">> {
    const ruled = dictamenes.filter((d) => !isDowngraded(d));
    const noticed = dictamenes.filter(isDowngraded).map((d) => noRulingNotice(d.claim));
    const notices = noticed.length > 0 ? { notices: noticed } : {};
    if (ruled.length === 0) return { reply: NO_RULING_REPLY, ...notices };

    const messages: ChatMessage[] = [
      { role: "system", content: DISCUSS_PROMPT },
      { role: "user", content: `${digest(ruled, figures, earlier)}\n\nReader's message: ${question}` },
    ];
    const ask = async () => {
      const turn = await this.complete({ messages, signal }, budget);
      messages.push({ role: "assistant", content: turn.content });
      return knownRefsOnly(plainReply(turn.content), figures);
    };

    let text = await ask();
    let problems = grounding.problems(text);
    this.checking(id, problems.length);
    if (problems.length > 0) {
      messages.push({ role: "user", content: discussRepairPrompt(problems.map(describeProblem)) });
      text = await ask();
      problems = grounding.problems(text);
      this.checking(id, problems.length);
    }
    if (text === "" || problems.length > 0) {
      const figureFree = await this.figureFree(
        id,
        question,
        ruled,
        figures,
        earlier,
        grounding,
        signal,
        budget,
      );
      if (figureFree === undefined) return { reply: UNGROUNDED_REPLY, ...notices };
      text = figureFree;
    }

    const refs = citedRefs(text, figures);
    const calculations = figures.calculations.filter((k) => refs.includes(k.ref));
    // A cited computation brings its inputs, so the reader can see what it was computed from.
    const wanted = new Set([...refs, ...calculations.flatMap((k) => k.inputs)]);
    const order = [...refs, ...calculations.flatMap((k) => k.inputs)];
    const sources = figures.sources
      .filter((s) => wanted.has(s.ref))
      .sort((a, b) => order.indexOf(a.ref) - order.indexOf(b.ref));
    return {
      reply: text,
      ...(sources.length > 0 ? { sources } : {}),
      ...(calculations.length > 0 ? { calculations } : {}),
      ...notices,
    };
  }

  /**
   * The last try before the fixed refusal, in a fresh conversation so the failing figures are not
   * repeated: a reply that writes no number at all, only what the verified figures show (by their
   * references), what they do not measure and which INE data could help. Its check is the same
   * grounding plus "no number of any kind"; undefined when it fails too.
   */
  private async figureFree(
    id: string,
    question: string,
    ruled: readonly Dictamen[],
    figures: ThreadFigures,
    earlier: readonly Turn[],
    grounding: ThreadGrounding,
    signal: AbortSignal,
    budget: { tokens: number },
  ): Promise<string | undefined> {
    signal.throwIfAborted();
    const turn = await this.complete(
      {
        messages: [
          { role: "system", content: DISCUSS_FIGURE_FREE_PROMPT },
          { role: "user", content: `${digest(ruled, figures, earlier)}\n\nReader's message: ${question}` },
        ],
        signal,
      },
      budget,
    );
    const text = knownRefsOnly(plainReply(turn.content), figures);
    const ok = text !== "" && grounding.figureFreeProblems(text).length === 0;
    this.registry.emit(id, {
      type: "checking",
      id,
      ok,
      summary: ok
        ? "Respondo sin cifras: solo con lo que muestran los datos ya comprobados ✓"
        : "Tampoco puedo responder sin cifras sin salirme de lo comprobado ✗",
      at: this.now(),
    });
    return ok ? text : undefined;
  }

  private checking(id: string, failures: number): void {
    this.registry.emit(id, {
      type: "checking",
      id,
      ok: failures === 0,
      summary:
        failures === 0
          ? "Todas las cifras de la respuesta están ya comprobadas en esta conversación ✓"
          : failures === 1
            ? "Una cifra de la respuesta no está comprobada; la corrijo ✗"
            : `${failures} cifras de la respuesta no están comprobadas; las corrijo ✗`,
      at: this.now(),
    });
  }

  /** One model request, charged to the daily spend and to the turn's token cap. */
  private async complete(
    request: Parameters<ReasoningModel["complete"]>[0] & { signal: AbortSignal },
    budget: { tokens: number },
  ) {
    const turn = await this.deps.model.complete(request);
    if (turn.usage) this.charge(turn.usage, budget);
    return turn;
  }

  private charge(usage: TokenUsage, budget: { tokens: number }): void {
    this.deps.budget?.spend(usage);
    budget.tokens += usage.inputTokens + usage.outputTokens;
    const cap = this.deps.maxTokensPerTurn ?? DEFAULT_MAX_TOKENS_PER_TURN;
    if (budget.tokens > cap) throw new TurnTokensExceeded(`Turn used ${budget.tokens} tokens (cap ${cap})`);
  }
}

/**
 * What the model reads about the thread: each claim with its verdict, ruling and caveats (a
 * downgraded one only as "no ruling"), the verified figures with their thread references, and the
 * earlier follow-ups.
 */
export function digest(
  dictamenes: readonly Dictamen[],
  figures: ThreadFigures,
  earlier: readonly Turn[],
): string {
  const lines: string[] = ["Verified so far in this conversation:"];
  dictamenes.forEach((d, i) => {
    if (isDowngraded(d)) {
      lines.push(
        `Claim ${i + 1}: «${d.claim}». No ruling: the notary could not confirm it; nothing about it is settled.`,
      );
      return;
    }
    lines.push(
      `Claim ${i + 1}: «${d.claim}». Verdict: ${VERDICT_WORD[d.verdict]}. Ruling: ${d.headline}`,
      ...d.caveats.map((c) => `  Caveat: ${c}`),
    );
  });
  lines.push("", "Verified figures (the only numbers you may write, each followed by its reference):");
  if (figures.sources.length === 0) lines.push("none: write no figures at all.");
  for (const s of figures.sources) lines.push(figureLine(s));
  for (const k of figures.calculations) lines.push(calculationLine(k));
  const recent = earlier.slice(-HISTORY_TURNS);
  if (recent.length > 0) {
    lines.push("", "Earlier follow-ups:");
    for (const t of recent) {
      lines.push(`Reader: ${t.question}`);
      if (t.claim) lines.push(`Jovellanos verified it as the claim «${t.claim}».`);
      else if (t.reply) lines.push(`Jovellanos: ${t.reply.slice(0, 1200)}`);
    }
  }
  return lines.join("\n");
}
