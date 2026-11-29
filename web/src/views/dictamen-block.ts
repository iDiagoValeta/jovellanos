import { getDictamen, openStream } from "../api";
import { h } from "../dom";
import { tidy, VERDICT_LABEL, verdictOf } from "../format";
import { app } from "../shell/app";
import type { Graph, Status } from "../trace/graph";
import { buildGraph, obsId, refsThrough } from "../trace/graph";
import type { Dictamen, ProgressEvent, TraceNode } from "../types";
import type { Answer } from "./answer";
import { buildAnswer } from "./answer";
import { createInvestigation } from "./investigation";
import type { Live } from "./live";
import { createLive } from "./live";

/** Fallback for contexts where the async clipboard API is blocked (insecure origin, no permission). */
function legacyCopy(text: string): boolean {
  const field = h("textarea", { "aria-hidden": "true", readonly: true, class: "offscreen" });
  field.value = text;
  document.body.append(field);
  field.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  field.remove();
  return ok;
}

function copyButton(timers: number[]): HTMLElement {
  const status = h("span", { class: "visually-hidden", role: "status" });
  const button = h("button", { type: "button", class: "text-action" }, "Copiar enlace");
  let reset = 0;
  button.addEventListener("click", async () => {
    let ok = true;
    try {
      await navigator.clipboard.writeText(location.href);
    } catch {
      ok = legacyCopy(location.href);
    }
    button.textContent = ok ? "Enlace copiado" : "Copia la dirección de la barra del navegador";
    status.textContent = ok ? "Enlace copiado al portapapeles" : "No se pudo copiar el enlace";
    // A second click restarts the confirmation instead of having the first one cut it short.
    window.clearTimeout(reset);
    reset = window.setTimeout(() => {
      button.textContent = "Copiar enlace";
    }, 2500);
    timers.push(reset);
  });
  return h("span", { class: "copy" }, button, status);
}

export interface DictamenBlockOptions {
  id: string;
  /** Where the claim is written: the conversation's heading, or the line of a follow-up. */
  claimEl: HTMLElement;
  /** Element id prefix of the answer ("" for the first dictamen of the conversation). */
  prefix: string;
  /** The first dictamen: it names the page and a failure without a claim becomes the page heading. */
  primary: boolean;
  /** The conversation: a reader whose focus is in it (or nowhere) is following it. */
  conversation: HTMLElement;
  /** Polite status line for what arrives while the reader is elsewhere. */
  announce: HTMLElement;
  /** Called once when the dictamen is published (fresh or loaded) or fails. */
  settled?: (d: Dictamen | null) => void;
}

export interface DictamenBlock {
  /** The reply: the live trail, then the answer (or a failure). */
  el: HTMLElement;
  showFinal(d: Dictamen, fresh: boolean): void;
  /** Follows the run live; `claim` is shown until `started` arrives. */
  follow(claim?: string): void;
  fail(title: string, message: string, claim?: string, retry?: boolean): void;
  destroy(): void;
}

/**
 * One dictamen inside a conversation: live while the agent works and final once the notary has
 * signed off, with its own investigation map in the side panel.
 */
export function createDictamenBlock(o: DictamenBlockOptions): DictamenBlock {
  const timers: number[] = [];
  let closeStream: (() => void) | null = null;
  let alive = true;
  let settled = false;
  let reported = false;

  const nodes: TraceNode[] = [];
  const statuses = new Map<string, Status>();
  let dictamen: Dictamen | null = null;
  let graph: Graph | null = null;
  let answer: Answer | null = null;
  let live: Live | null = null;
  const reply = h("div", { class: "reply" });

  const report = (d: Dictamen | null) => {
    if (reported) return;
    reported = true;
    o.settled?.(d);
  };

  const investigation = createInvestigation((focus, g) => {
    answer?.mark(focus && g ? refsThrough(g, focus) : []);
  });
  const openMap = (opener: HTMLElement | null) => app.panel.open(investigation.content, opener);

  const redraw = () => {
    graph = buildGraph({ nodes, dictamen, statuses });
    investigation.update(graph, dictamen, !settled);
  };

  const fail = (title: string, message: string, claim?: string, retry = true) => {
    settled = true;
    live?.destroy();
    live = null;
    app.panel.setLive(false);
    const again = h("button", { type: "button", class: "pill outline" }, "Volver a intentarlo");
    again.addEventListener("click", () => {
      if (claim) app.composer.fill(claim);
    });
    if (claim) o.claimEl.textContent = tidy(claim);
    else if (o.primary) o.claimEl.closest(".msg")?.remove();
    const heading = claim || !o.primary ? "h2" : "h1";
    reply.replaceChildren(
      h(
        "section",
        // The first dictamen's failure takes the focus, which reads it; a later one is announced.
        { class: "failure", ...(o.primary ? {} : { role: "alert" }) },
        h(heading, { tabindex: "-1" }, title),
        h("p", null, message),
        h(
          "p",
          { class: "actions" },
          retry && claim ? again : null,
          o.primary ? h("a", { href: "/", "data-link": true, class: "text-action" }, "Ir al inicio") : null,
        ),
      ),
    );
    if (o.primary) reply.querySelector<HTMLElement>("h1, h2")?.focus({ preventScroll: true });
    report(null);
  };

  const showFinal = (d: Dictamen, fresh: boolean) => {
    settled = true;
    live?.destroy();
    live = null;
    app.panel.setLive(false);
    dictamen = d;
    if (o.primary) document.title = "Jovellanos";
    o.claimEl.textContent = tidy(d.claim);
    // The server's trail is the source of truth for the map: it also covers steps missed live.
    nodes.length = 0;
    for (const step of d.trail) nodes.push(...(step.nodes ?? []));
    redraw();
    answer = buildAnswer(d, {
      prefix: o.prefix,
      showOnMap: (ref) => {
        const target = graph?.nodes.find((n) => n.ref === ref)?.id;
        const wasOpen = app.panel.isOpen();
        openMap(document.activeElement as HTMLElement | null);
        // Wait for the slide-in, so the map has its size before it pans to the station.
        if (target) window.setTimeout(() => investigation.pick(target), wasOpen ? 0 : 340);
      },
      openMap,
      copyLink: copyButton(timers),
    });
    answer.el.classList.toggle("arrive", fresh);
    // Whether the reader was following the conversation, read before the live block (which may hold
    // focus, e.g. on the live card's "Ver el mapa") leaves the page.
    const active = document.activeElement;
    const following = !active || active === document.body || o.conversation.contains(active);
    reply.replaceChildren(answer.el);
    if (fresh) {
      // Move focus to the ruling only for a reader who was following the conversation; someone typing
      // the next message, or exploring the map, keeps their place. The verdict is still announced by
      // a status message (and, for the first dictamen, the page title).
      if (following) answer.focus();
      else
        o.announce.textContent = `Dictamen listo: ${VERDICT_LABEL[verdictOf(d.verdict)]}. ${tidy(d.headline)}`;
    }
    app.sidebar.record(d);
    // On a wide screen the first dictamen's map opens beside it, unless the reader closed the map.
    if (o.primary) app.panel.openBeside(investigation.content);
    report(d);
  };

  const follow = (initialClaim?: string) => {
    if (initialClaim) o.claimEl.textContent = tidy(initialClaim);
    else if (o.primary) o.claimEl.textContent = "Investigando la afirmación…";
    live = createLive(openMap);
    reply.replaceChildren(live.el);
    app.panel.setLive(true);
    redraw();
    // Wide screens watch the map grow beside the live card.
    if (o.primary) app.panel.openBeside(investigation.content);

    const onEvent = (event: ProgressEvent) => {
      if (!alive) return;
      live?.event(event);
      switch (event.type) {
        case "started":
          o.claimEl.textContent = tidy(event.claim);
          initialClaim = event.claim;
          live?.begin(event.at);
          break;
        case "trail":
          if (event.step.nodes && event.step.nodes.length > 0) {
            for (const n of event.step.nodes) if (!nodes.some((x) => x.id === n.id)) nodes.push(n);
            redraw();
          }
          break;
        case "notary": {
          // "EPA452434, 2026T3 = 10,18 ✓": mark that observation while the notary works.
          const m = /^([A-Za-z0-9_]+),\s*(\S+)\s*=/.exec(event.summary);
          if (m) {
            statuses.set(obsId(m[1] as string, m[2] as string), event.ok ? "ok" : "ko");
            redraw();
          }
          break;
        }
        case "final":
          showFinal(event.dictamen, true);
          break;
        case "error":
          fail("No se pudo completar el dictamen", event.message, initialClaim);
          break;
        default:
          break;
      }
    };

    closeStream = openStream(o.id, {
      event: onEvent,
      open: (first) => {
        if (!first) {
          // The server replays every event on reconnect: start the steps and the map again.
          nodes.length = 0;
          statuses.clear();
          live?.reset();
          redraw();
        }
      },
      lost: () => {
        if (settled) return;
        settled = true;
        getDictamen(o.id)
          .then((state) => {
            if (!alive) return;
            if (state.state === "done") showFinal(state.dictamen, true);
            else if (state.state === "failed")
              fail("No se pudo completar el dictamen", state.message, state.claim || initialClaim);
            else
              fail(
                "Se ha cortado la conexión",
                "No llegan noticias de la investigación. Recarga la página para retomarla desde el enlace.",
                initialClaim,
                false,
              );
          })
          .catch(() => {
            if (alive)
              fail(
                "Se ha cortado la conexión",
                "No hay conexión con el servidor. Comprueba tu red y recarga la página.",
                initialClaim,
                false,
              );
          });
      },
    });
  };

  return {
    el: reply,
    showFinal,
    follow,
    fail,
    destroy: () => {
      alive = false;
      closeStream?.();
      live?.destroy();
      investigation.destroy();
      app.panel.release(investigation.content);
      for (const t of timers) window.clearTimeout(t);
    },
  };
}
