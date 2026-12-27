import { fetchFeed } from "./parse";
import type { Feed, Library } from "./db";
import { HttpFailure, type Validators } from "./network";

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

const minute = 60_000;
const unavailableDelay = 12 * 60 * minute;

function transient(error: unknown) {
  if (!(error instanceof Error)) return false;
  const code = (error as NodeJS.ErrnoException).code || error.name;
  return (
    /^(?:AbortError|TimeoutError|ABORT_ERR|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EPIPE)$/.test(
      code,
    ) ||
    /^(?:HTTP (?:408|425|429|5\d\d)|Connection interrupted)$/.test(
      error.message,
    )
  );
}

// Only the scheduler waits for backoff. An explicit retry always runs now.
export function dueFeedIds(lib: Library, now = Date.now()) {
  return lib.db
    .query<{ id: number }, [number, number, number]>(
      `SELECT f.id FROM feeds f LEFT JOIN feed_checks c
         ON c.feedId=f.id AND c.url=f.url AND c.addressVersion=f.addressVersion
       WHERE f.paused=0 AND
         CASE WHEN f.checked=0 THEN 0
              WHEN f.error='' THEN f.checked+?
              WHEN c.retryAt>f.checked THEN c.retryAt
              ELSE f.checked+? END <= ?`,
    )
    .all(15 * minute, unavailableDelay, now)
    .map((row) => row.id);
}

// A feed can be paused and resumed while the same request is in flight.
// In that case the stored URL, checked timestamp and paused flag all match
// again. Invalidate the old request independently of those persisted fields.
const checks = new WeakMap<Library, Map<number, symbol>>();
export function invalidateRefresh(lib: Library, id: number) {
  checks.get(lib)?.delete(id);
}

async function refresh(lib: Library, feed: Feed, load: typeof fetchFeed) {
  const active = checks.get(lib) ?? new Map<number, symbol>();
  checks.set(lib, active);
  const token = Symbol();
  active.set(feed.id, token);
  const current = () => {
    if (active.get(feed.id) !== token) return false;
    const stored = lib.feed(feed.id);
    return (
      stored?.url === feed.url &&
      stored.addressVersion === feed.addressVersion &&
      stored.checked === feed.checked &&
      !stored.paused
    );
  };
  try {
    await loadCurrent(lib, feed, load, current);
  } finally {
    if (active.get(feed.id) === token) active.delete(feed.id);
  }
}

async function loadCurrent(
  lib: Library,
  feed: Feed,
  load: typeof fetchFeed,
  current: () => boolean,
) {
  const https = (url: string) => url.replace(/^http:/, "https:");
  // Old subscriptions often move to a new endpoint advertised on the site.
  const urls = [
    ...new Set([
      https(feed.url),
      feed.url,
      ...(!feed.checked && feed.site ? [https(feed.site)] : []),
    ]),
  ];
  const state = lib.db
    .query<Validators & { failures: number }, [number, string, number]>(
      `SELECT endpoint AS url,etag,modified,failures FROM feed_checks
       WHERE feedId=? AND url=? AND addressVersion=?`,
    )
    .get(feed.id, feed.url, feed.addressVersion ?? 0);
  const previous = state?.url ? state : undefined;
  let reason = "Could not reach this feed.";
  let failure: unknown;
  for (const url of urls) {
    let parsed;
    const validators = url === feed.url ? previous : undefined;
    try {
      parsed = await load(url, true, validators);
    } catch (error) {
      if (!current()) return;
      // A speculative HTTPS upgrade or site discovery can return its own
      // Retry-After. Only the subscribed endpoint can delay that subscription.
      if (url === feed.url) {
        reason = feedFailure(error);
        failure = error;
        if (error instanceof HttpFailure && error.retryAt > Date.now()) break;
      }
      continue;
    }
    // Recheck identity under the same write lock as the update. A 304
    // validates our saved batch, including latestPublished, without replacing it.
    try {
      lib.db
        .transaction(() => {
          if (!current()) return;
          if ("notModified" in parsed) {
            if (!validators || parsed.validators.url !== validators.url)
              throw new Error("Missing feed validators");
            const now = Date.now();
            lib.db
              .query(
                "UPDATE feeds SET checked=?,lastSuccess=?,error='' WHERE id=?",
              )
              .run(now, now, feed.id);
            lib.setCheck(feed, parsed.validators);
          } else lib.saveFeed(feed.id, parsed, { refresh: true });
        })
        .immediate();
      return;
    } catch {
      reason = "Could not save this feed.";
      failure = undefined;
      break;
    }
  }
  lib.db
    .transaction(() => {
      if (!current()) return;
      const now = Date.now();
      const failures = transient(failure)
        ? Math.min((state?.failures ?? 0) + 1, 9)
        : 0;
      const delay = failures
        ? Math.min(5 * minute * 2 ** (failures - 1), unavailableDelay)
        : unavailableDelay;
      const retryAt = Math.max(
        now + delay,
        failure instanceof HttpFailure ? failure.retryAt : 0,
      );
      lib.db
        .query("UPDATE feeds SET checked=?,error=? WHERE id=?")
        .run(now, reason, feed.id);
      lib.setCheck(feed, previous, failures, retryAt);
    })
    .immediate();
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
