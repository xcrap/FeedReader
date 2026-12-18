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

async function refresh(lib: Library, feed: Feed) {
  const https = (url: string) => url.replace(/^http:/, "https:");
  // Old subscriptions often move to a new endpoint advertised on the site.
  const urls = [
    ...new Set([
      https(feed.url),
      feed.url,
      ...(!feed.checked && feed.site ? [https(feed.site)] : []),
    ]),
  ];
  for (const url of urls) {
    try {
      const parsed = await fetchFeed(url);
      lib.saveFeed(feed.id, parsed);
      return;
    } catch {
      /* Continue with the next advertised location. */
    }
  }
  lib.db
    .query("UPDATE feeds SET checked=?,error=? WHERE id=?")
    .run(Date.now(), "Feed unavailable", feed.id);
}

export function synchronizer(lib: Library) {
  const pending = new Set<number>();
  let running: Promise<void> | undefined;
  function start(ids = lib.feeds().map((f) => f.id)) {
    for (const id of ids) pending.add(id);
    return (running ??= (async () => {
      while (pending.size) {
        const batch = [...pending];
        pending.clear();
        await pool(batch, 6, async (id) => {
          const f = lib.feed(id);
          if (f) await refresh(lib, f);
        });
      }
    })().finally(() => (running = undefined)));
  }
  return { start, busy: () => Boolean(running) };
}
