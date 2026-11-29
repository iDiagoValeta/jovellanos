/**
 * Guards a locally run app against other websites in the reader's own browser.
 *
 * - DNS rebinding: a page on evil.example can re-point its name to 127.0.0.1 and then talk to this
 *   server as if it were same-origin. Its requests still carry `Host: evil.example`, so only the
 *   loopback names (any port, which Docker may remap) and the hosts the owner lists are served.
 * - Cross-site requests: a browser marks them with `Origin` and `Sec-Fetch-Site`; a request that
 *   changes state must come from this same origin. Clients that send neither (curl, scripts) pass.
 */
import { Hono } from "hono";

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export interface LocalOnlyOptions {
  /** Extra host names (no port) to serve, for an instance deliberately exposed beyond loopback. */
  readonly allowedHosts?: readonly string[];
}

/** The host name of a Host header, lower-cased and without the port; IPv6 keeps its brackets. */
export function hostName(header: string): string {
  const host = header.trim().toLowerCase();
  if (host.startsWith("[")) return host.slice(0, host.indexOf("]") + 1);
  const colon = host.indexOf(":");
  return colon === -1 ? host : host.slice(0, colon);
}

/** Wraps `app` so that only requests addressed to an allowed host, from its own origin, reach it. */
export function localOnly(app: Hono, options: LocalOnlyOptions = {}): Hono {
  const allowed = new Set([...LOOPBACK, ...(options.allowedHosts ?? []).map((h) => hostName(h))]);
  const guard = new Hono();
  guard.all("*", (c) => {
    const host = c.req.header("host") ?? "";
    if (!allowed.has(hostName(host))) {
      return c.json({ error: "Este servidor solo atiende en localhost." }, 421);
    }
    if (!SAFE_METHODS.has(c.req.method)) {
      const origin = c.req.header("origin");
      const site = c.req.header("sec-fetch-site");
      const sameOrigin = origin === undefined || origin === `http://${host}` || origin === `https://${host}`;
      if (!sameOrigin || (site !== undefined && site !== "same-origin" && site !== "none")) {
        return c.json({ error: "Petición de otro sitio rechazada." }, 403);
      }
    }
    // The whole request, socket bindings included (the rate limits read the client address).
    return app.fetch(c.req.raw, c.env);
  });
  return guard;
}
