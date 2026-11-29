import { getDictamen } from "../api";
import { h, svg } from "../dom";
import { dayLabel, tidy, VERDICT_LABEL, verdictOf } from "../format";
import { localStore } from "../local-store";
import { themeToggle } from "../theme";
import type { Dictamen } from "../types";
import { openNotice } from "./notice";

const COLLAPSE_KEY = "jovellanos-sidebar";

const ICON_SIDE = `<svg class="icon-rail" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M9.5 4.5v15"/></svg>`;
// In the phone drawer the same button closes it, so it shows a cross there instead of the rail.
const ICON_CLOSE = `<svg class="icon-close" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>`;
const ICON_NEW = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`;
const ICON_MENU = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h10"/></svg>`;

export interface Sidebar {
  el: HTMLElement;
  /** Bar shown on phones only: menu, wordmark and a new-verification button. */
  bar: HTMLElement;
  /** Dictámenes already fetched in this visit, so opening one again needs no request. */
  cached(id: string): Dictamen | undefined;
  /** A finished dictamen: kept for this visit, and its verdict filled in if it is in the history. */
  record(d: Dictamen): void;
  /** A claim this reader just sent: it goes on top of their own history. */
  addPending(id: string, claim: string): void;
  /** This reader continued dictamen `d` in conversation `thread`: the history entry opens it now. */
  continued(d: Dictamen, thread: string): void;
  /** The conversation this reader started from a dictamen, if any. */
  threadOf(id: string): string | undefined;
  setCurrent(path: string): void;
  drawerOpen(): boolean;
  closeDrawer(restoreFocus?: boolean): void;
  /** Folds to the rail while the map panel needs the room, and unfolds afterwards if it was open. */
  squeeze(on: boolean): void;
}

function entry(
  id: string,
  claim: string,
  verdict: ReturnType<typeof verdictOf> | null,
  thread?: string,
): HTMLElement {
  // A dictamen this reader went on to discuss opens its conversation.
  const href = thread ? `/c/${encodeURIComponent(thread)}` : `/d/${encodeURIComponent(id)}`;
  return h(
    "li",
    null,
    h(
      "a",
      { href, "data-link": true, class: "hist-item", "data-id": id },
      h("span", { class: "hist-claim" }, tidy(claim)),
      verdict
        ? h(
            "span",
            { class: `hist-verdict v-${verdict}` },
            h("span", { class: "dia", "aria-hidden": "true" }),
            h("span", { class: "visually-hidden" }, "Veredicto: "),
            VERDICT_LABEL[verdict],
          )
        : h(
            "span",
            { class: "hist-verdict running" },
            h("span", { class: "dia", "aria-hidden": "true" }),
            "En curso",
          ),
    ),
  );
}

export function createSidebar(onNew: () => void): Sidebar {
  const store = localStore();
  const byId = new Map<string, Dictamen>();
  let current = "";

  const list = h("div", { class: "hist-groups" });
  const note = h("p", { class: "hist-note", role: "status" });
  const clear = h("button", { type: "button", class: "text-action hist-clear" }, "Borrar mi historial");
  // One click empties up to 100 entries, so it can be undone for a few seconds.
  let undoTimer = 0;
  clear.addEventListener("click", () => {
    const before = store.history();
    store.clearHistory();
    const undo = h("button", { type: "button", class: "text-action" }, "Deshacer");
    undo.addEventListener("click", () => {
      window.clearTimeout(undoTimer);
      note.textContent = "";
      // Claims sent since the clearing stay, on top of the history that comes back.
      const since = store.history();
      const ids = new Set(since.map((e) => e.id));
      store.restore([...since, ...before.filter((e) => !ids.has(e.id))]);
      clear.focus({ preventScroll: true });
    });
    note.replaceChildren("Historial borrado. ", undo);
    undo.focus({ preventScroll: true });
    window.clearTimeout(undoTimer);
    undoTimer = window.setTimeout(() => {
      if (note.contains(undo)) note.textContent = "Historial borrado.";
    }, 8000);
  });
  const nav = h(
    "nav",
    { class: "hist", "aria-labelledby": "hist-title" },
    h("p", { id: "hist-title", class: "label" }, "Historial"),
    list,
    note,
    clear,
  );

  const collapse = h(
    "button",
    {
      type: "button",
      class: "icon-btn side-collapse",
      "aria-controls": "sidebar",
      "aria-expanded": "true",
      "aria-label": "Historial",
    },
    svg(ICON_SIDE),
    svg(ICON_CLOSE),
  );
  const newBtn = h(
    "a",
    { href: "/", "data-link": true, class: "pill new-check" },
    svg(ICON_NEW),
    h("span", { class: "new-text" }, "Nueva verificación"),
  );
  // From the phone drawer the box is inert until the drawer has closed: focus it after that.
  newBtn.addEventListener("click", () => {
    closeDrawer();
    window.setTimeout(onNew, 0);
  });
  const privacy = h("button", { type: "button", class: "text-action" }, "Privacidad");
  privacy.addEventListener("click", () => {
    closeDrawer();
    openNotice();
  });

  const el = h(
    "aside",
    { class: "sidebar", id: "sidebar", "aria-label": "Historial de verificaciones" },
    h(
      "div",
      { class: "side-head" },
      h(
        "a",
        { href: "/", "data-link": true, class: "wordmark", "aria-label": "Jovellanos, ir al inicio" },
        h("span", { class: "dia", "aria-hidden": "true" }),
        h("span", { class: "wordmark-text" }, "Jovellanos"),
      ),
      collapse,
    ),
    newBtn,
    nav,
    h(
      "div",
      { class: "side-foot" },
      h(
        "div",
        { class: "side-about" },
        h("p", null, "Verificador independiente, sin relación con el INE."),
        h(
          "p",
          { class: "side-links" },
          h("a", { href: "/aviso", "data-link": true, class: "text-action" }, "Aviso"),
          privacy,
        ),
      ),
      themeToggle(),
    ),
  );

  // Desktop: collapse to a rail. The reader's choice is remembered; a squeeze (below) is not.
  let squeezed = false;
  const setCollapsed = (on: boolean, remember = true) => {
    document.documentElement.classList.toggle("side-collapsed", on);
    // The name stays "Historial" and aria-expanded says the state; the tooltip says the action.
    collapse.setAttribute("aria-expanded", String(!on));
    collapse.title = on ? "Mostrar historial" : "Ocultar historial";
    if (!remember) return;
    squeezed = false;
    store.setPref(COLLAPSE_KEY, on ? "1" : "0");
  };
  // Applied, not re-written: only a click by the reader stores the preference.
  setCollapsed(store.getPref(COLLAPSE_KEY) === "1", false);
  collapse.addEventListener("click", () => {
    if (phone()) closeDrawer(true);
    else setCollapsed(!document.documentElement.classList.contains("side-collapsed"));
  });

  // Phones: a drawer over the conversation.
  const phone = () => window.matchMedia("(max-width: 899px)").matches;
  const menu = h(
    "button",
    {
      type: "button",
      class: "icon-btn",
      "aria-controls": "sidebar",
      "aria-expanded": "false",
      "aria-label": "Abrir historial",
    },
    svg(ICON_MENU),
  );
  const newIcon = h(
    "a",
    { href: "/", "data-link": true, class: "icon-btn", "aria-label": "Nueva verificación" },
    svg(ICON_NEW),
  );
  newIcon.addEventListener("click", () => onNew());
  const bar = h(
    "header",
    { class: "phone-bar" },
    menu,
    h(
      "a",
      { href: "/", "data-link": true, class: "wordmark", "aria-label": "Jovellanos, ir al inicio" },
      h("span", { class: "dia", "aria-hidden": "true" }),
      h("span", { class: "wordmark-text" }, "Jovellanos"),
    ),
    newIcon,
  );
  const scrim = h("div", { class: "scrim", "aria-hidden": "true" });
  document.body.append(scrim);
  const openDrawer = () => {
    document.documentElement.classList.add("drawer-open");
    menu.setAttribute("aria-expanded", "true");
    // In the drawer the history is shown in full, whatever the rail setting: the cross collapses it.
    collapse.setAttribute("aria-expanded", "true");
    collapse.title = "Cerrar historial";
    el.querySelector<HTMLElement>("a, button")?.focus({ preventScroll: true });
  };
  const closeDrawer = (restoreFocus = false) => {
    if (!document.documentElement.classList.contains("drawer-open")) return;
    document.documentElement.classList.remove("drawer-open");
    menu.setAttribute("aria-expanded", "false");
    // The opener is inert until the shell's observer (a microtask queued by the class change) frees
    // it; focusing in a later microtask lands after that, instead of on <body>.
    if (restoreFocus) queueMicrotask(() => menu.focus({ preventScroll: true }));
  };
  menu.addEventListener("click", openDrawer);
  // Grown to a desktop width, there is no drawer: it must not reopen when the window narrows again.
  window.matchMedia("(max-width: 899px)").addEventListener("change", (e) => {
    if (!e.matches) closeDrawer();
  });
  scrim.addEventListener("click", () => closeDrawer(true));

  // The history is this browser's own: the claims sent from here, newest first.
  const paint = () => {
    const items = store.history();
    const groups = new Map<string, HTMLElement>();
    const now = new Date();
    list.replaceChildren();
    for (const it of items) {
      const label = dayLabel(new Date(it.at), now);
      let ul = groups.get(label);
      if (!ul) {
        ul = h("ul", { class: "hist-list", "aria-label": label });
        groups.set(label, ul);
        list.append(h("div", { class: "hist-group" }, h("p", { class: "hist-day" }, label), ul));
      }
      ul.append(entry(it.id, it.claim, it.verdict, it.thread));
    }
    // The undo offer of a clearing stays for its few seconds, even if a claim arrives meanwhile.
    if (items.length > 0 && !note.querySelector("button")) note.textContent = "";
    else if (!note.textContent) note.textContent = "Nada todavía. Lo que compruebes aparecerá aquí.";
    clear.hidden = items.length === 0;
    mark();
  };

  const mark = () => {
    for (const a of list.querySelectorAll<HTMLAnchorElement>(".hist-item")) {
      const on = a.pathname === current;
      a.classList.toggle("current", on);
      if (on) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    }
  };

  store.subscribe(paint);
  paint();
  // Claims left running in an earlier visit: ask once whether they have finished since.
  for (const e of store
    .history()
    .filter((x) => x.verdict === null)
    .slice(0, 5)) {
    getDictamen(e.id)
      .then((state) => {
        if (state.state === "done") store.settle(e.id, verdictOf(state.dictamen.verdict));
      })
      .catch(() => {
        /* offline: the entry stays "en curso" until it is opened */
      });
  }

  return {
    el,
    bar,
    cached: (id) => byId.get(id),
    record(d) {
      byId.set(d.id, d);
      store.settle(d.id, verdictOf(d.verdict), d.claim);
    },
    addPending(id, claim) {
      store.add({ id, claim, verdict: null, at: new Date().toISOString() });
    },
    continued(d, thread) {
      store.continueIn({
        id: d.id,
        claim: d.claim,
        verdict: verdictOf(d.verdict),
        at: new Date().toISOString(),
        thread,
      });
    },
    threadOf: (id) => store.threadOf(id),
    setCurrent(path) {
      current = path;
      mark();
      closeDrawer();
    },
    drawerOpen: () => document.documentElement.classList.contains("drawer-open"),
    closeDrawer,
    squeeze(on) {
      const collapsed = document.documentElement.classList.contains("side-collapsed");
      if (on && !collapsed) {
        setCollapsed(true, false);
        squeezed = true;
      } else if (!on && squeezed) {
        setCollapsed(false, false);
        squeezed = false;
      }
    },
  };
}
