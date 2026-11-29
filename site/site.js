// Jovellanos promo page. Loaded in <head> so a theme chosen earlier in this tab applies before the
// first paint. The choice lives in sessionStorage only (this tab, this visit): the page stores
// nothing that outlives it. Without JavaScript the page still works: CSS (:target) switches the
// screens, the links stay a row on phones and the theme follows the system.
(() => {
  const KEY = "jovellanos-theme";
  const root = document.documentElement;
  root.classList.add("js");
  const read = () => {
    try {
      return sessionStorage.getItem(KEY);
    } catch {
      return null;
    }
  };
  const saved = read();
  if (saved === "light" || saved === "dark") root.dataset.theme = saved;

  const current = () =>
    root.dataset.theme ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");

  function wireToggle() {
    const button = document.querySelector(".theme-toggle");
    if (!button) return;
    const label = button.querySelector(".visually-hidden");
    const paint = () => {
      const dark = current() === "dark";
      label.textContent = dark ? "Cambiar al tema claro" : "Cambiar al tema oscuro";
      button.title = dark ? "Tema claro" : "Tema oscuro";
    };
    button.addEventListener("click", () => {
      const next = current() === "dark" ? "light" : "dark";
      root.dataset.theme = next;
      try {
        sessionStorage.setItem(KEY, next);
      } catch {
        // Storage blocked: the choice lasts until the page is closed.
      }
      paint();
    });
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", paint);
    paint();
    button.hidden = false;
  }

  function wireCopy() {
    if (!navigator.clipboard) return;
    // The button sits in the corner of its path, beside the heading, so the commands keep the
    // block's full width; its hidden part says which block it copies.
    for (const pre of document.querySelectorAll(".path pre")) {
      const path = pre.closest(".path");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "copy";
      const word = document.createTextNode("Copiar");
      const what = document.createElement("span");
      what.className = "visually-hidden";
      what.textContent = ` (${path.querySelector("h2")?.textContent.trim() ?? ""})`;
      button.append(word, what);
      let timer;
      button.addEventListener("click", async () => {
        try {
          // Comments after "#" are explanations, not part of the command.
          const text = pre.textContent.replace(/[ \t]+#.*$/gm, "");
          await navigator.clipboard.writeText(text);
          word.textContent = "Copiado";
        } catch {
          word.textContent = "Selecciona y copia";
        }
        clearTimeout(timer);
        timer = setTimeout(() => {
          word.textContent = "Copiar";
        }, 2000);
      });
      path.append(button);
    }
  }

  // The demo video and its poster load the first time their screen is shown with the video in view
  // (a phone shows a capture instead), never with the page; a screen that is left pauses its video.
  function showMedia(screen) {
    for (const video of document.querySelectorAll("video")) {
      if (!screen.contains(video)) {
        video.pause();
        continue;
      }
      if (!video.dataset.poster || video.offsetParent === null) continue;
      video.poster = video.dataset.poster;
      delete video.dataset.poster;
      for (const source of video.querySelectorAll("source[data-src]")) {
        source.src = source.dataset.src;
        delete source.dataset.src;
      }
      video.load();
    }
  }

  // The screens. The browser switches them (fragment links and :target), keeps the history and
  // opens deep links; this marks the current link, moves focus to the new screen's title for
  // screen readers, and adds the arrow keys and the phone menu. The tab's title stays
  // "Jovellanos" on every screen.
  function wireScreens() {
    const screens = [...document.querySelectorAll(".screen")];
    if (screens.length === 0) return;
    const links = [...document.querySelectorAll(".nav-list a[href^='#']")];
    const nav = document.querySelector(".nav");
    const menu = document.querySelector(".menu-btn");
    const now = menu?.querySelector(".menu-now");

    const active = () => screens.find((s) => `#${s.id}` === location.hash) ?? screens[0];

    const closeMenu = () => {
      if (!nav.classList.contains("open")) return;
      nav.classList.remove("open");
      menu.setAttribute("aria-expanded", "false");
    };

    const paint = (moveFocus) => {
      const screen = active();
      const name = links.find((a) => a.hash === `#${screen.id}`)?.textContent.trim() ?? "";
      for (const a of links) {
        if (a.hash === `#${screen.id}`) a.setAttribute("aria-current", "page");
        else a.removeAttribute("aria-current");
      }
      if (now) now.textContent = name;
      closeMenu();
      showMedia(screen);
      if (moveFocus) {
        window.scrollTo(0, 0);
        screen.querySelector("h1")?.focus({ preventScroll: true });
      }
    };

    addEventListener("hashchange", () => paint(true));
    paint(false);

    // The skip link goes to the current screen, without changing it.
    document.querySelector(".skip")?.addEventListener("click", (event) => {
      event.preventDefault();
      active().querySelector("h1")?.focus();
    });

    // Left and right arrows walk the screens, as the pager links do. Never while typing, with a
    // modifier held, or inside the open menu.
    addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.defaultPrevented) return;
      if (event.target.closest?.("input, textarea, select, [contenteditable], [role=tablist], .nav.open"))
        return;
      const link = active().querySelector(event.key === "ArrowLeft" ? ".pager .prev" : ".pager .next");
      if (!link || (link.hash === "#inicio" && event.key === "ArrowRight")) return;
      event.preventDefault();
      location.hash = link.hash;
    });

    if (!menu) return;
    menu.hidden = false;
    menu.addEventListener("click", () => {
      const open = !nav.classList.contains("open");
      nav.classList.toggle("open", open);
      menu.setAttribute("aria-expanded", String(open));
      if (open) nav.querySelector("[aria-current]")?.focus();
    });
    // A tap on the current screen's link changes nothing in the history: just close the menu.
    for (const a of links) a.addEventListener("click", () => setTimeout(closeMenu));
    addEventListener("keydown", (event) => {
      if (event.key === "Escape" && nav.classList.contains("open")) {
        closeMenu();
        menu.focus();
      }
    });
    addEventListener("pointerdown", (event) => {
      if (!nav.contains(event.target)) closeMenu();
    });
    nav.addEventListener("focusout", (event) => {
      if (event.relatedTarget && !nav.contains(event.relatedTarget)) closeMenu();
    });
  }

  // On phones and short screens the install paths and the model choices become tabs, one at a
  // time, so each screen still fits. Elsewhere, and without JavaScript, they all show side by side.
  function wireTabs() {
    const tabbed = matchMedia("(max-width: 599px), (max-height: 500px)");
    const groups = [...document.querySelectorAll(".paths[data-tabs]")].map((paths, g) => {
      const panels = [...paths.querySelectorAll(":scope > .path")];
      const list = document.createElement("div");
      list.className = "tabs";
      list.setAttribute("role", "tablist");
      list.setAttribute("aria-label", paths.dataset.tabs);
      let current = 0;
      const tabs = panels.map((panel, i) => {
        panel.id = `paths-${g}-${i}`;
        const tab = document.createElement("button");
        tab.type = "button";
        tab.id = `${panel.id}-tab`;
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-controls", panel.id);
        tab.textContent = panel.dataset.tab;
        tab.addEventListener("click", () => select(i));
        list.append(tab);
        return tab;
      });
      const apply = () => {
        const on = tabbed.matches;
        list.hidden = !on;
        tabs.forEach((tab, i) => {
          tab.setAttribute("aria-selected", String(i === current));
          tab.tabIndex = i === current ? 0 : -1;
        });
        panels.forEach((panel, i) => {
          if (on) {
            panel.setAttribute("role", "tabpanel");
            panel.setAttribute("aria-labelledby", tabs[i].id);
          } else {
            panel.removeAttribute("role");
            panel.removeAttribute("aria-labelledby");
          }
          panel.hidden = on && i !== current;
        });
      };
      const select = (i) => {
        current = i;
        apply();
      };
      // The tablist's own keys: arrows, Home and End move between the tabs.
      list.addEventListener("keydown", (event) => {
        const last = tabs.length - 1;
        const to = {
          ArrowRight: current === last ? 0 : current + 1,
          ArrowLeft: current === 0 ? last : current - 1,
          Home: 0,
          End: last,
        }[event.key];
        if (to === undefined) return;
        event.preventDefault();
        select(to);
        tabs[to].focus();
      });
      paths.prepend(list);
      return apply;
    });
    const applyAll = () => {
      root.classList.toggle("tabbed", tabbed.matches);
      for (const apply of groups) apply();
    };
    tabbed.addEventListener("change", applyAll);
    applyAll();
  }

  // The engraving: its sway and rays wait while the tab is hidden, and under a mouse the figure
  // and its rays drift a few pixels apart with the pointer. Nothing of this with reduced motion.
  function wireArt() {
    const paint = () => root.classList.toggle("paused", document.hidden);
    document.addEventListener("visibilitychange", paint);
    paint();
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    const mouse = matchMedia("(hover: hover) and (pointer: fine)");
    const MAX = 4;
    let frame = 0;
    let x = 0;
    let y = 0;
    const apply = () => {
      frame = 0;
      root.style.setProperty("--par-x", `${x.toFixed(1)}px`);
      root.style.setProperty("--par-y", `${y.toFixed(1)}px`);
    };
    addEventListener(
      "pointermove",
      (event) => {
        if (still.matches || !mouse.matches || event.pointerType !== "mouse") return;
        x = (event.clientX / innerWidth - 0.5) * 2 * MAX;
        y = (event.clientY / innerHeight - 0.5) * 2 * MAX;
        if (!frame) frame = requestAnimationFrame(apply);
      },
      { passive: true },
    );
    still.addEventListener("change", () => {
      if (!still.matches) return;
      x = 0;
      y = 0;
      apply();
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    wireToggle();
    wireCopy();
    wireTabs();
    wireScreens();
    wireArt();
  });
})();
