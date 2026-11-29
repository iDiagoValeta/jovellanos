export interface RouteContext {
  /** Navigates without a page reload. `claim` hands the submitted text to the next view. */
  go(path: string, options?: { claim?: string; replace?: boolean }): void;
  /** Claim text handed over by the composer, so the conversation can show it before `started` arrives. */
  claim?: string;
}

export interface Mounted {
  el: HTMLElement;
  /** Where keyboard focus should land after navigation. */
  focus?: () => void;
  destroy?: () => void;
  /** The empty state hosts the composer in the middle of the page instead of the bottom dock. */
  composerSlot?: HTMLElement;
}

export type View = (ctx: RouteContext, params: string[]) => Mounted;

interface Route {
  pattern: RegExp;
  view: View;
}

export type Go = RouteContext["go"];

/** The view for `path` and its decoded parameters; an address it cannot decode is not found. */
export function matchRoute(
  path: string,
  routes: readonly Route[],
  notFound: View,
): { view: View; params: string[] } {
  for (const route of routes) {
    const m = route.pattern.exec(path);
    if (!m) continue;
    try {
      return { view: route.view, params: m.slice(1).map(decodeURIComponent) };
    } catch {
      // "/d/%E0%A4%A": decodeURIComponent throws URIError. No page of ours has that address.
      return { view: notFound, params: [] };
    }
  }
  return { view: notFound, params: [] };
}

/**
 * Tiny history-API router: intercepts same-origin link clicks, no reloads. `onRender` runs after each
 * view is attached, so the shell can place the composer and mark the current history entry.
 */
export function startRouter(
  outlet: HTMLElement,
  routes: Route[],
  notFound: View,
  onRender: (mounted: Mounted, path: string) => void,
): Go {
  let mounted: Mounted | null = null;
  let handoff: { claim?: string } = {};
  // The page as loaded keeps the browser's own focus (the skip link, then the storage notice, come
  // first); only navigations inside the app move it to the new view.
  let initial = true;

  const render = () => {
    mounted?.destroy?.();
    const path = location.pathname;
    const { view, params } = matchRoute(path, routes, notFound);
    const ctx: RouteContext = { go, ...(handoff.claim ? { claim: handoff.claim } : {}) };
    handoff = {};
    mounted = view(ctx, params);
    outlet.replaceChildren(mounted.el);
    onRender(mounted, path);
    window.scrollTo(0, 0);
    // On desktop the page does not scroll: the outlet's column does.
    outlet.parentElement?.scrollTo(0, 0);
    if (!initial) mounted.focus?.();
    initial = false;
  };

  function go(path: string, options: { claim?: string; replace?: boolean } = {}): void {
    if (options.claim) handoff = { claim: options.claim };
    if (options.replace) history.replaceState(null, "", path);
    else history.pushState(null, "", path);
    render();
  }

  document.addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as HTMLElement).closest<HTMLAnchorElement>("a[data-link]");
    if (!a || a.origin !== location.origin) return;
    e.preventDefault();
    if (a.pathname === location.pathname) return;
    go(a.pathname);
  });
  window.addEventListener("popstate", render);
  render();
  return go;
}
