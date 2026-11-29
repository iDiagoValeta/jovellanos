import { ApiError, getDictamen, openThread, postMessage } from "../api";
import { h } from "../dom";
import { tidy } from "../format";
import type { Mounted, View } from "../router";
import { app } from "../shell/app";
import type { Dictamen } from "../types";
import { createDictamenBlock } from "./dictamen-block";

/**
 * One dictamen, as an immutable record at `/d/:id`: the reader's claim and Jovellanos' reply, live
 * while the agent works. Continuing it (the composer, or "Continuar la conversación") starts a
 * conversation of this reader's own at `/c/:id`; the dictamen never changes, whoever has its link.
 */
export const dictamenView: View = (ctx, params) => {
  const id = params[0] as string;
  document.title = "Jovellanos";
  let alive = true;
  let dictamen: Dictamen | null = null;

  const claimEl = h("h1", { class: "claim", tabindex: "-1" });
  const announce = h("p", { class: "visually-hidden", role: "status" });
  const onward = h("section", { class: "continue", "aria-label": "Seguir con este tema", hidden: true });
  const el = h("div", { class: "convo" });

  /** This reader's conversation about the dictamen: the one they already started, or a new one. */
  const fork = async (): Promise<string> => {
    const mine = app.sidebar.threadOf(id);
    if (mine) return mine;
    const thread = await openThread(id);
    if (dictamen) app.sidebar.continued(dictamen, thread);
    return thread;
  };

  // Typing under a published dictamen continues it: the first message opens this reader's
  // conversation. While it is still being drafted there is nothing to continue: the box checks claims.
  const continueHere = () =>
    app.composer.setTarget({
      async send(text) {
        let thread = await fork();
        try {
          await postMessage(thread, text);
        } catch (err) {
          // A conversation this browser remembers but the server no longer has: start a new one.
          if (!(err instanceof ApiError && err.status === 404)) throw err;
          thread = await openThread(id);
          if (dictamen) app.sidebar.continued(dictamen, thread);
          await postMessage(thread, text);
        }
        if (!alive) return;
        app.go(`/c/${encodeURIComponent(thread)}`);
        // The reader was typing: the box keeps the focus, not the new page's heading.
        app.composer.focus();
      },
    });

  const showOnward = (d: Dictamen) => {
    dictamen = d;
    continueHere();
    const mine = app.sidebar.threadOf(id);
    const go = h(
      "button",
      { type: "button", class: "pill outline" },
      mine ? "Volver a tu conversación" : "Continuar la conversación",
    );
    const status = h("p", { class: "continue-error", role: "alert" });
    go.addEventListener("click", async () => {
      go.disabled = true;
      try {
        const thread = await fork();
        if (alive) app.go(`/c/${encodeURIComponent(thread)}`);
      } catch (err) {
        status.textContent =
          err instanceof ApiError ? err.message : "No se ha podido empezar la conversación.";
        go.disabled = false;
      }
    });
    onward.replaceChildren(
      h(
        "p",
        { class: "continue-note" },
        "¿Quieres seguir con este tema? Pregunta qué significa o pide otro dato: empiezas una conversación tuya, guardada en este equipo, y este dictamen no cambia.",
      ),
      h("p", { class: "actions" }, go),
      status,
    );
    onward.hidden = false;
  };

  const root = createDictamenBlock({
    id,
    claimEl,
    prefix: "",
    primary: true,
    conversation: el,
    announce,
    settled: (d) => {
      if (d) showOnward(d);
    },
  });
  el.append(
    h("div", { class: "msg user" }, h("p", { class: "visually-hidden" }, "Tu afirmación:"), claimEl),
    root.el,
    onward,
    announce,
  );

  const cached = app.sidebar.cached(id);
  if (ctx.claim) {
    claimEl.textContent = tidy(ctx.claim);
    root.follow(ctx.claim);
  } else if (cached) root.showFinal(cached, false);
  else {
    root.el.replaceChildren(
      h(
        "div",
        { class: "skeleton loading", role: "status", "aria-label": "Cargando el dictamen" },
        h("span", { class: "sk sk-head" }),
        h("span", { class: "sk" }),
        h("span", { class: "sk short" }),
      ),
    );
    void (async () => {
      try {
        const state = await getDictamen(id);
        if (!alive) return;
        if (state.state === "done") root.showFinal(state.dictamen, false);
        else if (state.state === "failed")
          root.fail("Esa verificación no terminó", state.message, state.claim || undefined);
        else if (state.state === "missing")
          root.fail(
            "Ese dictamen no existe",
            "El enlace es incorrecto o el dictamen ya no está disponible.",
            undefined,
            false,
          );
        else root.follow();
      } catch (err) {
        if (!alive) return;
        root.fail(
          "No se pudo abrir el dictamen",
          err instanceof ApiError && err.status === 0
            ? "No hay conexión con el servidor. Comprueba tu red y recarga la página."
            : "El servidor no responde como debería. Prueba de nuevo en unos segundos.",
          undefined,
          false,
        );
      }
    })();
  }

  const mounted: Mounted = {
    el,
    focus: () => (el.querySelector<HTMLElement>("h1") ?? claimEl).focus({ preventScroll: true }),
    destroy: () => {
      alive = false;
      root.destroy();
      app.composer.setTarget(null);
    },
  };
  return mounted;
};
