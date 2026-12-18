import { api, type Action, type Article, type Feed } from "./common";
import { imageUrl } from "./images";

const downloads = "folio-downloads";
const key = "folio:offline-actions";
const entry = (id: number) => "/.folio/article/" + id;
export type Account = {
  email: string;
  name?: string;
  expires: number;
  offline?: boolean;
};
type Change = { ids: number[]; action: Action };
export async function clearDownloads() {
  try {
    localStorage.removeItem(key);
  } catch {}
  if ("caches" in window) await caches.delete(downloads);
}
export async function downloaded(user: Account) {
  if (!("caches" in window) || !(await caches.has(downloads)))
    return new Set<number>();
  const cache = await caches.open(downloads);
  const previous = await (await cache.match("/.folio/account"))?.json();
  // The first download may still be saving its images during a poll.
  if (!previous) return new Set<number>();
  if (
    !user.email ||
    previous?.email !== user.email ||
    previous.expires <= Date.now()
  ) {
    await clearDownloads();
    return new Set<number>();
  }
  return new Set(
    (await cache.keys())
      .map((req) =>
        Number(
          /^\/\.folio\/article\/(\d+)$/.exec(new URL(req.url).pathname)?.[1],
        ),
      )
      .filter(Number.isSafeInteger),
  );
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
    await cache.put(path, Response.json(body));
    if (full) await cache.put(path + "/full", Response.json(body));
    await cache.put(
      "/.folio/account",
      Response.json({
        name: user.name,
        email: user.email,
        expires: user.expires,
      }),
    );
    await cache.put(entry(article.id), Response.json({ article, feed }));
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
    return Array.isArray(records) ? records : [];
  } catch {
    return [];
  }
}
// Keep a downloaded story in sync even after an online action has left the
// replay queue. Preserve the saved image URLs and the downloaded body.
async function updateCopies(change: Change) {
  if (
    typeof window === "undefined" ||
    !("caches" in window) ||
    !(await caches.has(downloads))
  )
    return;
  const cache = await caches.open(downloads);
  const ids = new Set(change.ids);
  for (const key of await cache.keys()) {
    const id = Number(
      /^\/\.folio\/article\/(\d+)$/.exec(new URL(key.url).pathname)?.[1],
    );
    if (!ids.has(id)) continue;
    const copy = await (await cache.match(key))?.json();
    if (copy?.article) {
      applyChange(copy.article, change.action);
      await cache.put(key, Response.json(copy));
    }
  }
}
async function commit(change: Change) {
  await api("articles", "PATCH", change);
  await updateCopies(change).catch(() => {});
}
export async function sendChange(change: Change) {
  try {
    await syncChanges();
    await commit(change);
  } catch (error) {
    if (
      !(error instanceof TypeError) ||
      !("caches" in window) ||
      !(await caches.has(downloads))
    )
      throw error;
    const queue = offlineActions();
    queue.push(change);
    localStorage.setItem(key, JSON.stringify(queue));
  }
}
// Keep replay ordered even when a reconnect, a poll and a new action coincide.
let replay: Promise<void> | undefined;
export function syncChanges() {
  return (replay ??= drain().finally(() => {
    replay = undefined;
  }));
}
async function drain() {
  for (;;) {
    const first = offlineActions()[0];
    if (!first) return;
    await commit(first);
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
  for (const { ids, action } of queued)
    for (const id of ids) {
      const row = byId.get(id);
      if (!row) continue;
      applyChange(row, action);
    }
}
function applyChange(row: Article, action: Action) {
  if (action === "open" || action === "read" || action === "unread")
    row.seen = Number(action !== "unread");
  if (action === "open") row.opened = Date.now();
  if (action === "save" || action === "unsave")
    row.saved = action === "save" ? Date.now() : 0;
}
