import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import ipaddr from "ipaddr.js";

export function webUrl(
  value?: string,
  base?: string,
  keepFragment = false,
): string {
  if (!value?.trim()) return "";
  try {
    const url = new URL(value.trim(), base);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.port
    )
      return "";
    if (!keepFragment) url.hash = "";
    return url.href;
  } catch {
    return "";
  }
}

export function publicIP(address: string) {
  return ipaddr.process(address).range() === "unicast";
}

// Pin the connection to the checked address, including on each redirect.
// Keep the original hostname for virtual hosting, SNI and TLS verification.
export async function download(
  input: string,
  limit = 5_000_000,
  redirects = 5,
): Promise<{ body: Buffer; type: string; url: string }> {
  const clean = webUrl(input);
  if (!clean || redirects < 0) throw new Error("Invalid URL or redirect");
  const url = new URL(clean);
  const { address } = await lookup(url.hostname, { family: 4 });
  if (!publicIP(address)) throw new Error("Private network address");
  const transport = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = transport.get(
      {
        hostname: address,
        servername: url.hostname,
        path: url.pathname + url.search,
        headers: {
          Host: url.hostname,
          Accept: "*/*",
          "Accept-Encoding": "identity",
          "User-Agent": "FeedReader/1.0 (RSS reader)",
        },
        agent: false,
        signal: AbortSignal.timeout(14000),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.destroy();
          return resolve(
            download(webUrl(res.headers.location, clean), limit, redirects - 1),
          );
        }
        if (status !== 200 || Number(res.headers["content-length"]) > limit) {
          reject(
            new Error(status === 200 ? "File too large" : "HTTP " + status),
          );
          return res.destroy();
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          if ((size += chunk.length) > limit) {
            reject(new Error("File too large"));
            res.destroy();
          } else chunks.push(chunk);
        });
        res.on("error", reject);
        res.on("aborted", () => reject(new Error("Connection interrupted")));
        res.on("end", () =>
          resolve({
            body: Buffer.concat(chunks),
            url: clean,
            type: (res.headers["content-type"] ?? "")
              .split(";")[0]!
              .toLowerCase(),
          }),
        );
      },
    );
    req.on("error", reject);
  });
}
