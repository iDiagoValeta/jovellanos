import { ApiError, getThread, postMessage } from "../api";
import { h } from "../dom";
import type { Mounted, View } from "../router";
import { app } from "../shell/app";
import type { ThreadView } from "../types";
import { createDictamenBlock } from "./dictamen-block";
import { createTurnBlock, type TurnBlock } from "./turn";

/**
 * A conversation at `/c/:id`: the dictamen it continues, then the follow-ups, each answered by
 * reasoning over the figures already verified or by a new dictamen. The composer under it sends to
 * this conversation. Conversations live on the machine that runs Jovellanos; anyone who can open
 * this address there can read and continue it.
 */
export const threadView: View = (_ctx, params) => {
  const id = params[0] as string;
  document.title = "Jovellanos";
  let alive = true;
  let seq = 0;

  const claimEl = h("h1", { class: "claim", tabindex: "-1" });
  const announce = h("p", { class: "visually-hidden", role: "status" });
  const turnsEl = h("div", { class: "turns" });
  const origin = h("p", { class: "thread-origin", hidden: true });
  const el = h("div", { class: "convo" });
  let rootId = "";
  const root = () => rootBlock;
  let rootBlock = createDictamenBlock({
    id: "",
    claimEl,
    prefix: "",
    primary: true,
    conversation: el,
    announce,
  });
  el.append(
    origin,
    h("div", { class: "msg user" }, h("p", { class: "visually-hidden" }, "Tu afirmación:"), claimEl),
    rootBlock.el,
    turnsEl,
    announce,
  );

  const turns: TurnBlock[] = [];
  const addTurn = (question: string) => {
    seq += 1;
    const block = createTurnBlock({
      threadId: id,
      question,
      prefix: `t${seq}-`,
      conversation: el,
      announce,
      settled: (turn) => {
        if (turn && turn.intent !== "verify" && !el.contains(document.activeElement))
          announce.textContent = "Respuesta lista.";
      },
    });
    turnsEl.append(block.el);
    turns.push(block);
    return block;
  };

  app.composer.setTarget({
    async send(text) {
      const turnId = await postMessage(id, text);
      if (!alive) return;
      const block = addTurn(text);
      block.follow(turnId);
      const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      block.el.scrollIntoView({ block: "start", behavior: smooth ? "smooth" : "auto" });
    },
  });

  const show = (thread: ThreadView) => {
    rootId = thread.dictamenId;
    // The block needs the dictamen's id for its map and links: rebuild it with the real one.
    const fresh = createDictamenBlock({
      id: rootId,
      claimEl,
      prefix: "",
      primary: true,
      conversation: el,
      announce,
    });
    root().el.replaceWith(fresh.el);
    root().destroy();
    rootBlock = fresh;
    rootBlock.showFinal(thread.root, false);
    origin.replaceChildren(
      "Conversación sobre un dictamen. ",
      h(
        "a",
        { href: `/d/${encodeURIComponent(rootId)}`, "data-link": true, class: "text-action" },
        "Ver solo el dictamen",
      ),
    );
    origin.hidden = false;
    for (const t of thread.turns) addTurn(t.question).show(t, false);
    if (thread.pending) addTurn(thread.pending.question).follow(thread.pending.id);
  };

  rootBlock.el.replaceChildren(
    h(
      "div",
      { class: "skeleton loading", role: "status", "aria-label": "Cargando la conversación" },
      h("span", { class: "sk sk-head" }),
      h("span", { class: "sk" }),
      h("span", { class: "sk short" }),
    ),
  );
  void (async () => {
    try {
      const state = await getThread(id);
      if (!alive) return;
      if (state.state === "done") show(state.thread);
      else
        root().fail(
          "Esa conversación no existe",
          "El enlace es incorrecto o la conversación no está en este equipo.",
          undefined,
          false,
        );
    } catch (err) {
      if (!alive) return;
      root().fail(
        "No se pudo abrir la conversación",
        err instanceof ApiError && err.status === 0
          ? "No hay conexión con el servidor. Comprueba tu red y recarga la página."
          : "El servidor no responde como debería. Prueba de nuevo en unos segundos.",
        undefined,
        false,
      );
    }
  })();

  const mounted: Mounted = {
    el,
    focus: () => (el.querySelector<HTMLElement>("h1") ?? claimEl).focus({ preventScroll: true }),
    destroy: () => {
      alive = false;
      root().destroy();
      for (const t of turns) t.destroy();
      app.composer.setTarget(null);
    },
  };
  return mounted;
};
