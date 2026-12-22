import { lookup } from "node:dns/promises";
import { isIPv4 } from "node:net";

// Blocks internal addresses (SSRF). Before public launch, also pin the resolved IP.
async function assertPublic(url: URL) {
  if (!["http:", "https:"].includes(url.protocol) || url.port) throw new Error("URL not allowed");
  const addresses = await lookup(url.hostname, { all: true, family: 4 });
  for (const { address } of addresses) {
    const [a, b] = address.split(".").map(Number);
    if (!isIPv4(address) || a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))
      throw new Error("URL not allowed");
  }
}

export async function safeFetch(input: string) {
  let url = new URL(input);
  for (let i = 0; i < 5; i++) {
    await assertPublic(url);
    const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(15000) });
    const location = res.headers.get("location");
    if (res.status < 300 || res.status >= 400 || !location) return { res, url };
    url = new URL(location, url);
  }
  throw new Error("Too many redirects");
}
