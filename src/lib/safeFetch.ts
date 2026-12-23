import { lookup } from "node:dns/promises";
import { isIPv4, isIPv6 } from "node:net";

export const AUDIT_USER_AGENT =
  "SITEAuditAI/2.0 (+https://codebyemazouz.com; deep-audit-crawler)";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata",
  "ip6-localhost",
  "ip6-loopback",
]);

export function isPrivateIPv4(ip: string): boolean {
  if (!isIPv4(ip)) return true;
  const [a, b] = ip.split(".").map(Number);
  if (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (ip.startsWith("192.0.0.") || ip.startsWith("192.0.2."))) ||
    (a === 198 && (b === 18 || b === 19))
  ) {
    return true;
  }
  return false;
}

export function isPrivateIPv6(ip: string): boolean {
  const clean = ip.toLowerCase().split("%")[0];
  if (!isIPv6(clean)) return true;
  if (clean === "::" || clean === "::1") return true;

  // IPv4-mapped IPv6 e.g. ::ffff:127.0.0.1
  if (clean.startsWith("::ffff:")) {
    const v4 = clean.slice(7);
    if (isIPv4(v4)) return isPrivateIPv4(v4);
  }

  // Unique local fc00::/7 (fc.. or fd..) and link-local fe80::/10 (fe8.. - feb..)
  if (/^(fc|fd)[0-9a-f]{2}:/i.test(clean) || /^fe[89ab][0-9a-f]:/i.test(clean)) {
    return true;
  }
  // Multicast ff00::/8
  if (/^ff[0-9a-f]{2}:/i.test(clean)) {
    return true;
  }
  return false;
}

export function isPublicIpAddress(ip: string): boolean {
  if (isIPv4(ip)) return !isPrivateIPv4(ip);
  if (isIPv6(ip)) return !isPrivateIPv6(ip);
  return false;
}

export async function assertPublicUrl(
  input: string | URL,
  dnsCache?: Map<string, boolean>,
): Promise<URL> {
  const url = input instanceof URL ? input : new URL(input);
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("URL scheme not allowed");
  }
  if (url.username || url.password) {
    throw new Error("URL credentials not allowed");
  }
  if (url.port && url.port !== "80" && url.port !== "443") {
    throw new Error("Non-standard URL port not allowed");
  }

  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (
    !host ||
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localhost")
  ) {
    throw new Error("URL hostname not allowed");
  }

  if (dnsCache?.get(host) === true) return url;
  if (dnsCache?.get(host) === false) throw new Error("URL IP not allowed");

  if (isIPv4(host) || isIPv6(host)) {
    const ok = isPublicIpAddress(host);
    dnsCache?.set(host, ok);
    if (!ok) throw new Error("URL not allowed");
    return url;
  }

  const records = await lookup(host, { all: true });
  if (!records.length) {
    throw new Error(`DNS lookup returned no addresses for ${host}`);
  }
  for (const { address } of records) {
    if (!isPublicIpAddress(address)) {
      dnsCache?.set(host, false);
      throw new Error("URL resolved to a private or reserved address");
    }
  }
  dnsCache?.set(host, true);
  return url;
}

export type RedirectHop = {
  url: string;
  status: number;
  location?: string;
};

export type SafeFetchResult = {
  res: Response;
  url: URL;
  requestedUrl: string;
  redirectChain: RedirectHop[];
  responseTimeMs: number;
  textBody?: string;
};

export async function readLimitedText(
  res: Response,
  maxBytes = 1_500_000,
): Promise<string> {
  if (!res.body) {
    return (await res.text()).slice(0, maxBytes);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let output = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const remaining = maxBytes - received;
      if (remaining <= 0) break;
      if (value.byteLength > remaining) {
        output += decoder.decode(value.subarray(0, remaining), { stream: false });
        received = maxBytes;
        break;
      }
      output += decoder.decode(value, { stream: true });
      received += value.byteLength;
    }
    output += decoder.decode();
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore cancel error
    }
  }
  return output;
}

export async function safeFetch(
  input: string,
  options?: {
    method?: "GET" | "HEAD";
    timeoutMs?: number;
    maxRedirects?: number;
    readBody?: boolean;
    maxBytes?: number;
    dnsCache?: Map<string, boolean>;
    retriesOnTimeout?: number;
    headers?: Record<string, string>;
    fetchImpl?: typeof fetch;
    skipSsrfCheck?: boolean;
  },
): Promise<SafeFetchResult> {
  const method = options?.method ?? "GET";
  const timeoutMs = options?.timeoutMs ?? 12_000;
  const maxRedirects = options?.maxRedirects ?? 6;
  const retriesOnTimeout = options?.retriesOnTimeout ?? 1;
  const fetchFn = options?.fetchImpl ?? fetch;

  let attempt = 0;
  while (true) {
    const start = Date.now();
    try {
      let url = new URL(input);
      const redirectChain: RedirectHop[] = [];
      const visited = new Set<string>();

      for (let hop = 0; hop <= maxRedirects; hop++) {
        if (!options?.skipSsrfCheck) {
          await assertPublicUrl(url, options?.dnsCache);
        }
        if (visited.has(url.href)) {
          throw new Error(`Redirect loop detected at ${url.href}`);
        }
        visited.add(url.href);

        const res = await fetchFn(url.href, {
          method,
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs),
          headers: {
            "user-agent": AUDIT_USER_AGENT,
            accept:
              method === "HEAD"
                ? "*/*"
                : "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "accept-language": "fr-FR,fr;q=0.9,en;q=0.8,ar;q=0.7",
            ...(options?.headers ?? {}),
          },
        });

        const location = res.headers.get("location");
        if (res.status >= 300 && res.status < 400 && location) {
          redirectChain.push({
            url: url.href,
            status: res.status,
            location,
          });
          try {
            await res.body?.cancel();
          } catch {
            // ignore
          }
          if (hop === maxRedirects) {
            throw new Error(`Too many redirects (${maxRedirects + 1}+ hops)`);
          }
          url = new URL(location, url);
          continue;
        }

        let textBody: string | undefined;
        if (options?.readBody && method === "GET") {
          textBody = await readLimitedText(res, options.maxBytes ?? 1_500_000);
        }

        return {
          res,
          url,
          requestedUrl: input,
          redirectChain,
          responseTimeMs: Date.now() - start,
          textBody,
        };
      }

      throw new Error("Too many redirects");
    } catch (error) {
      const isTimeout =
        error instanceof DOMException
          ? error.name === "TimeoutError" || error.name === "AbortError"
          : error instanceof Error && /timeout|aborted/i.test(error.message);

      if (isTimeout && attempt < retriesOnTimeout) {
        attempt++;
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      throw error;
    }
  }
}
