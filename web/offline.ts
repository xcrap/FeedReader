import { previousNamespace } from "../src/legacy";
import { api, type Action, type Article, type Feed } from "./common";
import { imageUrl } from "./images";
import { clearReadingCache } from "./sync";
import { clearPendingWrites, correctClock } from "./writes";
import {
  validChange,
  type ArticleState,
  type Change,
} from "../src/articleChanges";

const downloads = "feedreader-downloads";
const key = "feedreader:offline-actions";
const entry = (id: number) => "/.feedreader/article/" + id;
export type Account = {
  email: string;
  name?: string;
  expires: number;
  offline?: boolean;
};
export type Download = { article: Article; feed: Feed };
type DownloadBody = {
  body: string;
  embeddedCover: boolean;
  offlineFull: boolean;
};
export const logoutKey = "feedreader:signed-out";
export async function clearDownloads(signOut = true) {
  clearReadingCache();
  clearPendingWrites();
  try {
    localStorage.removeItem(key);
    if (signOut) localStorage.setItem(logoutKey, String(Date.now()));
  } catch {}
  if ("caches" in window) {
    await caches.delete(downloads).catch(() => {});
    await caches.delete(previousNamespace + "-downloads").catch(() => {});
  }
}
export async function downloaded(user: Account) {
  const copies = new Map<number, Download>();
  if (!("caches" in window) || !(await caches.has(downloads))) return copies;
  const cache = await caches.open(downloads);
  const previous = await (await cache.match("/.feedreader/account"))?.json();
  if (!previous) return copies; // First download still running
  if (
    !user.email ||
    previous.email !== user.email ||
    !previous.expires ||
    previous.expires <= Date.now() ||
    previous.expires !== user.expires
  ) {
    await caches.delete(downloads);
    return copies;
  }
  const entries = (await cache.keys()).filter((req) =>
    new URL(req.url).pathname.startsWith("/.feedreader/article/"),
  );
  await Promise.all(
    entries.map(async (req) => {
      const row = await (await cache.match(req))?.json();
      if (row?.article && row.feed) copies.set(row.article.id, row);
    }),
  );
  localChanges(Array.from(copies.values(), (copy) => copy.article));
  return copies;
}
export async function downloadBody(id: number): Promise<DownloadBody> {
  const cache = await caches.open(downloads);
  const account = await (await cache.match("/.feedreader/account"))?.json();
  if (
    !account?.expires ||
    account.expires <= Date.now() ||
    !(await cache.match(entry(id)))
  )
    throw Error("Offline copy unavailable.");
  const path = "/api/articles/" + id;
  const result = await (await cache.match(path))?.json();
  if (typeof result?.body !== "string")
    throw Error("Offline copy unavailable.");
  // Older full copies only recorded the version with a second cache key.
  return {
    ...result,
    offlineFull: result.offlineFull ?? !!(await cache.match(path + "/full")),
  };
}
export function localLibrary(
  copies: Map<number, Download>,
  articles: Article[],
) {
  const live = new Map(articles.map((a) => [a.id, a]));
  const rows = Array.from(copies.values(), ({ article }) => {
    const item = live.get(article.id);
    return item
      ? { ...article, seen: item.seen, saved: item.saved, opened: item.opened }
      : { ...article };
  });
  // Both sources already include replay at load time. An action newer than
  // the stored queue may still be in flight in the optimistic workspace.
  return rows.sort((a, b) => b.published - a.published || b.id - a.id);
}
async function remove(cache: Cache, id: number) {
  const match = new RegExp("^/api/(articles|images)/" + id + "(/|$)");
  for (const req of await cache.keys())
    if (match.test(new URL(req.url).pathname)) await cache.delete(req);
  await cache.delete(entry(id));
}
export async function toggleDownload(
  user: Account,
  article: Article,
  feed: Feed,
  full = false,
) {
  if (!("serviceWorker" in navigator) || !("caches" in window))
    throw Error("Offline storage is disabled in this browser.");
  const cache = await caches.open(downloads);
  if (await cache.match(entry(article.id))) {
    await remove(cache, article.id);
    return "Offline copy removed";
  }
  if (user.offline || !user.expires || user.expires <= Date.now())
    throw Error("Reconnect to download this story.");
  await navigator.serviceWorker.register("/worker.js", {
    updateViaCache: "none",
  });
  await Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) =>
      setTimeout(
        () => reject(new Error("Could not prepare offline reading.")),
        15000,
      ),
    ),
  ]);
  const path = "/api/articles/" + article.id;
  const response = await fetch(path + (full ? "/full" : ""));
  if (!response.ok) throw Error("Could not download this story.");
  const body = await response.json();
  const doc = new DOMParser().parseFromString(body.body, "text/html");
  const photos = new Set(
    [...doc.images]
      .map((img) => img.getAttribute("src") || "")
      .filter((src) => src.startsWith("/api/images/" + article.id + "/")),
  );
  if (article.image) {
    photos.add(imageUrl(article, "card"));
    photos.add(imageUrl(article, "full"));
  }
  let missing = 0;
  try {
    const queue = [...photos];
    await Promise.all(
      Array.from({ length: 3 }, async () => {
        while (queue.length) {
          const src = queue.pop()!;
          const res = await fetch(src).catch(() => null);
          if (res?.ok && res.headers.get("content-type")?.startsWith("image/"))
            await cache.put(src, res);
          else missing++;
        }
      }),
    );
    const current = await api<Account>("me");
    if (
      current.offline ||
      current.email !== user.email ||
      current.expires !== user.expires
    )
      throw Error();
    await cache.put(path, Response.json({ ...body, offlineFull: full }));
    if (full) await cache.put(path + "/full", Response.json(body));
    await cache.put(
      "/.feedreader/account",
      Response.json({
        name: user.name,
        email: user.email,
        expires: user.expires,
      }),
    );
    // Do not retain subscription URLs, which may contain a private token.
    await cache.put(
      entry(article.id),
      Response.json({ article, feed: { ...feed, site: "", url: "" } }),
    );
    return missing
      ? "Saved offline. Some images were unavailable."
      : "Saved for offline reading";
  } catch {
    await remove(cache, article.id);
    throw Error(
      "Could not save an offline copy. Check your connection and storage.",
    );
  }
}

export function offlineActions(): Change[] {
  try {
    const records = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(records) ? records.filter(validChange) : [];
  } catch {
    return [];
  }
}
// Keep a downloaded story in sync even after an online action has left the
// replay queue. Preserve the saved image URLs and the downloaded body.
async function updateCopies(change: Change, states: ArticleState[]) {
  if (
    typeof window === "undefined" ||
    !("caches" in window) ||
    !(await caches.has(downloads))
  )
    return;
  const cache = await caches.open(downloads);
  const ids = new Set(change.ids);
  const current = new Map(states.map((row) => [row.id, row]));
  // A single click should not enumerate every cached photo.
  const entries =
    ids.size < 20
      ? [...ids].map((id) => new Request(new URL(entry(id), location.origin)))
      : await cache.keys();
  for (const key of entries) {
    const id = Number(
      /^\/\.feedreader\/article\/(\d+)$/.exec(new URL(key.url).pathname)?.[1],
    );
    if (!ids.has(id)) continue;
    const copy = await (await cache.match(key))?.json();
    if (copy?.article) {
      // A newer change on another device may have superseded the replay.
      const state = current.get(id);
      if (state) Object.assign(copy.article, state);
      else applyChange(copy.article, change.action, change.updated);
      await cache.put(key, Response.json(copy));
    }
  }
}
async function commit(change: Change, replaying = false) {
  const send = () =>
    api<{ states?: ArticleState[] }>("articles", "PATCH", change);
  const { states } = await send().catch((error) => {
    // A changed device clock may put offline actions in the future. Preserve
    // their spacing and IDs, persisting the correction before the first retry.
    const now = error?.serverTime;
    if (
      !Number.isSafeInteger(now) ||
      !change.updated ||
      change.updated <= now + 60000
    )
      throw error;
    const queue = replaying ? offlineActions() : [];
    const latest = queue.reduce(
      (max, item) => Math.max(max, item.updated ?? 0),
      change.updated,
    );
    const shift = correctClock(now, latest);
    for (const item of queue)
      if (item.updated && item.updated > now + 60000)
        item.updated = Math.max(1, item.updated - shift);
    if (queue.length) localStorage.setItem(key, JSON.stringify(queue));
    change.updated = Math.max(1, change.updated - shift);
    return send();
  });
  await updateCopies(change, states ?? []).catch(() => {});
}
// Coordinate tabs when a connection returns so two windows cannot replay
// the same action after a newer Undo.
function withLock<T>(task: () => Promise<T>) {
  if (typeof navigator !== "undefined" && navigator.locks)
    return navigator.locks.request(key, task);
  return task();
}
export async function sendChange(change: Change) {
  try {
    if (offlineActions().length) await syncChanges();
    await commit(change);
  } catch (error) {
    if (
      !(error instanceof TypeError) ||
      !("caches" in window) ||
      !(await caches.has(downloads))
    )
      throw error;
    await withLock(async () => {
      const queue = offlineActions();
      queue.push(change);
      localStorage.setItem(key, JSON.stringify(queue));
    });
  }
}
// Keep replay ordered even when a reconnect, a poll and a new action coincide.
let replay: Promise<void> | undefined;
export function syncChanges() {
  if (!offlineActions().length) return Promise.resolve();
  return (replay ??= withLock(drain).finally(() => {
    replay = undefined;
  }));
}
async function drain() {
  for (;;) {
    const first = offlineActions()[0];
    if (!first) return;
    await commit(first, true);
    const queue = offlineActions();
    if (JSON.stringify(queue[0]) === JSON.stringify(first)) {
      queue.shift();
      if (queue.length) localStorage.setItem(key, JSON.stringify(queue));
      else localStorage.removeItem(key);
    }
  }
}
export function localChanges(articles: Article[]) {
  const queued = offlineActions();
  if (!queued.length) return;
  const byId = new Map(articles.map((a) => [a.id, a]));
  for (const { ids, action, updated } of queued)
    for (const id of ids) {
      const row = byId.get(id);
      if (!row) continue;
      applyChange(row, action, updated);
    }
}
export function applyChange(
  row: Article,
  action: Action,
  updated = Date.now(),
) {
  if (action === "open" || action === "read" || action === "unread")
    row.seen = Number(action !== "unread");
  if (action === "open" || action === "history") row.opened = updated;
  if (action === "save" || action === "unsave")
    row.saved = action === "save" ? updated : 0;
}
