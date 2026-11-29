import { openTurnStream } from "../api";
import { h } from "../dom";
import { COMPUTATION_NAME, figure, num, numPart, signedNum, tidy, unitPart } from "../format";
import { app } from "../shell/app";
import type { Dictamen, ThreadCalculation, ThreadSource, Turn, TurnEvent, TurnView } from "../types";
import { extLink, renderProse } from "./answer";
import { createDictamenBlock, type DictamenBlock } from "./dictamen-block";

export const DISCUSS_LABEL = "Razonamiento sobre datos ya comprobados";
const OUT_LABEL = "Fuera de lo que puedo comprobar";

/** What the status line says while a turn is answered. */
export function turnStatus(event: TurnEvent): string | null {
  switch (event.type) {
    case "started":
      return "Leo tu mensaje…";
    case "classified":
      return event.intent === "discuss"
        ? "Razono con las cifras ya comprobadas en esta conversación…"
        : event.intent === "verify"
          ? `Lo compruebo como una afirmación nueva: «${event.claim ?? ""}»`
          : "Preparo la respuesta…";
    case "checking":
      return event.ok
        ? "Compruebo que cada cifra de la respuesta ya esté comprobada…"
        : "Una cifra de la respuesta no estaba comprobada: la corrijo…";
    default:
      return null;
  }
}

/** A calculation of the conversation as the reader reads it: "+0,31", "−3,2 %". */
function calcValue(k: ThreadCalculation, unitOf: (ref: string) => string): string {
  if (k.kind === "percent_change") return `${signedNum(k.result)} %`;
  if (k.kind === "difference") {
    const unit = /^tasas?$|^porcentajes?$/i.test(unitOf(k.inputs[0] ?? "").trim()) ? "puntos" : "";
    return `${signedNum(k.result)}${unit ? ` ${unit}` : ""}`;
  }
  return num(k.result);
}

/**
 * A reply that reasons over what the conversation already verified: calm prose with its
 * references, the figures it rests on (each with the dictamen that verified it), and no verdict.
 */
export function buildDiscuss(turn: Turn, prefix: string): { el: HTMLElement; focus(): void } {
  const sources = turn.sources ?? [];
  const calculations = turn.calculations ?? [];
  const known = new Set([...sources.map((s) => s.ref), ...calculations.map((k) => k.ref)]);
  const label = (ref: string) => {
    const i = sources.findIndex((s) => s.ref === ref);
    if (i >= 0) return String(i + 1);
    const k = calculations.findIndex((c) => c.ref === ref);
    return k >= 0 && k < 26 ? String.fromCharCode(65 + k) : ref;
  };
  const heading = h(
    "h2",
    { id: `${prefix}discuss-t`, class: "discuss-label", tabindex: "-1" },
    DISCUSS_LABEL,
  );
  const parts: HTMLElement[] = [heading];
  let evidence: HTMLElement | null = null;
  // Fixed notices: a dictamen of the conversation that made no ruling is not concluded on.
  if (turn.notices && turn.notices.length > 0)
    parts.push(
      h(
        "div",
        { class: "note-panel", role: "note", "data-testid": "no-ruling" },
        ...turn.notices.map((n) => h("p", null, tidy(n))),
      ),
    );
  parts.push(renderProse(turn.reply ?? "", known, label, (ref) => `${prefix}ref-${ref}`));
  if (turn.multiple) parts.push(multipleNote());

  if (sources.length > 0) {
    const list = h("ol", { class: "sources", "aria-labelledby": `${prefix}datos-t` });
    for (const s of sources) list.append(sourceItem(s, label(s.ref), prefix));
    const unitOf = (ref: string) => sources.find((s) => s.ref === ref)?.observation.unit ?? "";
    const calcs = h("ul", { class: "figure-list" });
    for (const k of calculations) {
      calcs.append(
        h(
          "li",
          { id: `${prefix}ref-${k.ref}`, tabindex: "-1" },
          h("span", { class: "fl-ref" }, `[${label(k.ref)}]`),
          h("span", { class: "fl-value" }, calcValue(k, unitOf)),
          h(
            "span",
            { class: "fl-what" },
            `${COMPUTATION_NAME[k.kind]}. ${k.label}`,
            h("span", { class: "fl-formula" }, ` con ${k.inputs.map((r) => `[${label(r)}]`).join(" y ")}`),
          ),
        ),
      );
    }
    evidence = h(
      "section",
      { class: "block", "aria-labelledby": `${prefix}datos-t` },
      h("h3", { id: `${prefix}datos-t`, class: "section-title" }, "Datos en los que se apoya"),
      list,
      calculations.length > 0 ? calcs : null,
    );
  }
  const reminder = h(
    "p",
    { class: "reminder" },
    "No es un dictamen nuevo: razona solo con cifras que el fedatario ya comprobó en esta conversación. Lo que no dicen esas cifras es opinión o contexto general, y así se presenta.",
  );
  return {
    // Like an answer: the reasoning, the figures it rests on beside it on wide screens, the note.
    el: h(
      "article",
      { class: "discuss", "aria-labelledby": `${prefix}discuss-t` },
      h("div", { class: "answer-head" }, ...parts),
      evidence ? h("div", { class: "answer-aside" }, evidence) : null,
      h("div", { class: "answer-tail" }, reminder),
    ),
    focus: () => heading.focus({ preventScroll: true }),
  };
}

function sourceItem(s: ThreadSource, n: string, prefix: string): HTMLElement {
  const f = figure(s.observation, s.observation.value);
  return h(
    "li",
    { id: `${prefix}ref-${s.ref}`, tabindex: "-1", "data-testid": "discuss-source" },
    h("span", { class: "src-n" }, `[${n}]`),
    h(
      "div",
      { class: "src" },
      h("p", { class: "src-name" }, s.observation.seriesName),
      h(
        "p",
        { class: "src-data" },
        `${s.observation.seriesCode}, ${s.observation.period}: `,
        h("strong", null, numPart(f)),
        unitPart(f) ? ` ${unitPart(f)}` : "",
        f.exact ? h("span", { class: "faint" }, ` (${f.exact})`) : null,
      ),
      h(
        "p",
        { class: "src-meta" },
        h(
          "span",
          { class: "notary" },
          h("span", { class: "dia", "aria-hidden": "true" }),
          `Comprobada con la API del INE en «${tidy(s.claim)}»`,
        ),
        extLink(s.ineUrl, "INEbase"),
        extLink(s.apiUrl, "API"),
      ),
    ),
  );
}

/** The message asked more than one thing: say which part waits for its own message. */
export const MULTIPLE_NOTE =
  "Tu mensaje pregunta más de una cosa y aquí respondo a una. Escribe la otra en un mensaje aparte y la veo.";
const multipleNote = () => h("p", { class: "multiple-note", role: "note" }, MULTIPLE_NOTE);

function buildOutOfScope(turn: Turn, prefix: string): { el: HTMLElement; focus(): void } {
  const heading = h("h2", { id: `${prefix}discuss-t`, class: "discuss-label", tabindex: "-1" }, OUT_LABEL);
  return {
    el: h(
      "article",
      { class: "discuss out", "aria-labelledby": `${prefix}discuss-t` },
      heading,
      renderProse(
        turn.reply ?? "",
        new Set(),
        (r) => r,
        (r) => r,
      ),
    ),
    focus: () => heading.focus({ preventScroll: true }),
  };
}

export interface TurnBlockOptions {
  threadId: string;
  question: string;
  /** Element id prefix, unique in the conversation ("t3-"). */
  prefix: string;
  conversation: HTMLElement;
  announce: HTMLElement;
  /** The turn is over: answered (with the dictamen of a verify turn, once published) or failed. */
  settled?: (turn: Turn | null) => void;
  /** A verify turn's dictamen is published or failed. */
  verified?: (d: Dictamen | null) => void;
}

export interface TurnBlock {
  el: HTMLElement;
  /** Follows a turn being answered right now. */
  follow(turnId: string): void;
  /** Shows a turn already answered; `fresh` when it just arrived. */
  show(turn: TurnView, fresh: boolean): void;
  destroy(): void;
}

/** One follow-up of the conversation: the reader's message and Jovellanos' reply under it. */
export function createTurnBlock(o: TurnBlockOptions): TurnBlock {
  let alive = true;
  let closeStream: (() => void) | null = null;
  let block: DictamenBlock | null = null;
  let thinking: HTMLElement | null = null;
  const reply = h("div", { class: "turn-reply", "aria-live": "polite", "aria-busy": "true" });
  const el = h(
    "div",
    { class: "turn" },
    h(
      "div",
      { class: "msg user" },
      h("p", { class: "visually-hidden" }, "Tu mensaje:"),
      h("p", { class: "claim" }, tidy(o.question)),
    ),
    reply,
  );

  const following = () => {
    const active = document.activeElement;
    return !active || active === document.body || o.conversation.contains(active);
  };

  const fail = (message: string) => {
    thinking?.remove();
    reply.setAttribute("aria-busy", "false");
    const again = h("button", { type: "button", class: "pill outline" }, "Volver a intentarlo");
    again.addEventListener("click", () => app.composer.fill(o.question));
    reply.replaceChildren(
      h(
        "section",
        { class: "failure", role: "alert" },
        h("h2", { tabindex: "-1" }, "No he podido responder"),
        h("p", null, message),
        h("p", { class: "actions" }, again),
      ),
    );
    o.settled?.(null);
  };

  const show = (turn: TurnView, fresh: boolean) => {
    thinking?.remove();
    if (turn.intent === "verify") {
      // The dictamen brings its own live log: this container stops being a live region.
      reply.removeAttribute("aria-live");
      reply.removeAttribute("aria-busy");
      const claimEl = h("p", { class: "verify-claim" }, tidy(turn.claim ?? ""));
      block = createDictamenBlock({
        id: turn.dictamenId ?? "",
        claimEl,
        prefix: o.prefix,
        primary: false,
        conversation: o.conversation,
        announce: o.announce,
        settled: (d) => o.verified?.(d),
      });
      reply.replaceChildren(
        h(
          "p",
          { class: "verify-intro" },
          "Esto necesita datos nuevos del INE. Lo compruebo como afirmación:",
        ),
        claimEl,
        ...(turn.multiple ? [multipleNote()] : []),
        block.el,
      );
      if (turn.dictamen) block.showFinal(turn.dictamen, false);
      else if (turn.dictamenState === "missing")
        block.fail(
          "No se pudo completar el dictamen",
          "La verificación no llegó a terminar. Puedes volver a pedirla.",
          turn.claim,
        );
      else block.follow(turn.claim);
      o.settled?.(turn);
      return;
    }
    const built = turn.intent === "discuss" ? buildDiscuss(turn, o.prefix) : buildOutOfScope(turn, o.prefix);
    if (fresh) built.el.classList.add("arrive");
    const wasFollowing = following();
    reply.replaceChildren(built.el);
    reply.setAttribute("aria-busy", "false");
    // Focus moves to the reply only for a reader who was following the conversation, never while
    // they type the next message; the live region reads it out either way.
    if (fresh && wasFollowing) built.focus();
    o.settled?.(turn);
  };

  const follow = (turnId: string) => {
    const status = h("p", { class: "work-log", role: "status" }, "Leo tu mensaje…");
    // Beside the reply, not inside it: the reply is a live region that stays busy until it is complete.
    thinking = h(
      "section",
      { class: "thinking", "data-testid": "turn-live", "aria-label": "Respuesta en curso" },
      status,
    );
    reply.before(thinking);
    closeStream = openTurnStream(o.threadId, turnId, {
      event: (event) => {
        if (!alive) return;
        const line = turnStatus(event);
        if (line && status.textContent !== line) {
          status.textContent = line;
          // One hairline across the block's top edge for each new step.
          if (thinking && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
            thinking.classList.remove("sweep");
            void thinking.offsetWidth;
            thinking.classList.add("sweep");
          }
        }
        if (event.type === "final") show(event.turn, true);
        else if (event.type === "error") fail(event.message);
      },
      open: () => {},
      lost: () => {
        if (alive) fail("Se ha cortado la conexión. Recarga la página para ver la respuesta.");
      },
    });
  };

  return {
    el,
    follow,
    show,
    destroy: () => {
      alive = false;
      closeStream?.();
      block?.destroy();
    },
  };
}
