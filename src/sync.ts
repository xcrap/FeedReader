import { fetchFeed } from "./parse";
import type { Feed, Library } from "./db";

export async function pool<T>(
  entries: T[],
  limit: number,
  fn: (x: T) => Promise<void>,
) {
  let index = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, entries.length) }, async () => {
      while (index < entries.length) await fn(entries[index++]!);
    }),
  );
}

// Network errors can include the entire request URL. Only store approved text.
export function feedFailure(error: unknown) {
  if (!(error instanceof Error)) return "Could not reach this feed.";
  const code = (error as NodeJS.ErrnoException).code || error.name;
  if (["ENOTFOUND", "EAI_AGAIN", "ENODATA"].includes(code))
    return "Could not find this host.";
  if (["TimeoutError", "AbortError", "ABORT_ERR", "ETIMEDOUT"].includes(code))
    return "The feed took too long to respond.";
  if (/CERT|TLS|SSL|UNABLE_TO_VERIFY/.test(code))
    return "Could not verify the secure connection.";
  if (code === "ECONNREFUSED") return "The host refused the connection.";
  switch (error.message) {
    case "File too large":
      return "The feed exceeds the size limit.";
    case "No RSS or Atom feed found":
      return "No RSS or Atom feed found. Try a direct feed address.";
    case "Invalid URL or redirect":
      return "Invalid address or too many redirects.";
    case "Private network address":
      return "Use a public feed address.";
    case "Connection interrupted":
      return "The connection was interrupted.";
    case "HTTP 401":
    case "HTTP 403":
      return "Access denied (" + error.message + ").";
    case "HTTP 404":
    case "HTTP 410":
      return "Feed not found (" + error.message + ").";
    case "HTTP 429":
      return "Too many requests. Try again later.";
  }
  if (/^HTTP [1-5]\d\d$/.test(error.message))
    return "The host returned " + error.message + ".";
  return "Could not reach this feed.";
}

async function refresh(lib: Library, feed: Feed, load: typeof fetchFeed) {
  const https = (url: string) => url.replace(/^http:/, "https:");
  // Old subscriptions often move to a new endpoint advertised on the site.
  const urls = [
    ...new Set([
      https(feed.url),
      feed.url,
      ...(!feed.checked && feed.site ? [https(feed.site)] : []),
    ]),
  ];
  let reason = "Could not reach this feed.";
  for (const url of urls) {
    let parsed;
    try {
      parsed = await load(url);
    } catch (error) {
      const current = lib.feed(feed.id);
      if (current?.url !== feed.url || current.paused) return;
      if (url === feed.url) reason = feedFailure(error);
      continue;
    }
    // An edit, removal or newer refresh can finish while the request runs.
    const current = lib.feed(feed.id);
    if (
      current?.url !== feed.url ||
      current.checked !== feed.checked ||
      current.paused
    )
      return;
    try {
      lib.saveFeed(feed.id, parsed);
      return;
    } catch {
      reason = "Could not save this feed.";
      break;
    }
  }
  lib.db
    .query(
      "UPDATE feeds SET checked=?,error=? WHERE id=? AND url=? AND checked=? AND paused=0",
    )
    .run(Date.now(), reason, feed.id, feed.url, feed.checked);
}

export function synchronizer(lib: Library, load = fetchFeed) {
  const pending = new Set<number>();
  let running: Promise<void> | undefined;
  function start(ids = lib.feeds().map((f) => f.id)) {
    for (const id of ids) pending.add(id);
    if (running) return running;
    if (!pending.size) return Promise.resolve();
    return (running = (async () => {
      try {
        while (pending.size) {
          const batch = [...pending];
          pending.clear();
          await pool(batch, 6, async (id) => {
            const f = lib.feed(id);
            if (f && !f.paused) await refresh(lib, f, load);
          });
        }
      } finally {
        running = undefined;
      }
    })());
  }
  return { start, busy: () => Boolean(running) };
}
