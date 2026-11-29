import { h, svg } from "./dom";
import { localStore } from "./local-store";

const KEY = "jovellanos-theme";
type Theme = "light" | "dark";

const SUN = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8"/></svg>`;
const MOON = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z"/></svg>`;

function stored(): Theme | null {
  const v = localStore().getPref(KEY);
  return v === "light" || v === "dark" ? v : null;
}

const systemDark = () => window.matchMedia("(prefers-color-scheme: dark)").matches;
const current = (): Theme =>
  (document.documentElement.dataset.theme as Theme | undefined) ?? (systemDark() ? "dark" : "light");

export function initTheme(): void {
  const saved = stored();
  if (saved) document.documentElement.dataset.theme = saved;
}

/** Manual light/dark toggle. The choice overrides the system preference, remembered with consent. */
export function themeToggle(): HTMLButtonElement {
  const button = h("button", { type: "button", class: "theme-toggle" });
  const paint = () => {
    const dark = current() === "dark";
    button.replaceChildren(svg(dark ? SUN : MOON));
    button.setAttribute("aria-label", dark ? "Cambiar al tema claro" : "Cambiar al tema oscuro");
    button.title = dark ? "Tema claro" : "Tema oscuro";
  };
  button.addEventListener("click", () => {
    const next: Theme = current() === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    // Kept in this browser only if the reader allowed it; otherwise it lasts for this visit.
    localStore().setPref(KEY, next);
    paint();
  });
  paint();
  return button;
}
