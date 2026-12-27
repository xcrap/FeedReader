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

export type Validators = {
  url: string;
  etag: string;
  modified: string;
};

function httpDate(value: string) {
  // Date.parse also accepts isolated numbers such as "2050".
  if (!/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*[, ]/i.test(value)) return NaN;
  return Date.parse(value);
}

// Only retain values safe to put back into the corresponding request header.
function validators(
  url: string,
  headers: http.IncomingHttpHeaders,
  previous?: Validators,
): Validators | undefined {
  const etag = headers.etag ?? previous?.etag ?? "";
  const modified = headers["last-modified"] ?? previous?.modified ?? "";
  const tag = /^(?:W\/)?"[!#-~\x80-\xff]{0,1024}"$/.test(etag) ? etag : "";
  const date = httpDate(modified);
  // A date ahead of the clock can hide updates until the date catches up.
  const last = date <= Date.now() ? new Date(date).toUTCString() : "";
  if ((!tag && !last) || url.length > 4096) return;
  return { url, etag: tag, modified: last };
}

export class HttpFailure extends Error {
  readonly retryAt: number;
  constructor(status: number, retryAfter?: string) {
    super("HTTP " + status);
    const now = Date.now();
    const value = retryAfter?.trim() || "";
    const retry = /^\d+$/.test(value)
      ? now + Number(value) * 1000
      : httpDate(value);
    // A publisher may ask us to back off, but cannot suspend checks forever.
    this.retryAt = retry > now ? Math.min(retry, now + 7 * 86400000) : 0;
  }
}

// Pin the connection to the checked address, including on each redirect.
// Keep the original hostname for virtual hosting, SNI and TLS verification.
export async function download(
  input: string,
  limit = 5_000_000,
  redirects = 5,
  previous?: Validators,
): Promise<{
  body: Buffer;
  type: string;
  url: string;
  validators?: Validators;
  notModified?: boolean;
}> {
  const clean = webUrl(input);
  if (!clean || redirects < 0) throw new Error("Invalid URL or redirect");
  const url = new URL(clean);
  const { address } = await lookup(url.hostname, { family: 4 });
  if (!publicIP(address)) throw new Error("Private network address");
  const transport = url.protocol === "https:" ? https : http;
  // A redirect may lead to a different resource on the same host. Never
  // forward a validator to anything but the exact resource that issued it.
  const match =
    previous?.url === clean ? validators(clean, {}, previous) : undefined;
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
          ...(match?.etag && { "If-None-Match": match.etag }),
          ...(match?.modified && { "If-Modified-Since": match.modified }),
        },
        agent: false,
        signal: AbortSignal.timeout(14000),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status === 304) {
          res.destroy();
          if (!match?.etag && !match?.modified)
            return reject(new HttpFailure(status));
          return resolve({
            body: Buffer.alloc(0),
            type: "",
            url: clean,
            notModified: true,
            validators: validators(clean, res.headers, match) ?? match,
          });
        }
        if (status >= 300 && status < 400 && res.headers.location) {
          res.destroy();
          return resolve(
            download(
              webUrl(res.headers.location, clean),
              limit,
              redirects - 1,
              previous,
            ),
          );
        }
        if (status !== 200 || Number(res.headers["content-length"]) > limit) {
          res.destroy();
          if (status === 200) return reject(new Error("File too large"));
          const failure = new HttpFailure(status, res.headers["retry-after"]);
          // Some publishers reject stale conditions instead of sending the
          // changed feed. Retry just this resource once without a validator.
          if (
            status === 412 &&
            (match?.etag || match?.modified) &&
            !failure.retryAt
          )
            return resolve(download(clean, limit, redirects));
          return reject(failure);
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
            validators: validators(clean, res.headers),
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
