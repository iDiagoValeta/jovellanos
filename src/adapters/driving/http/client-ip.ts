import { isIPv4, isIPv6 } from "node:net";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";

/**
 * The client address used for rate limits and connection caps.
 *
 * Behind `trustedProxyHops` reverse proxies, each appends the address it saw to X-Forwarded-For, so
 * the client is the entry `trustedProxyHops` from the right: anything further left is chosen by the
 * client and must be ignored. With 0 hops the header is never read. If the header has fewer entries
 * than hops, the setup does not match the config and the socket address is used.
 */
export function resolveClientIp(input: {
  readonly remoteAddress: string | undefined;
  readonly forwardedFor: string | undefined;
  readonly trustedProxyHops: number;
}): string {
  const { remoteAddress, forwardedFor, trustedProxyHops } = input;
  if (trustedProxyHops > 0 && forwardedFor) {
    const hops = forwardedFor
      .split(",")
      .map((h) => h.trim())
      .filter((h) => h !== "");
    const client = hops.length >= trustedProxyHops ? hops[hops.length - trustedProxyHops] : undefined;
    if (client) return client.slice(0, 64);
  }
  return remoteAddress ?? "unknown";
}

/**
 * The key a client's limits are counted under. IPv4 addresses stand for themselves (also when the
 * socket reports them IPv4-mapped); IPv6 addresses are grouped by their /64, because one customer
 * usually gets a whole /64 and could otherwise rotate addresses to escape every per-client limit.
 */
export function clientKey(address: string): string {
  const bare = address
    .trim()
    .replace(/^\[(.*)\]$/, "$1")
    .replace(/%.*$/, "");
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(bare);
  if (mapped?.[1] && isIPv4(mapped[1])) return mapped[1];
  if (!isIPv6(bare)) return address;
  // An embedded IPv4 tail ("64:ff9b::192.0.2.1") is two hextets; only the first four matter here.
  const withoutV4 = bare.replace(/:(\d{1,3}(?:\.\d{1,3}){3})$/, ":0:0");
  const [head = "", tail] = withoutV4.split("::");
  const left = head === "" ? [] : head.split(":");
  const right = tail === undefined || tail === "" ? [] : tail.split(":");
  const groups =
    tail === undefined ? left : [...left, ...Array(8 - left.length - right.length).fill("0"), ...right];
  return `${groups
    .slice(0, 4)
    .map((g) => Number.parseInt(g, 16).toString(16))
    .join(":")}::/64`;
}

/**
 * `HttpAppOptions.clientIp` for the Node server: socket address plus the trusted proxy hops,
 * reduced to the key limits are counted under (see `clientKey`).
 */
export function clientIpResolver(trustedProxyHops: number): (c: Context) => string {
  return (c) => {
    let remoteAddress: string | undefined;
    try {
      remoteAddress = getConnInfo(c).remote.address;
    } catch {
      // Not served by the Node adapter (tests): no socket address.
    }
    return clientKey(
      resolveClientIp({
        remoteAddress,
        forwardedFor: c.req.header("x-forwarded-for"),
        trustedProxyHops,
      }),
    );
  };
}

/**
 * The network a client key belongs to, for limits that one network must not exceed together:
 * an IPv4 address maps to its /24, an IPv6 /64 to its /48. Other keys stand for themselves.
 */
export function prefixKey(key: string): string {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(key);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
  const v6 = /^([0-9a-f]{1,4}):([0-9a-f]{1,4}):([0-9a-f]{1,4}):[0-9a-f]{1,4}::\/64$/.exec(key);
  if (v6) return `${v6[1]}:${v6[2]}:${v6[3]}::/48`;
  return key;
}
