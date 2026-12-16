import http from "http";
import https from "https";
import dns from "dns";
import net from "net";
import { promisify } from "util";
import { URL } from "url";

export interface HttpGetOptions {
  userAgent?: string;
  maxSize?: number;
  maxRedirects?: number;
  timeoutMs?: number;
}

const DEFAULT_USER_AGENT = "EVOKORE-MCP";
// Exported constants for external validation and overrides
export const MAX_FETCH_SIZE = 1024 * 1024; // 1MB
export const MAX_REDIRECT_DEPTH = 5;
export const FETCH_TIMEOUT_MS = 30000;

const DEFAULT_MAX_SIZE = MAX_FETCH_SIZE;
const DEFAULT_MAX_REDIRECTS = MAX_REDIRECT_DEPTH;
const DEFAULT_TIMEOUT_MS = FETCH_TIMEOUT_MS;

const dnsLookupAll = promisify(dns.lookup) as (
  hostname: string,
  options: { all: true }
) => Promise<Array<{ address: string; family: number }>>;

/**
 * Strip enclosing brackets from an IPv6 literal (e.g. `[::1]` -> `::1`).
 */
function stripIPv6Brackets(host: string): string {
  if (host.startsWith("[") && host.endsWith("]")) {
    return host.slice(1, -1);
  }
  return host;
}

/**
 * Check whether a literal IPv4 address is in a private, loopback, or
 * link-local range. Returns false for non-IPv4 strings.
 */
function isPrivateIPv4(addr: string): boolean {
  const m = addr.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if ([a, b, Number(m[3]), Number(m[4])].some((n) => n > 255)) return false;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10/8
  if (a === 127) return true; // 127/8 loopback
  if (a === 169 && b === 254) return true; // 169.254/16 link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
  if (a === 192 && b === 168) return true; // 192.168/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64/10 CGNAT
  return false;
}

/** Parse a valid IPv6 address into its 128-bit numeric value. */
function parseIPv6(addr: string): bigint | undefined {
  let address = addr.toLowerCase();

  // Expand an IPv4 dotted tail into the equivalent two hexadecimal groups.
  if (address.includes(".")) {
    const lastColon = address.lastIndexOf(":");
    const ipv4Tail = address.slice(lastColon + 1);
    if (!net.isIPv4(ipv4Tail)) return undefined;
    const octets = ipv4Tail.split(".").map(Number);
    const firstGroup = ((octets[0] << 8) | octets[1]).toString(16);
    const secondGroup = ((octets[2] << 8) | octets[3]).toString(16);
    address = address.slice(0, lastColon + 1) + firstGroup + ":" + secondGroup;
  }

  const halves = address.split("::");
  if (halves.length > 2) return undefined;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const hasCompression = halves.length === 2;
  const zeroGroups = hasCompression ? 8 - left.length - right.length : 0;
  if (hasCompression ? zeroGroups < 1 : left.length !== 8) return undefined;

  const groups = hasCompression
    ? [...left, ...Array<string>(zeroGroups).fill("0"), ...right]
    : left;
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) {
    return undefined;
  }

  return groups.reduce((value, group) => (value << 16n) | BigInt("0x" + group), 0n);
}

function ipv6InPrefix(address: bigint, prefix: string, prefixLength: number): boolean {
  const prefixValue = parseIPv6(prefix);
  if (prefixValue === undefined) return false;
  const shift = BigInt(128 - prefixLength);
  return address >> shift === prefixValue >> shift;
}

function ipv4FromLow32(address: bigint): string {
  return [24n, 16n, 8n, 0n]
    .map((shift) => Number((address >> shift) & 0xffn))
    .join(".");
}

/**
 * Check whether a literal IPv6 address is non-public under the SSRF policy.
 * This includes loopback, link-local, unique-local, private IPv4-mapped or
 * IPv4-compatible addresses, and the listed non-globally-reachable special-use
 * prefixes. Public IPv4-mapped addresses remain allowed. Returns false for
 * non-IPv6 strings.
 */
function isPrivateIPv6(addr: string): boolean {
  const value = parseIPv6(addr);
  if (value === undefined) return false;

  // IPv4-mapped ::ffff:0:0/96 and deprecated IPv4-compatible ::/96 forms.
  // Test the embedded IPv4 numerically so all legal IPv6 spellings agree.
  const mappedPrefix = parseIPv6("::ffff:0:0");
  if (mappedPrefix !== undefined && value >> 32n === mappedPrefix >> 32n) {
    return isPrivateIPv4(ipv4FromLow32(value));
  }
  if (value >> 32n === 0n) {
    return isPrivateIPv4(ipv4FromLow32(value));
  }

  // The well-known NAT64 prefix is globally reachable, but its IPv4 payload
  // can target a private IPv4 endpoint through a translating network.
  if (ipv6InPrefix(value, "64:ff9b::", 96)) {
    return isPrivateIPv4(ipv4FromLow32(value));
  }

  // IANA marks 2001::/23 non-global except for more-specific globally
  // reachable allocations. Keep those explicit exceptions usable.
  const globallyReachableIetfPrefixes: ReadonlyArray<[string, number]> = [
    ["2001:1::1", 128], // PCP anycast
    ["2001:1::2", 128], // TURN anycast
    ["2001:1::3", 128], // DNS-SD anycast
    ["2001:3::", 32], // AMT
    ["2001:4:112::", 48], // AS112-v6
    ["2001:20::", 28], // ORCHIDv2
    ["2001:30::", 28], // Drone Remote ID DETs
  ];
  if (
    ipv6InPrefix(value, "2001::", 23) &&
    !globallyReachableIetfPrefixes.some(([prefix, bits]) =>
      ipv6InPrefix(value, prefix, bits),
    )
  ) {
    return true;
  }

  // 6to4 is deprecated and embeds an IPv4 relay address. Reject the entire
  // range conservatively; this also blocks legacy public 6to4 destinations.
  if (ipv6InPrefix(value, "2002::", 16)) return true;

  if (
    ipv6InPrefix(value, "::", 128) || // unspecified
    ipv6InPrefix(value, "::1", 128) || // loopback
    ipv6InPrefix(value, "fe80::", 10) || // link-local
    ipv6InPrefix(value, "fc00::", 7) // unique-local
  ) {
    return true;
  }

  // These IANA special-purpose ranges are not globally reachable. This is a
  // deliberate deny list, not a complete mirror of the changing registry.
  // Source reviewed 2026-09-22: https://www.iana.org/assignments/iana-ipv6-special-registry
  // IANA notes that registry entries alone do not guarantee routability; this
  // blocks these reviewed false-global entries but does not claim to classify
  // every special-purpose range or actual network route.
  const nonGlobalSpecialPurposePrefixes: ReadonlyArray<[string, number]> = [
    ["64:ff9b:1::", 48], // IPv4-IPv6 translation, local-use
    ["100::", 64], // discard-only
    ["2001:2::", 48], // benchmarking
    ["2001:db8::", 32], // documentation
    ["3fff::", 20], // documentation
    ["5f00::", 16], // Segment Routing SIDs
  ];
  return nonGlobalSpecialPurposePrefixes.some(([prefix, bits]) =>
    ipv6InPrefix(value, prefix, bits),
  );
}

/**
 * Check whether a hostname (literal IP or DNS name) is one of the always-blocked
 * names — `localhost`, the IPv4/IPv6 unspecified address, or a literal address
 * in a private, loopback, link-local, unique-local, or explicitly blocked
 * non-global special-purpose range.
 *
 * Note: this is a *literal* check. It does NOT perform DNS resolution. For
 * full SSRF protection that defeats DNS rebinding, use `assertResolvesPublic()`
 * before issuing the request.
 *
 * This blocks SSRF attacks that attempt to reach cloud instance metadata
 * endpoints (e.g. 169.254.169.254), internal services on RFC 1918 ranges,
 * or localhost/loopback addresses by literal hostname.
 */
export function isPrivateAddress(hostname: string): boolean {
  const h = stripIPv6Brackets(hostname.toLowerCase());
  if (h === "localhost" || h === "ip6-localhost" || h === "ip6-loopback") return true;
  if (h === "0.0.0.0") return true;
  // .local (mDNS) is a router-local TLD; reject by literal name.
  if (h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".localhost")) return true;
  if (net.isIPv4(h)) return isPrivateIPv4(h);
  if (net.isIPv6(h)) return isPrivateIPv6(h);
  return false;
}

/**
 * Resolve a hostname via DNS and assert that no resolved address is private.
 *
 * Returns the list of resolved addresses on success. Throws an Error on
 * resolution failure, on any private result, or if the hostname itself is a
 * literal private address. Used to defeat DNS-rebinding SSRF where a hostname
 * resolves to a public IP at validation time but a private one at request time.
 *
 * If `hostname` is already a literal IP, this short-circuits and just
 * validates the literal.
 */
export async function assertResolvesPublic(
  hostname: string,
): Promise<Array<{ address: string; family: number }>> {
  const stripped = stripIPv6Brackets(hostname);
  // Literal IP — no DNS work needed; reuse the literal check.
  if (net.isIP(stripped)) {
    if (isPrivateAddress(stripped)) {
      throw new Error(
        "Requests to private/loopback addresses are blocked (SSRF protection): " +
          hostname,
      );
    }
    return [{ address: stripped, family: net.isIPv4(stripped) ? 4 : 6 }];
  }
  if (isPrivateAddress(stripped)) {
    throw new Error(
      "Requests to private/loopback addresses are blocked (SSRF protection): " +
        hostname,
    );
  }
  let addrs: Array<{ address: string; family: number }>;
  try {
    addrs = await dnsLookupAll(stripped, { all: true });
  } catch (err: any) {
    throw new Error(
      "DNS lookup failed for " + hostname + ": " + (err?.message || String(err)),
    );
  }
  if (!addrs || addrs.length === 0) {
    throw new Error("DNS lookup returned no addresses for " + hostname);
  }
  for (const { address } of addrs) {
    const isPriv = net.isIPv4(address) ? isPrivateIPv4(address) : isPrivateIPv6(address);
    if (isPriv) {
      throw new Error(
        "Hostname " +
          hostname +
          " resolves to private address " +
          address +
          " (SSRF protection / DNS rebinding defense)",
      );
    }
  }
  return addrs;
}

/**
 * Perform an HTTP(S) GET request and return the response body as a string.
 *
 * Security: Private, loopback, link-local, unique-local, and selected
 * non-global special-purpose addresses are rejected (SSRF protection). This
 * applies to both the initial URL and any redirect targets. The IPv6
 * special-purpose list is an explicit deny list, not a complete or live IANA
 * registry mirror. For compatibility, only IANA-listed globally reachable
 * exceptions inside 2001::/23 and public IPv4 payloads in the well-known NAT64
 * prefix remain allowed; the deprecated 2002::/16 6to4 range is blocked in
 * full, including legacy public destinations.
 * The check can be bypassed for local development by setting the environment
 * variable `EVOKORE_HTTP_ALLOW_PRIVATE=true`.
 *
 * @throws {Error} If the URL points to a private address, is invalid, uses a
 *   non-HTTP(S) protocol, returns a non-200 status, exceeds the size limit,
 *   times out, or exceeds the redirect limit.
 */
export async function httpGet(url: string, options: HttpGetOptions = {}): Promise<string> {
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  const maxSize = options.maxSize ?? DEFAULT_MAX_SIZE;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const allowPrivate = process.env.EVOKORE_HTTP_ALLOW_PRIVATE === "true";

  async function doGet(targetUrl: string, redirectDepth: number): Promise<string> {
    if (redirectDepth > maxRedirects) {
      throw new Error("Too many redirects (max " + maxRedirects + ")");
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(targetUrl);
    } catch {
      throw new Error("Invalid URL: " + targetUrl);
    }

    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new Error(
        "Only HTTP/HTTPS URLs are supported, got: " + parsedUrl.protocol,
      );
    }

    // SSRF protection: literal-name check + DNS resolution check.
    // The DNS step defeats rebinding by re-validating every resolved IP and
    // pinning the request to the first public address we resolved.
    let pinnedAddress: { address: string; family: number } | undefined;
    if (!allowPrivate) {
      // Literal check first — fast path that doesn't hit DNS.
      if (isPrivateAddress(parsedUrl.hostname)) {
        throw new Error(
          "Requests to private/loopback addresses are blocked (SSRF protection): " +
            parsedUrl.hostname,
        );
      }
      // DNS-rebinding defense: resolve and re-check every address.
      // Throws on any private result.
      const publicAddresses = await assertResolvesPublic(parsedUrl.hostname);
      // Carry the validated address into the socket connection. Passing only
      // the hostname to http(s).get would perform a second DNS lookup and
      // re-open the DNS-rebinding window between validation and connect.
      pinnedAddress = publicAddresses[0];
    }

    return new Promise<string>((resolve, reject) => {
      const mod = parsedUrl.protocol === "https:" ? https : http;
      const requestOptions: http.RequestOptions & { servername?: string } = {
        headers: { "User-Agent": userAgent },
      };
      if (pinnedAddress) {
        // Connect to the validated IP directly while preserving the original
        // Host header and HTTPS SNI name for virtual-hosted endpoints.
        requestOptions.hostname = pinnedAddress.address;
        requestOptions.headers = {
          "User-Agent": userAgent,
          Host: parsedUrl.host,
        };
        // SNI accepts DNS hostnames, not IP literals. For a DNS target, keep
        // the original name here so certificate selection and verification
        // continue to use the requested virtual host after pinning the socket.
        if (
          parsedUrl.protocol === "https:" &&
          !net.isIP(stripIPv6Brackets(parsedUrl.hostname))
        ) {
          requestOptions.servername = parsedUrl.hostname;
        }
      }
      const req = mod.get(targetUrl, requestOptions, (res) => {
        // Follow redirects
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          let redirectUrl: string;
          try {
            redirectUrl = new URL(res.headers.location, parsedUrl).toString();
          } catch {
            reject(new Error("Invalid URL: " + res.headers.location));
            return;
          }
          doGet(redirectUrl, redirectDepth + 1).then(resolve).catch(reject);
          return;
        }

        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error("HTTP " + res.statusCode + " from " + targetUrl));
          return;
        }

        let data = "";
        let byteCount = 0;

        res.on("data", (chunk: Buffer) => {
          byteCount += chunk.length;
          if (byteCount > maxSize) {
            res.destroy();
            reject(new Error("Response too large (exceeds " + (maxSize / 1024 / 1024) + "MB limit)"));
            return;
          }
          data += chunk.toString("utf-8");
        });

        res.on("end", () => resolve(data));
        res.on("error", reject);
      });

      req.on("error", reject);
      req.setTimeout(timeoutMs, () => {
        req.destroy();
        reject(new Error("Request timed out after " + (timeoutMs / 1000) + "s"));
      });
    });
  }

  return doGet(url, 0);
}
