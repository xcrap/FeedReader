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
export type Download = { article: Article; feed: Feed; full?: boolean };
export const copiesChanged = "feedreader:copies-changed";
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
      if (row?.article && row.feed)
        copies.set(row.article.id, {
          ...row,
          full: await savedFull(cache, "/api/articles/" + row.article.id),
        });
    }),
  );
  localChanges(Array.from(copies.values(), (copy) => copy.article));
  return copies;
}
// Check the metadata without decoding every story on library startup. Older
// copies used a second cache entry, then an explicit field on the main body.
async function savedFull(cache: Cache, path: string) {
  const saved = await cache.match(path);
  if (!saved) return false;
  const version = saved.headers.get("X-FeedReader-Version");
  if (version) return version === "full";
  return (
    (await saved.json()).offlineFull ?? !!(await cache.match(path + "/full"))
  );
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
const sameState = (a: ArticleState, b: ArticleState) =>
  a.saved === b.saved && a.seen === b.seen && a.opened === b.opened;

// Persist changes made on another device. Only touch changed metadata on a
// fresh online snapshot. Preserve the explicitly downloaded text and photo.
export async function syncDownloadedState(
  copies: Map<number, Download>,
  articles: Article[],
) {
  if (!copies.size) return copies;
  const changes: ArticleState[] = [];
  for (const { id, seen, saved, opened } of articles) {
    const copy = copies.get(id);
    if (!copy) continue;
    const state = { id, seen, saved, opened };
    if (!sameState(copy.article, state)) changes.push(state);
  }
  if (!changes.length) return copies;
  const queued = new Set(offlineActions().flatMap((change) => change.ids));
  let next = copies;
  try {
    if (!(await caches.has(downloads))) return copies;
    const cache = await caches.open(downloads);
    const reconcile = async (state: ArticleState) => {
      const { id } = state;
      if (queued.has(id)) return;
      const previous = copies.get(id)!;
      const update = async () => {
        const row = await (await cache.match(entry(id)))?.json();
        if (!row?.article) return;
        // A tab may have acted while this snapshot was in flight. Compare
        // inside the write lock so a stale response cannot undo its choice.
        if (!sameState(row.article, state)) {
          if (!sameState(row.article, previous.article)) return;
          Object.assign(row.article, state);
          await cache.put(entry(id), Response.json(row));
        }
        if (next === copies) next = new Map(copies);
        next.set(id, {
          ...previous,
          article: { ...previous.article, ...state },
        });
      };
      if (navigator.locks) await navigator.locks.request(entry(id), update);
      else await update();
    };
    for (let i = 0; i < changes.length; i += 8)
      await Promise.allSettled(changes.slice(i, i + 8).map(reconcile));
  } catch {
    // Unavailable storage should not prevent online reading.
  }
  return next;
}

async function remove(cache: Cache, id: number) {
  const match = new RegExp("^/api/(articles|images)/" + id + "(/|$)");
  for (const req of await cache.keys())
    if (match.test(new URL(req.url).pathname)) await cache.delete(req);
  await cache.delete(entry(id));
}
export type DownloadAction = "save" | "saveFull" | "upgrade" | "remove";
export async function changeDownload(
  user: Account,
  article: Article,
  feed: Feed,
  action: DownloadAction,
  latest: () => Article | undefined,
) {
  if (!("serviceWorker" in navigator) || !("caches" in window))
    throw Error("Offline storage is disabled in this browser.");
  const run = () => storeDownload(user, article, feed, action, latest);
  const message = await (navigator.locks
    ? navigator.locks.request(entry(article.id), run)
    : run());
  try {
    localStorage.setItem(copiesChanged, crypto.randomUUID());
  } catch {}
  return message;
}

async function storeDownload(
  user: Account,
  article: Article,
  feed: Feed,
  action: DownloadAction,
  latest: () => Article | undefined,
) {
  const cache = await caches.open(downloads);
  const existing = await cache.match(entry(article.id));
  const path = "/api/articles/" + article.id;
  const full = action === "saveFull" || action === "upgrade";
  if (action === "remove") {
    await remove(cache, article.id);
    return "Offline copy removed";
  }
  // Saving a digest twice, even from different tabs, must never remove stories.
  if (existing && (!full || (await savedFull(cache, path))))
    return "Already saved offline";
  if (action === "upgrade" && !existing)
    throw Error("The offline copy was removed.");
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
  const response = await fetch(path + (full ? "/full" : ""));
  if (!response.ok) throw Error("Could not download this story.");
  const body = await response.json();
  if (typeof body?.body !== "string" || (full && !body.body.trim()))
    throw Error("Could not download this story.");
  const doc = new DOMParser().parseFromString(body.body, "text/html");
  const photos = new Set(
    [...doc.images]
      .map((img) => img.getAttribute("src") || "")
      .filter((src) => src.startsWith("/api/images/" + article.id + "/")),
  );
  const cover = existing ? (await existing.json()).article : article;
  if (cover.image) {
    photos.add(imageUrl(cover, "card"));
    photos.add(imageUrl(cover, "full"));
  }
  let missing = 0;
  const added: string[] = [];
  try {
    const queue = [...photos];
    const workers = await Promise.allSettled(
      Array.from({ length: 3 }, async () => {
        while (queue.length) {
          const src = queue.pop()!;
          if (existing && (await cache.match(src))) continue;
          const res = await fetch(src).catch(() => null);
          if (
            res?.ok &&
            res.headers.get("content-type")?.startsWith("image/")
          ) {
            await cache.put(src, res);
            added.push(src);
          } else missing++;
        }
      }),
    );
    if (workers.some((w) => w.status === "rejected")) throw Error();
    const current = await api<Account>("me");
    if (!current.offline && !current.email) {
      await clearDownloads();
      location.reload();
      throw Error();
    }
    if (
      current.offline ||
      current.email !== user.email ||
      current.expires !== user.expires
    )
      throw Error();
    // This atomic put is the commit point for upgrades. Until it succeeds
    // the old body, its metadata and all original photos are still usable.
    await cache.put(
      path,
      Response.json(
        { ...body, offlineFull: full },
        {
          headers: { "X-FeedReader-Version": full ? "full" : "summary" },
        },
      ),
    );
    if (existing)
      return missing
        ? "Full article saved. Some images were unavailable."
        : "Full article saved offline";
    await cache.put(
      "/.feedreader/account",
      Response.json({
        name: user.name,
        email: user.email,
        expires: user.expires,
      }),
    );
    // Do not retain subscription URLs, which may contain a private token.
    const state = latest();
    const copy = state
      ? {
          ...article,
          seen: state.seen,
          opened: state.opened,
          saved: state.saved,
        }
      : article;
    await cache.put(
      entry(article.id),
      Response.json({ article: copy, feed: { ...feed, site: "", url: "" } }),
    );
    return missing
      ? "Saved offline. Some images were unavailable."
      : "Saved for offline reading";
  } catch {
    if (existing) {
      await Promise.all(added.map((src) => cache.delete(src)));
      throw Error("Could not upgrade. Your saved version is unchanged.");
    }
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
    const update = async () => {
      const copy = await (await cache.match(key))?.json();
      if (!copy?.article) return;
      // A newer change on another device may have superseded the replay.
      const state = current.get(id);
      if (state) Object.assign(copy.article, state);
      else applyChange(copy.article, change.action, change.updated);
      await cache.put(key, Response.json(copy));
    };
    if (navigator.locks) await navigator.locks.request(entry(id), update);
    else await update();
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
