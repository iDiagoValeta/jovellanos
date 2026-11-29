import { h, svg } from "../dom";
import { localStore } from "../local-store";

const MAP_KEY = "jovellanos-map";
/** From this width the map opens by itself beside an answer, unless the reader closed it. */
const WIDE = "(min-width: 1600px)";

const ICON_CLOSE = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>`;

export interface PanelContent {
  body: HTMLElement;
  /** Esc inside the panel: return true when the content handled it (e.g. it closed a station's details). */
  escape?(): boolean;
  /** Called after the slide-in, when the panel has its final size. */
  shown?(): void;
}

export interface Panel {
  el: HTMLElement;
  open(content: PanelContent, opener?: HTMLElement | null): void;
  /**
   * Opens beside an answer on wide screens (1600 px and up) without taking the focus, unless the
   * reader closed the map before: that choice is remembered.
   */
  openBeside(content: PanelContent): void;
  close(): void;
  isOpen(): boolean;
  /** Live badge in the header while the agent is still working. */
  setLive(on: boolean): void;
  escape(): boolean;
  /** Clears the content when its view goes away. */
  release(content: PanelContent): void;
}

/**
 * The right side panel that holds the investigation map: a column beside the conversation on wide
 * screens, a full-screen sheet on phones. Beside the conversation it is a labelled region, not a
 * modal; as a sheet the shell makes everything behind it inert. Esc closes it. `onChange` reports
 * opening and closing, so the shell can make room.
 */
/** Scrolls whatever scrolls `el` (the conversation column on desktop, the page on phones) by the
 * distance `el` moved, so it shows where it was before a reflow. */
function keepInPlace(el: HTMLElement, top: number): void {
  const moved = el.getBoundingClientRect().top - top;
  if (Math.abs(moved) < 1) return;
  let scroller: HTMLElement | null = el.parentElement;
  while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY))
    scroller = scroller.parentElement;
  (scroller ?? document.scrollingElement ?? document.documentElement).scrollBy({
    top: moved,
    behavior: "instant",
  });
}

export function createPanel(onChange: (open: boolean) => void): Panel {
  const live = h(
    "span",
    { class: "live-badge", hidden: true },
    h("span", { class: "glow-dot" }),
    "En directo",
  );
  const closeBtn = h(
    "button",
    { type: "button", class: "icon-btn", "aria-label": "Cerrar el mapa", title: "Cerrar" },
    svg(ICON_CLOSE),
  );
  const slot = h("div", { class: "panel-body" });
  const el = h(
    "aside",
    { class: "panel", id: "investigacion", "aria-labelledby": "panel-title", tabindex: "-1" },
    h(
      "header",
      { class: "panel-head" },
      h("h2", { id: "panel-title", class: "label" }, "Mapa"),
      live,
      closeBtn,
    ),
    slot,
  );

  let content: PanelContent | null = null;
  let opener: HTMLElement | null = null;
  const store = localStore();

  const show = (next: PanelContent, from: HTMLElement | null, focus: boolean) => {
    if (content !== next) {
      content = next;
      slot.replaceChildren(next.body);
    }
    opener = from;
    const was = document.documentElement.classList.contains("panel-open");
    // Opening the panel narrows the conversation (and may fold the history), which reflows it: the
    // evidence column can drop under the reasoning. Keep what the reader clicked ("Ver el mapa", a
    // source's "Ver en el mapa") where it was, so the reading place does not jump away.
    const anchor = from?.isConnected && !el.contains(from) ? from : null;
    const before = anchor?.getBoundingClientRect().top;
    document.documentElement.classList.add("panel-open");
    if (!was) onChange(true);
    if (anchor && before !== undefined && !was) keepInPlace(anchor, before);
    for (const b of document.querySelectorAll('[aria-controls="investigacion"]'))
      b.setAttribute("aria-expanded", "true");
    if (focus) el.focus({ preventScroll: true });
    // Without a transition (already open, reduced motion) there is no transitionend.
    requestAnimationFrame(() => {
      if (was || window.matchMedia("(prefers-reduced-motion: reduce)").matches) next.shown?.();
    });
    window.setTimeout(() => next.shown?.(), 340);
  };

  const close = () => {
    if (!document.documentElement.classList.contains("panel-open")) return;
    document.documentElement.classList.remove("panel-open");
    onChange(false);
    for (const b of document.querySelectorAll('[aria-controls="investigacion"]'))
      b.setAttribute("aria-expanded", "false");
    // A map that opened by itself has no opener: focus goes back to the page's own way to open it.
    const back =
      opener ??
      [...document.querySelectorAll<HTMLElement>('[aria-controls="investigacion"]')].find(
        (b) => !el.contains(b) && b.offsetParent !== null,
      ) ??
      null;
    opener = null;
    // As a phone sheet the opener is inert until the shell's observer frees it, in a microtask the
    // class change queued: focus after it.
    if (back?.isConnected && el.contains(document.activeElement))
      queueMicrotask(() => back.focus({ preventScroll: true }));
  };
  /** The reader closed the map: on wide screens it stays closed beside the next answers too. */
  const closeByReader = () => {
    if (document.documentElement.classList.contains("panel-open")) store.setPref(MAP_KEY, "closed");
    close();
  };
  closeBtn.addEventListener("click", closeByReader);

  // The slide-in is a CSS transition on the grid column; content measures itself once it ends.
  el.addEventListener("transitionend", (e) => {
    if (e.target === el && document.documentElement.classList.contains("panel-open")) content?.shown?.();
  });

  return {
    el,
    open(next, from) {
      store.setPref(MAP_KEY, "open");
      show(next, from ?? (document.activeElement as HTMLElement | null), true);
    },
    openBeside(next) {
      if (!window.matchMedia(WIDE).matches || store.getPref(MAP_KEY) === "closed") return;
      if (content === next && document.documentElement.classList.contains("panel-open")) return;
      show(next, null, false);
    },
    close,
    isOpen: () => document.documentElement.classList.contains("panel-open"),
    setLive(on) {
      live.hidden = !on;
    },
    escape() {
      if (!document.documentElement.classList.contains("panel-open")) return false;
      if (content?.escape?.()) return true;
      closeByReader();
      return true;
    },
    release(c) {
      if (content !== c) return;
      close();
      content = null;
      slot.replaceChildren();
      live.hidden = true;
    },
  };
}
