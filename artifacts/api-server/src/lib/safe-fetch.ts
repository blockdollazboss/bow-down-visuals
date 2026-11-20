/**
 * safe-fetch.ts — the house SSRF guard for server-side fetches of
 * caller-supplied URLs (Aikido SAST #7).
 *
 * Before this module, routes like POST /api/vocal-polish and
 * /api/prepare-export-files fetched whatever URL a signed-in caller
 * handed them — any host, any port, loopback and link-local included,
 * redirects followed blindly, upstream HTTP status leaked back in
 * error messages. This guard is the one shared door for that shape:
 *
 *   - only http: and https: URLs are fetched;
 *   - IP-literal hosts must be public addresses;
 *   - DNS names are resolved first and EVERY resolved address must be
 *     public (private / loopback / link-local / reserved / multicast /
 *     documentation ranges are refused);
 *   - redirects are followed manually (max 5) and every hop is put
 *     through the full check again before it is fetched, so a public
 *     URL cannot bounce the server into an internal one;
 *   - failures raise UnsafeUrlError / a plain network error — callers
 *     turn them into house error copy and never surface an upstream
 *     status or body to the caller.
 *
 * Known limit, stated plainly: the address is checked at resolve time
 * and the fetch resolves again (the standard pre-resolution guard
 * shape) — a hostile DNS server racing TTLs is out of scope here; the
 * ranges a rebinding attack would aim at are the ones refused above.
 */
import { lookup } from "node:dns/promises";
import net from "node:net";

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeUrlError";
  }
}

export type LookupFn = (hostname: string) => Promise<string[]>;
export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export interface SafeFetchDeps {
  lookupFn?: LookupFn;
  fetchFn?: FetchFn;
}

const defaultLookup: LookupFn = async (hostname) => {
  const records = await lookup(hostname, { all: true });
  return records.map((r) => r.address);
};

const MAX_REDIRECTS = 5;

/* ── Address classification ───────────────────────────────────────── */

function isPublicIpv4Octets(a: number, b: number, c: number): boolean {
  if (a === 0) return false; // 0.0.0.0/8 — "this host on this network"
  if (a === 10) return false; // 10.0.0.0/8 — private
  if (a === 100 && b >= 64 && b <= 127) return false; // 100.64.0.0/10 — CGNAT shared space
  if (a === 127) return false; // 127.0.0.0/8 — loopback
  if (a === 169 && b === 254) return false; // 169.254.0.0/16 — link-local (cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return false; // 172.16.0.0/12 — private
  if (a === 192 && b === 0 && c === 0) return false; // 192.0.0.0/24 — IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return false; // 192.0.2.0/24 — TEST-NET-1 (documentation)
  if (a === 192 && b === 88 && c === 99) return false; // 192.88.99.0/24 — 6to4 relay (deprecated)
  if (a === 192 && b === 168) return false; // 192.168.0.0/16 — private
  if (a === 198 && (b === 18 || b === 19)) return false; // 198.18.0.0/15 — benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // 198.51.100.0/24 — TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // 203.0.113.0/24 — TEST-NET-3
  if (a >= 224) return false; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved + broadcast
  return true;
}

/** Expand an IPv6 literal to its 8 groups, or null when unparseable. */
function parseIpv6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);

  let v4Tail: number[] = [];
  if (s.includes(".")) {
    const lastColon = s.lastIndexOf(":");
    if (lastColon < 0) return null;
    const parts = s.slice(lastColon + 1).split(".").map(Number);
    if (
      parts.length !== 4 ||
      parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)
    ) {
      return null;
    }
    v4Tail = [(parts[0] << 8) | parts[1], (parts[2] << 8) | parts[3]];
    s = s.slice(0, lastColon);
  }

  const parseSide = (str: string): number[] | null => {
    if (str === "") return [];
    const out: number[] = [];
    for (const g of str.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };

  const halves = s.split("::");
  if (halves.length > 2) return null;
  if (halves.length === 2) {
    const left = parseSide(halves[0]);
    const right = parseSide(halves[1]);
    if (!left || !right) return null;
    const missing = 8 - v4Tail.length - left.length - right.length;
    if (missing < 1) return null;
    return [...left, ...new Array<number>(missing).fill(0), ...right, ...v4Tail];
  }
  const all = parseSide(halves[0]);
  if (!all) return null;
  const groups = [...all, ...v4Tail];
  return groups.length === 8 ? groups : null;
}

function embeddedV4Public(groups: number[], at: number): boolean {
  const hi = groups[at];
  const lo = groups[at + 1];
  return isPublicIpv4Octets(hi >> 8, hi & 0xff, lo >> 8);
}

function isPublicIpv6(ip: string): boolean {
  const g = parseIpv6Groups(ip);
  if (!g) return false;
  const head5Zero = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
  if (head5Zero && g[5] === 0xffff) {
    return embeddedV4Public(g, 6); // ::ffff:a.b.c.d — IPv4-mapped
  }
  if (g.every((n) => n === 0)) return false; // :: — unspecified
  if (head5Zero && g[5] === 0 && g[6] === 0 && g[7] === 1) return false; // ::1 — loopback
  if (head5Zero && g[5] === 0) {
    return embeddedV4Public(g, 6); // ::a.b.c.d — IPv4-compatible (deprecated)
  }
  if ((g[0] & 0xffc0) === 0xfe80) return false; // fe80::/10 — link-local
  if ((g[0] & 0xfe00) === 0xfc00) return false; // fc00::/7 — unique local
  if ((g[0] & 0xff00) === 0xff00) return false; // ff00::/8 — multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false; // 2001:db8::/32 — documentation
  if (g[0] === 0x2001 && g[1] === 0x0000) return false; // 2001::/32 — Teredo (embeds obfuscated IPv4)
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return false; // 100::/64 — discard-only
  if (g[0] === 0x2002) {
    return embeddedV4Public(g, 1); // 2002::/16 — 6to4, judge the embedded IPv4
  }
  return true;
}

/** True only when `ip` is a public, routable address. */
export function isPublicIp(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) {
    const [a, b, c] = ip.split(".").map(Number);
    return isPublicIpv4Octets(a, b, c);
  }
  if (version === 6) return isPublicIpv6(ip);
  return false;
}

/* ── URL validation + guarded fetch ───────────────────────────────── */

/**
 * Validate that `rawUrl` is an http(s) URL whose host is — or resolves
 * entirely to — public addresses. Returns the parsed URL; throws
 * UnsafeUrlError otherwise.
 */
export async function assertPublicHttpUrl(
  rawUrl: string,
  lookupFn: LookupFn = defaultLookup,
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new UnsafeUrlError("That link is not a valid URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UnsafeUrlError("Only http(s) links can be fetched.");
  }
  let host = url.hostname;
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (!host) throw new UnsafeUrlError("That link has no host.");

  if (net.isIP(host)) {
    if (!isPublicIp(host)) {
      throw new UnsafeUrlError(
        "That link points to a private or internal address, so it can't be fetched.",
      );
    }
    return url;
  }

  let addresses: string[];
  try {
    addresses = await lookupFn(host);
  } catch {
    throw new UnsafeUrlError("That link's host could not be resolved.");
  }
  if (addresses.length === 0) {
    throw new UnsafeUrlError("That link's host could not be resolved.");
  }
  for (const address of addresses) {
    if (!isPublicIp(address)) {
      throw new UnsafeUrlError(
        "That link points to a private or internal address, so it can't be fetched.",
      );
    }
  }
  return url;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * fetch() through the guard: the URL — and every redirect hop — is
 * validated by assertPublicHttpUrl before any request is made.
 * Redirects are followed manually (bounded) precisely so each hop is
 * re-checked; a hop into a private address throws UnsafeUrlError and
 * is never fetched.
 */
export async function fetchPublicUrl(
  rawUrl: string,
  init: RequestInit = {},
  deps: SafeFetchDeps = {},
): Promise<Response> {
  const lookupFn = deps.lookupFn ?? defaultLookup;
  const fetchFn: FetchFn = deps.fetchFn ?? ((u, i) => fetch(u, i));

  let current = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const url = await assertPublicHttpUrl(current, lookupFn);
    const res = await fetchFn(url.toString(), { ...init, redirect: "manual" });
    if (!REDIRECT_STATUSES.has(res.status)) return res;
    const location = res.headers.get("location");
    if (!location) return res;
    if (hop === MAX_REDIRECTS) {
      throw new UnsafeUrlError("That link redirected too many times.");
    }
    // Free the hop's connection before following; body is never read.
    try {
      await res.body?.cancel();
    } catch {
      /* non-fatal */
    }
    current = new URL(location, url).toString();
  }
  // Unreachable (the loop returns or throws), kept for the type checker.
  throw new UnsafeUrlError("That link redirected too many times.");
}
