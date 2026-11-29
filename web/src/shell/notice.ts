import { h } from "../dom";
import { localStore, type StorageChoice } from "../local-store";

/**
 * The storage notice: a quiet strip at the very top of the page on a first visit, never a modal,
 * and first in the focus order after the skip link. Two equally weighted answers; the answer is
 * always kept (so it is not asked again) and can be changed later from "Privacidad".
 */
let strip: HTMLElement | null = null;
let current: HTMLElement | null = null;
let firstButton: HTMLButtonElement | null = null;

const NOW: Record<StorageChoice, string> = {
  local: "Ahora guardas tu historial en este navegador.",
  none: "Ahora tu historial no se guarda.",
};

/** The strip's height, for layouts that fit under it (the home page's engraving). */
function trackHeight(el: HTMLElement): void {
  const root = document.documentElement.style;
  const set = () => root.setProperty("--notice-h", el.hidden ? "0px" : `${Math.ceil(el.offsetHeight)}px`);
  new ResizeObserver(set).observe(el);
  new MutationObserver(set).observe(el, { attributes: true, attributeFilter: ["hidden"] });
  set();
}

export function noticeElement(onDone: () => void): HTMLElement {
  const store = localStore();
  const keep = h("button", { type: "button", class: "pill outline choice" }, "Guardar historial");
  const skip = h("button", { type: "button", class: "pill outline choice" }, "No guardar");
  current = h("p", { class: "notice-now" });
  firstButton = keep;
  const choose = (choice: StorageChoice) => {
    const hadFocus = strip?.contains(document.activeElement) ?? false;
    store.setChoice(choice);
    if (strip) strip.hidden = true;
    if (hadFocus) onDone();
  };
  keep.addEventListener("click", () => choose("local"));
  skip.addEventListener("click", () => choose("none"));
  strip = h(
    "section",
    { class: "notice", "aria-labelledby": "notice-t" },
    h("h2", { id: "notice-t", class: "label" }, "Privacidad"),
    // Two wordings of the same notice: the full one, and two short lines for a phone, so the first
    // visit there is not half a screen of notice. Only one is displayed at a time.
    h(
      "p",
      { class: "notice-text notice-long" },
      "Sin cookies ni analítica. ¿Guardamos tu historial en este navegador? Tu respuesta y el tema se recuerdan aquí igualmente. Lo que escribes se envía al modelo de IA que redacta los dictámenes (DeepSeek, en China, salvo que hayas configurado otro). ",
      h("a", { href: "/aviso", "data-link": true, class: "text-action" }, "Más en el aviso"),
    ),
    h(
      "p",
      { class: "notice-text notice-short" },
      "Sin cookies. Lo que escribes va al modelo de IA (DeepSeek, en China, salvo que hayas configurado otro). ¿Guardamos tu historial aquí? ",
      h("a", { href: "/aviso", "data-link": true, class: "text-action" }, "Aviso"),
    ),
    current,
    h("div", { class: "notice-actions" }, keep, skip),
  );
  strip.hidden = store.choice() !== null;
  trackHeight(strip);
  return strip;
}

/** Reopens the notice (from "Privacidad"), saying what is chosen now. */
export function openNotice(): void {
  if (!strip) return;
  const choice = localStore().choice();
  if (current) current.textContent = choice ? NOW[choice] : "";
  strip.hidden = false;
  strip.scrollIntoView({ block: "nearest" });
  firstButton?.focus({ preventScroll: true });
}
