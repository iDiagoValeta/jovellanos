import "./fonts.css";
import "./style.css";
import { submitClaim } from "./api";
import { h } from "./dom";
import type { View } from "./router";
import { startRouter } from "./router";
import { app } from "./shell/app";
import { createComposer } from "./shell/composer";
import { noticeElement } from "./shell/notice";
import { createPanel } from "./shell/panel";
import { createSidebar } from "./shell/sidebar";
import { initTheme } from "./theme";
import { avisoView } from "./views/aviso";
import { dictamenView } from "./views/dictamen";
import { homeView } from "./views/home";
import { threadView } from "./views/thread";

initTheme();

// Layout, ChatGPT-like: history on the left, the conversation in the middle with the composer docked
// under it, and the investigation map in a panel on the right that opens on demand.
const outlet = h("main", { id: "contenido", class: "convo-main" });
const dock = h("div", { class: "dock" });
app.sidebar = createSidebar(() => app.composer.focus());
// The history folds to its rail where the conversation would be squeezed: on laptops (900 to
// 1199 px) by default, and below 1680 px while the map is open (272 + 600 + the map need about
// 1550 px plus margins). It comes back when the room does.
const ROOMY = window.matchMedia("(min-width: 1680px)");
const LAPTOP = window.matchMedia("(min-width: 900px) and (max-width: 1199px)");
const fit = () => app.sidebar.squeeze(LAPTOP.matches || (app.panel.isOpen() && !ROOMY.matches));
app.panel = createPanel(fit);
ROOMY.addEventListener("change", fit);
LAPTOP.addEventListener("change", fit);
fit();
app.composer = createComposer(async (claim) => {
  const id = await submitClaim(claim);
  app.sidebar.addPending(id, claim);
  app.go(`/d/${encodeURIComponent(id)}`, { claim });
});

const skip = h("a", { href: "#contenido", class: "skip" }, "Saltar al contenido");
const notice = noticeElement(() => app.composer.focus());
const center = h("div", { class: "center" }, app.sidebar.bar, outlet, dock);
// The storage notice comes right after the skip link, so a keyboard reaches it first.
document.body.append(skip, notice, h("div", { class: "app" }, app.sidebar.el, center, app.panel.el));

// On phones the history drawer and the map sheet are modal: whatever lies behind them is inert (no
// focus, no screen reader) and the page underneath does not scroll (see .modal-open in style.css).
const PHONE = window.matchMedia("(max-width: 899px)");
const syncModal = () => {
  const root = document.documentElement.classList;
  const drawer = PHONE.matches && root.contains("drawer-open");
  const sheet = PHONE.matches && root.contains("panel-open") && !drawer;
  center.inert = drawer || sheet;
  skip.inert = drawer || sheet;
  notice.inert = drawer || sheet;
  app.panel.el.inert = drawer;
  app.sidebar.el.inert = sheet;
  root.toggle("modal-open", drawer || sheet);
};
new MutationObserver(syncModal).observe(document.documentElement, {
  attributes: true,
  attributeFilter: ["class"],
});
PHONE.addEventListener("change", syncModal);

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  if (app.sidebar.drawerOpen()) app.sidebar.closeDrawer(true);
  else app.panel.escape();
});

// It sets the page title too, like every view, so it never keeps the previous page's.
const notFound: View = () => {
  document.title = "Jovellanos";
  return {
    el: h(
      "section",
      { class: "failure" },
      h("h1", { tabindex: "-1" }, "Esta página no existe"),
      h("p", null, "Comprueba la dirección o empieza una verificación nueva."),
      h(
        "p",
        { class: "actions" },
        h("a", { href: "/", "data-link": true, class: "text-action" }, "Ir al inicio"),
      ),
    ),
    focus: () => document.querySelector<HTMLElement>("main h1")?.focus({ preventScroll: true }),
  };
};

app.go = startRouter(
  outlet,
  [
    { pattern: /^\/$/, view: homeView },
    { pattern: /^\/d\/([^/]+)\/?$/, view: dictamenView },
    { pattern: /^\/c\/([^/]+)\/?$/, view: threadView },
    { pattern: /^\/aviso\/?$/, view: avisoView },
  ],
  notFound,
  (mounted, path) => {
    const empty = mounted.composerSlot !== undefined;
    document.documentElement.classList.toggle("is-empty", empty);
    // The notice page is read, not answered: no composer docked over it.
    document.documentElement.classList.toggle("is-aviso", /^\/aviso\/?$/.test(path));
    (mounted.composerSlot ?? dock).append(app.composer.el);
    app.sidebar.setCurrent(path);
  },
);
