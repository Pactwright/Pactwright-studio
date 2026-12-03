/**
 * Fetching a URL a visitor typed, without letting it be aimed at this server's own network.
 *
 * A page that fetches arbitrary URLs is the standard way to reach a cloud metadata service, a database on a
 * private address, or localhost. So: https only, on the default port; the host is resolved once, every
 * address it resolves to must be public, and the connection is then made to that exact address (with the
 * original name for TLS), so a second DNS answer cannot swap the target after the check. Redirects are not
 * followed; they are reported. The body is capped and the whole exchange has a deadline.
 */
import { lookup } from "node:dns/promises";
import https from "node:https";
import { isIP } from "node:net";

export const FETCH_TIMEOUT_MS = 8_000;
export const MAX_BODY_BYTES = 64 * 1024;

export type SafeFetchResult =
  | { ok: true; status: number; headers: Record<string, string>; body: string; truncated: boolean }
  | { ok: false; reason: FetchRefusal; detail?: string };

export type FetchRefusal =
  | "not-a-url"
  | "not-https"
  | "port"
  | "credentials"
  | "private-address"
  | "unresolvable"
  | "timeout"
  | "unreachable"
  | "tls";

export type Fetcher = (url: string) => Promise<SafeFetchResult>;

/** Checks the URL's shape only. Exported so a page can refuse before any network call. */
export function parseTarget(input: string): { ok: true; url: URL } | { ok: false; reason: FetchRefusal } {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return { ok: false, reason: "not-a-url" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "not-https" };
  if (url.port !== "" && url.port !== "443") return { ok: false, reason: "port" };
  if (url.username || url.password) return { ok: false, reason: "credentials" };
  // A literal address is checked here; a name is checked after it resolves.
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !isPublicAddress(host)) return { ok: false, reason: "private-address" };
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) {
    return { ok: false, reason: "private-address" };
  }
  return { ok: true, url };
}

/** True only for addresses on the public internet. Anything loopback, private, link-local or reserved is false. */
export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return isPublicV4(address);
  if (version === 6) return isPublicV6(address.toLowerCase());
  return false;
}

function isPublicV4(address: string): boolean {
  const [a, b] = address.split(".").map(Number) as [number, number];
  if (a === 0 || a === 10 || a === 127) return false; // "this" network, private, loopback
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  if (a === 169 && b === 254) return false; // link-local, incl. cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false; // private
  if (a === 192 && b === 168) return false; // private
  if (a === 192 && b === 0) return false; // protocol assignments, documentation
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a >= 224) return false; // multicast, reserved, broadcast
  return true;
}

function isPublicV6(address: string): boolean {
  if (address === "::" || address === "::1") return false;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(address);
  if (mapped) return isPublicV4(mapped[1]!);
  if (address.startsWith("::ffff:")) return false; // hex-form mapped addresses: refuse rather than parse
  const first = parseInt(address.split(":")[0] || "0", 16);
  if ((first & 0xfe00) === 0xfc00) return false; // fc00::/7 unique local
  if ((first & 0xffc0) === 0xfe80) return false; // fe80::/10 link-local
  if ((first & 0xff00) === 0xff00) return false; // multicast
  if (first === 0x2001 && address.startsWith("2001:db8")) return false; // documentation
  if (address.startsWith("64:ff9b:")) return false; // NAT64 can reach private IPv4
  return true;
}

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  /** Stand-ins for DNS and the request, for tests. */
  resolve?: (host: string) => Promise<{ address: string; family: number }[]>;
  request?: typeof requestPinned;
}

/** GET `input` under the rules above. Never throws. */
export async function safeGet(input: string, options: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const parsed = parseTarget(input);
  if (!parsed.ok) return parsed;
  const { url } = parsed;
  const host = url.hostname.replace(/^\[|\]$/g, "");

  let addresses: { address: string; family: number }[];
  if (isIP(host)) addresses = [{ address: host, family: isIP(host) }];
  else {
    try {
      addresses = await (options.resolve ?? ((h) => lookup(h, { all: true })))(host);
    } catch {
      return { ok: false, reason: "unresolvable" };
    }
  }
  if (addresses.length === 0) return { ok: false, reason: "unresolvable" };
  // Every answer must be public: a name with one private address is not given the benefit of the doubt.
  if (!addresses.every((a) => isPublicAddress(a.address))) return { ok: false, reason: "private-address" };

  return (options.request ?? requestPinned)(url, addresses[0]!, options.timeoutMs ?? FETCH_TIMEOUT_MS, options.maxBytes ?? MAX_BODY_BYTES);
}

/** POST `body` to `input` under the same rules as `safeGet`: public addresses only, pinned, no redirects. */
export async function safePost(input: string, body: string, headers: Record<string, string>, options: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  return safeGet(input, { ...options, request: (url, target, timeoutMs, maxBytes) => (options.request ?? requestPinned)(url, target, timeoutMs, maxBytes, { method: "POST", headers, body }) });
}

/** What a pinned request sends: a GET by default. */
export interface PinnedSend {
  method: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
}

/** One request to a fixed address, with the URL's own name for TLS and the Host header. */
export function requestPinned(
  url: URL,
  target: { address: string; family: number },
  timeoutMs: number,
  maxBytes: number,
  send: PinnedSend = { method: "GET" },
): Promise<SafeFetchResult> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: SafeFetchResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      req.destroy();
      resolve(result);
    };

    const req = https.request(
      {
        host: url.hostname.replace(/^\[|\]$/g, ""),
        servername: isIP(url.hostname.replace(/^\[|\]$/g, "")) ? undefined : url.hostname,
        port: 443,
        path: url.pathname + url.search,
        method: send.method,
        headers: {
          Accept: "application/json",
          "User-Agent": "Pactwright-Studio-Doctor",
          ...send.headers,
          ...(send.body !== undefined ? { "Content-Length": String(Buffer.byteLength(send.body)) } : {}),
        },
        // The pin: whatever the name resolves to now, connect to the address that was checked. Node asks
        // with `all: true` when it may try several addresses, and then expects a list back.
        lookup: ((_hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) =>
          options?.all ? callback(null, [{ address: target.address, family: target.family }]) : callback(null, target.address, target.family)) as never,
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let truncated = false;
        res.on("data", (chunk: Buffer) => {
          if (size + chunk.length > maxBytes) {
            chunks.push(chunk.subarray(0, maxBytes - size));
            size = maxBytes;
            truncated = true;
            res.destroy();
            done();
          } else {
            chunks.push(chunk);
            size += chunk.length;
          }
        });
        const done = () => {
          const headers: Record<string, string> = {};
          for (const [name, value] of Object.entries(res.headers)) {
            if (value !== undefined) headers[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
          }
          finish({ ok: true, status: res.statusCode ?? 0, headers, body: Buffer.concat(chunks).toString("utf8"), truncated });
        };
        res.on("end", done);
        res.on("error", () => finish({ ok: false, reason: "unreachable" }));
      },
    );
    const deadline = setTimeout(() => finish({ ok: false, reason: "timeout" }), timeoutMs);
    req.on("error", (err: NodeJS.ErrnoException) => {
      const tls = /CERT|SSL|TLS|self.signed|altname/i.test(`${err.code ?? ""} ${err.message}`);
      finish({ ok: false, reason: tls ? "tls" : "unreachable" });
    });
    req.end(send.body);
  });
}
