import { h } from "../dom";
import { clock } from "../format";
import type { ProgressEvent } from "../types";

/**
 * The waiting state. A run sends its steps as they happen, but between them there are silences: a
 * model turn (1 to 5 s, longer when it drafts or repairs) or a slow INE call (12 to 16 s measured for
 * a table search). The block stays alive through them without inventing anything: a hairline scans
 * its top edge, the clock runs, and two things are kept apart:
 *
 * - the status line says only what is pending now, from the last event (the INE's answer, the next
 *   step, the draft, the notary); it changes, and is announced, only when that changes;
 * - the list under it holds what is done: each real result as it arrives.
 */

/** What the agent is waiting on, from the last event seen. */
type Phase = "reading" | "tool" | "thinking" | "drafting" | "notary" | "repair" | "publishing";

const PENDING: Record<Exclude<Phase, "tool">, string> = {
  reading: "Leo la afirmación y decido dónde buscar…",
  thinking: "Decido el siguiente paso…",
  drafting: "Redacto el dictamen…",
  notary: "El fedatario comprueba las cifras con la API del INE…",
  repair: "Corrijo el borrador tras las objeciones del fedatario…",
  publishing: "Preparo el dictamen…",
};

/**
 * What one event adds to the list of things done and what the status line says is pending. After
 * the notary has spoken the agent decides nothing more: a later note (the cited figures placed on
 * the map) leaves the run preparing the dictamen, not "deciding the next step".
 */
export function statusFor(
  event: ProgressEvent,
  notarySeen: boolean,
): { done?: { text: string; warn: boolean }; pending?: string } {
  switch (event.type) {
    case "started":
      return { pending: PENDING.reading };
    case "trail": {
      const step = event.step;
      if (step.kind === "tool_call")
        return { pending: (step.tool && TOOL_WORDS[step.tool]) || "Consulto el INE…" };
      if (step.kind === "tool_result")
        return {
          done: {
            text: step.summary,
            warn: /rechaza|ha fallado|no ha podido|no he podido/i.test(step.summary),
          },
          pending: PENDING.thinking,
        };
      if (/redact/i.test(step.summary)) return { pending: PENDING.drafting };
      if (/correcci/i.test(step.summary))
        return { done: { text: step.summary, warn: true }, pending: PENDING.repair };
      if (/fedatario/i.test(step.summary)) return { pending: PENDING.notary };
      return {
        done: { text: step.summary, warn: false },
        pending: notarySeen ? PENDING.publishing : PENDING.thinking,
      };
    }
    case "drafted":
      return { done: { text: "Borrador listo.", warn: false }, pending: PENDING.notary };
    case "notary":
      return {
        done: {
          text: `El fedatario ${event.ok ? "confirma" : "no confirma"} ${event.summary}`,
          warn: !event.ok,
        },
        pending: PENDING.notary,
      };
    default:
      return {};
  }
}

/** Plain words for the INE MCP tools and the calculator, while their answer is pending. */
const TOOL_WORDS: Record<string, string> = {
  ine_select_operation: "Busco la operación estadística…",
  ine_select_multiple_tables: "Busco tablas en el INE…",
  ine_select_multiple_table_groups: "Abro tablas del INE…",
  ine_select_multiple_values: "Elijo los valores de la tabla…",
  ine_select_multiple_table_data: "Pido los datos al INE…",
  calcular: "Hago un cálculo…",
};

/** Notices for long runs, shown once each. */
const LONG: [number, string][] = [
  [45, "Tarda más de lo habitual, pero sigue en marcha."],
  [120, "Puedes dejar la página abierta o volver más tarde con el enlace."],
];

/** Seconds without events before the time since the last step is shown. */
const QUIET_AFTER = 4;
const VISIBLE_STEPS = 6;

export interface Live {
  el: HTMLElement;
  /** A real event of the run. The caller still draws the map and the final answer. */
  event(event: ProgressEvent): void;
  /** The server replays every event on a reconnect: start over. */
  reset(): void;
  /** The run's start time as the server stamped it. */
  begin(at: string): void;
  destroy(): void;
}

export function createLive(openMap: (opener: HTMLElement) => void): Live {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const timer = h("span", { class: "work-time", "aria-hidden": "true" }, "0:00");
  const status = h(
    "p",
    { class: "work-log", role: "log", "aria-label": "Estado de la investigación", "aria-live": "polite" },
    PENDING.reading,
  );
  const since = h("p", { class: "work-since", "aria-hidden": "true" });
  const notice = h("p", { class: "work-notice", role: "status" });
  const earlier = h("p", { class: "work-earlier", hidden: true });
  const steps = h("ol", { class: "work-steps", "aria-label": "Pasos hechos" });
  const mapBtn = h(
    "button",
    {
      type: "button",
      class: "pill outline",
      "aria-controls": "investigacion",
      "aria-expanded": "false",
    },
    "Ver el mapa",
  );
  mapBtn.addEventListener("click", () => openMap(mapBtn));

  const el = h(
    "div",
    { class: "live" },
    h(
      "section",
      { class: "working", "data-testid": "live-trail", "aria-label": "Investigación en curso" },
      h("p", { class: "work-head" }, h("span", { class: "label" }, "Investigando"), timer),
      status,
      since,
      notice,
      earlier,
      steps,
      h("div", { class: "work-actions" }, mapBtn),
    ),
    h(
      "div",
      { class: "skeleton", "aria-hidden": "true" },
      h("span", { class: "sk sk-head" }),
      h("span", { class: "sk sk-head short" }),
      h("span", { class: "sk" }),
      h("span", { class: "sk" }),
      h("span", { class: "sk short" }),
    ),
  );

  let startedAt = Date.now();
  let lastEvent = Date.now();
  let longShown = 0;
  let notarySeen = false;

  const tick = () => {
    const now = Date.now();
    const secs = Math.floor((now - startedAt) / 1000);
    timer.textContent = clock(secs * 1000);
    const idle = Math.floor((now - lastEvent) / 1000);
    since.textContent = idle >= QUIET_AFTER ? `Último paso hace ${idle} s` : "";
    el.classList.toggle("is-quiet", idle >= QUIET_AFTER);
    let shown = longShown;
    while (shown < LONG.length && secs >= (LONG[shown] as [number, string])[0]) shown++;
    if (shown !== longShown) {
      longShown = shown;
      notice.textContent = (LONG[shown - 1] as [number, string])[1];
    }
  };
  const interval = window.setInterval(tick, reduced ? 1000 : 500);
  /** One hairline across the card's top edge for each new step (style.css, .working.sweep). */
  const card = el.querySelector<HTMLElement>(".working");
  const sweep = () => {
    if (reduced || !card) return;
    card.classList.remove("sweep");
    void card.offsetWidth;
    card.classList.add("sweep");
  };

  /**
   * Changes the pending line only when it says something new, so it is announced once. "Decido el
   * siguiente paso…" comes between every two steps: it is shown but hidden from the log, so a screen
   * reader hears the real steps only.
   */
  const pending = (text: string) => {
    if (status.textContent === text) return;
    if (text === PENDING.thinking) status.replaceChildren(h("span", { "aria-hidden": "true" }, text));
    else status.textContent = text;
  };
  const trim = () => {
    const items = [...steps.children] as HTMLElement[];
    const hidden = Math.max(0, items.length - VISIBLE_STEPS);
    items.forEach((li, i) => {
      li.hidden = i < hidden;
    });
    earlier.hidden = hidden === 0;
    earlier.textContent = hidden === 1 ? "1 paso anterior" : `${hidden} pasos anteriores`;
  };
  const done = (text: string, warn = false) => {
    const li = h(
      "li",
      { class: `${warn ? "warn" : "done"}${reduced ? "" : " arrive"}` },
      h("span", { class: "dia", "aria-hidden": "true" }),
      h("span", { class: "step-text" }, text),
    );
    steps.append(li);
    if (!reduced) requestAnimationFrame(() => requestAnimationFrame(() => li.classList.remove("arrive")));
    trim();
  };

  return {
    el,
    begin(at) {
      const t = Date.parse(at);
      startedAt = Number.isNaN(t) ? Date.now() : Math.min(Date.now(), t);
      tick();
    },
    event(event) {
      lastEvent = Date.now();
      sweep();
      if (event.type === "notary") notarySeen = true;
      const next = statusFor(event, notarySeen);
      if (next.done) done(next.done.text, next.done.warn);
      if (next.pending) pending(next.pending);
      tick();
    },
    reset() {
      notarySeen = false;
      steps.replaceChildren();
      trim();
      pending("Retomo la investigación…");
    },
    destroy() {
      window.clearInterval(interval);
    },
  };
}
