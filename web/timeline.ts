import { useLayoutEffect, useRef, useState } from "react";
import { syncSetting } from "./sync";
import type { Article, Feed, Library } from "./common";

export type Preferences = {
  layout: "list" | "grid" | "compact" | "grid5";
  reverse: boolean;
  unread: boolean;
  autoRead: boolean;
};

function read<T>(key: string, fallback: T): T {
  try {
    return (
      JSON.parse(localStorage.getItem("feedreader:" + key) || "null") ??
      fallback
    );
  } catch {
    return fallback;
  }
}
function store(key: string, value: unknown) {
  try {
    localStorage.setItem("feedreader:" + key, JSON.stringify(value));
  } catch {
    // Browsers can disable site storage. Reading should still work.
  }
  syncSetting(key, value);
}
// Older versions wrote unread:false even when only the layout changed.
// Keep the old value for individual feeds and track explicit choices from now on.
type StoredPreferences = Partial<Omit<Preferences, "layout">> & {
  layout?: Preferences["layout"] | "masonry";
  unreadOnly?: boolean;
};
export function defaultAutoRead() {
  return read<boolean>("autoRead", true) !== false;
}
export function setDefaultAutoRead(enabled: boolean) {
  store("autoRead", enabled);
}
export function hasAutoReadOverride(folder: string) {
  return (
    typeof read<StoredPreferences>("folder:" + folder, {}).autoRead ===
    "boolean"
  );
}
export function preferences(
  folder: string,
  individualFeed = false,
): Preferences {
  let layout = "list";
  try {
    layout = localStorage.getItem("layout") || layout;
  } catch {}
  const prefs = folder ? read<StoredPreferences>("folder:" + folder, {}) : {};
  // Preserve existing folder and global choices after replacing the staggered layout.
  const stored = prefs.layout || layout;
  const view = stored === "masonry" ? "grid5" : stored;
  return {
    layout:
      view === "grid" || view === "compact" || view === "grid5" ? view : "list",
    reverse: prefs.reverse === true,
    unread:
      prefs.unreadOnly ?? (individualFeed ? prefs.unread === true : !!folder),
    autoRead:
      typeof prefs.autoRead === "boolean" ? prefs.autoRead : defaultAutoRead(),
  };
}
export function savePreferences(
  folder: string,
  prefs: Preferences,
  filterChanged = true,
  autoReadChange: "set" | "keep" | "reset" = "set",
) {
  if (folder) {
    const key = "folder:" + folder;
    const previous = read<StoredPreferences>(key, {});
    store(key, {
      ...prefs,
      // Changing layout must not turn an inherited value into an override.
      autoRead:
        autoReadChange === "keep"
          ? previous.autoRead
          : autoReadChange === "set"
            ? prefs.autoRead
            : undefined,
      unread: previous.unread,
      unreadOnly: filterChanged ? prefs.unread : previous.unreadOnly,
    });
  } else {
    try {
      localStorage.setItem("layout", prefs.layout);
    } catch {}
  }
}
export function folderOf(view: string, feeds: Feed[]) {
  if (view.startsWith("folder:")) return view.slice(7);
  if (view.startsWith("feed:"))
    return feeds.find((f) => "feed:" + f.id === view)?.folder || "";
  return "";
}
export function lastView(feeds: Feed[], smartIds: number[] = []) {
  const view = read("view", "today");
  if (
    [
      "today",
      "all",
      "saved",
      "history",
      "digest",
      "duplicates",
      "muted",
    ].includes(view) ||
    smartIds.some((id) => "smart:" + id === view) ||
    feeds.some((f) => "feed:" + f.id === view || "folder:" + f.folder === view)
  )
    return view;
  return "today";
}

// Fragment links can resume a folder in another tab. Resolve their IDs
// only inside the signed-in library.
export function folderStory(hash: string, library: Library) {
  const match = /^#story\/(\d+)$/.exec(hash);
  if (!match) return;
  const article = library.articles.find((a) => a.id === Number(match[1]));
  const feed = article && library.feeds.find((f) => f.id === article.feedId);
  if (article && feed) return { view: "folder:" + feed.folder, id: article.id };
}

// Decide on entry. Recomputing this on every scroll would remove the last
// screen as soon as the reader reached the bottom.
export type FolderVisit = "timeline" | "caughtUp" | "archives";
export function isInbox(view: string) {
  return view === "today" || view === "all";
}
export function hasArchives(view: string) {
  return isInbox(view) || view.startsWith("folder:");
}

export function visibleArticles(
  articles: Article[],
  visit: FolderVisit,
  unread: boolean,
  passed: ReadonlySet<number>,
) {
  if (visit === "caughtUp") return [];
  if (visit === "archives") return articles.filter((a) => a.seen);
  return articles.filter((a) => !unread || !a.seen || passed.has(a.id));
}
export function folderVisit(
  view: string,
  library: Library,
  linkedId?: number,
  midnight = new Date().setHours(0, 0, 0, 0),
): FolderVisit {
  if (!hasArchives(view)) return "timeline";
  const feeds = new Map(
    library.feeds.filter((f) => !f.paused).map((f) => [f.id, f]),
  );
  const items = selection(
    library.articles.filter((a) => feeds.has(a.feedId)),
    feeds,
    view,
    midnight,
    "",
  );
  if (linkedId && items.some((a) => a.id === linkedId && a.seen))
    return "archives";
  return items.length && items.every((a) => a.seen) ? "caughtUp" : "timeline";
}

// Search and bulk actions always operate on the same collection.
export function selection(
  articles: Article[],
  feeds: Map<number, Feed>,
  view: string,
  midnight: number,
  query: string,
) {
  const within = articles.filter((a) => {
    if (view === "today") return a.published >= midnight;
    if (view === "saved") return !!a.saved;
    if (view === "history") return !!a.opened;
    if (view.startsWith("folder:"))
      return feeds.get(a.feedId)?.folder === view.slice(7);
    if (view.startsWith("feed:")) return a.feedId === Number(view.slice(5));
    return view === "all";
  });
  if (view === "saved") within.sort((a, b) => b.saved - a.saved);
  if (view === "history") within.sort((a, b) => b.opened - a.opened);
  return query
    ? within.filter((a) =>
        [a.title, a.snippet, feeds.get(a.feedId)?.title]
          .join(" ")
          .toLowerCase()
          .includes(query),
      )
    : within;
}
export type Snapshot = Library & { pending: Set<number> };
export function mergeLibrary(
  before: Snapshot,
  after: Library,
  reveal: boolean,
): Snapshot {
  const pending = new Set<number>();
  if (!reveal && before.articles.length) {
    const visible = new Set(
      before.articles.filter((a) => !before.pending.has(a.id)).map((a) => a.id),
    );
    for (const { id } of after.articles) if (!visible.has(id)) pending.add(id);
  }
  return { ...after, pending };
}

export const batchSize = 40;
type Position = {
  top: number;
  id?: number;
  offset?: number;
  next?: number;
  slide?: number;
};
function positionKey(
  view: string,
  unread: boolean,
  reverse: boolean,
  midnight = 0,
) {
  return (
    "position:" +
    JSON.stringify([view, unread, reverse, view === "today" ? midnight : 0])
  );
}
export function folderPosition(folder: string, prefs: Preferences) {
  return read<Position>(
    positionKey("folder:" + folder, prefs.unread, prefs.reverse),
    { top: 0 },
  );
}
export function anchorIndex(position: Position, order: number[]) {
  const index = position.id ? order.indexOf(position.id) : -1;
  return index < 0 && position.next ? order.indexOf(position.next) : index;
}
// Leave at least one full batch below the anchor. Near the end of the
// rendered list the browser would otherwise clamp the requested scroll offset.
export function restoreLimit(index: number) {
  return index < 0
    ? batchSize
    : (Math.floor(index / batchSize) + 2) * batchSize;
}
export function visibleStory(root: HTMLElement) {
  const rows = root.getElementsByTagName("article");
  const edge = root.getBoundingClientRect().top;
  let low = 0,
    high = rows.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (rows[mid]!.getBoundingClientRect().bottom <= edge) low = mid + 1;
    else high = mid;
  }
  return rows[low];
}
function position(root: HTMLElement, slide: number): Position {
  const top = root.scrollTop;
  const row = top > 0 && visibleStory(root);
  if (!row) return { top, slide };
  return {
    top,
    slide,
    id: Number(row.dataset.articleId),
    offset: row.getBoundingClientRect().top - root.getBoundingClientRect().top,
    next:
      Number(row.nextElementSibling?.getAttribute("data-article-id")) ||
      undefined,
  };
}

export function useTimeline(
  view: string,
  query: string,
  unread: boolean,
  reverse: boolean,
  order: number[],
  storyCount: number,
  slide: number,
  setSlide: (n: number) => void,
  midnight: number,
  visit: FolderVisit,
) {
  const page = useRef<HTMLElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const lastTop = useRef(0);
  const restore = useRef<Position | null>(null);
  const restoringReader = useRef(false);
  const readerTarget = useRef<{
    key: string;
    query: string;
    row?: HTMLElement;
  } | null>(null);
  const baseline = useRef({ key: "", top: 0, slide: 0 });
  const key =
    positionKey(view, unread, reverse, midnight) +
    (visit === "timeline" ? "" : ":" + visit);
  // Don't briefly mount the previous folder's entire list in the new one.
  // Even a single render can start hundreds of unnecessary image requests.
  const [batch, setBatch] = useState({ key, query, limit: batchSize });
  const limit =
    batch.key === key && batch.query === query ? batch.limit : batchSize;
  const hasMore = storyCount > limit;
  function remember() {
    if (
      !view ||
      query ||
      visit !== "timeline" ||
      !page.current ||
      restore.current
    )
      return;
    if (view === "offline" || view === "advanced") return;
    const top = page.current.scrollTop;
    // A background tab leaving the page must not overwrite progress from
    // another device when nothing has moved since restoration.
    if (
      baseline.current.key === key &&
      baseline.current.top === top &&
      baseline.current.slide === slide
    )
      return;
    baseline.current = { key, top, slide };
    store(key, position(page.current, slide));
  }
  function jump(id?: number, fromReader = false, next?: number) {
    restore.current = { top: 0, id, next, offset: 16 };
    restoringReader.current = fromReader;
    readerTarget.current = null;
  }
  function focusAfterReader() {
    const root = page.current;
    const target = readerTarget.current;
    readerTarget.current = null;
    if (
      !root ||
      !target ||
      target.key !== key ||
      target.query !== query ||
      document.querySelector("dialog[open]")
    )
      return;
    // The opening headline may be many screens away after keyboard navigation.
    // A refresh can also remove the chosen row during the exit animation.
    const row = target.row?.isConnected ? target.row : visibleStory(root);
    const headline = row?.querySelector<HTMLButtonElement>("h3 button");
    (headline ?? root).focus({ preventScroll: true });
  }

  useLayoutEffect(() => {
    if (!view) return;
    if (
      view !== "offline" &&
      view !== "advanced" &&
      read<string>("view", "") !== view
    )
      store("view", view);
    const linked = /^#story\/(\d+)$/.exec(location.hash);
    const id = Number(linked?.[1]);
    const target: Position = query
      ? { top: 0 }
      : linked && order.includes(id)
        ? { top: 0, id, offset: 16 }
        : (restore.current ??
          (visit === "timeline"
            ? read<Position>(key, { top: 0 })
            : { top: 0 }));
    if (linked)
      history.replaceState(null, "", location.pathname + location.search);
    baseline.current = { key: "", top: 0, slide: 0 };
    restore.current = target;
    setSlide(target.slide || 0);
    const index = anchorIndex(target, order);
    setBatch({ key, query, limit: restoreLimit(index) });
  }, [key, query]);

  // Expand far enough to mount the saved row before measuring it. A programmatic
  // jump must never mark the rows above the destination as read.
  useLayoutEffect(() => {
    const root = page.current,
      target = restore.current;
    if (!root || !target) return;
    const index = anchorIndex(target, order);
    if (slide !== (target.slide || 0) && target.slide !== undefined) return;
    if (restoreLimit(index) > limit && limit < storyCount) {
      setBatch({ key, query, limit: restoreLimit(index) });
      return;
    }
    const row =
      index >= 0 ? root.getElementsByTagName("article")[index] : undefined;
    if (row) {
      const rect = row.getBoundingClientRect(),
        bounds = root.getBoundingClientRect();
      if (
        !restoringReader.current ||
        rect.top < bounds.top ||
        rect.bottom > bounds.bottom
      ) {
        const offset = order[index] === target.id ? (target.offset ?? 0) : 0;
        root.scrollTop +=
          rect.top - bounds.top - Math.max(offset, 1 - rect.height);
      }
    } else if (!restoringReader.current) {
      root.scrollTop = target.id ? 0 : target.top;
    }
    if (restoringReader.current) readerTarget.current = { key, query, row };
    restoringReader.current = false;
    restore.current = null;
    lastTop.current = root.scrollTop;
    if (!baseline.current.key)
      baseline.current = { key, top: root.scrollTop, slide };
  });

  useLayoutEffect(() => {
    const root = page.current;
    if (!root || !view || query) return;
    let timer: ReturnType<typeof setTimeout>;
    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(remember, 160);
    }
    root.addEventListener("scroll", schedule);
    window.addEventListener("pagehide", remember);
    return () => {
      clearTimeout(timer);
      root.removeEventListener("scroll", schedule);
      window.removeEventListener("pagehide", remember);
    };
  }, [key, query, slide]);

  useLayoutEffect(() => {
    const root = page.current,
      target = end.current;
    if (!root || !target || !hasMore) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting && target === end.current)
          setBatch((current) =>
            current.key === key &&
            current.query === query &&
            current.limit === limit
              ? { key, query, limit: limit + batchSize }
              : current,
          );
      },
      { root, rootMargin: "0px 0px 1600px 0px" },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [limit, hasMore, key, query]);
  return {
    page,
    end,
    lastTop,
    limit,
    hasMore,
    jump,
    remember,
    focusAfterReader,
  };
}

export function removedView(view: string, feeds: Feed[]) {
  if (view.startsWith("folder:"))
    return !feeds.some((f) => !f.paused && f.folder === view.slice(7));
  if (view.startsWith("feed:"))
    return !feeds.some((f) => f.id === Number(view.slice(5)));
  return false;
}

export function nextUnreadFolder(
  current: string,
  folders: string[],
  feeds: Feed[],
  counts: Map<number, number[]>,
) {
  const next = folders.indexOf(current) + 1;
  for (const name of folders.slice(next).concat(folders.slice(0, next))) {
    if (name === current) continue;
    const unread = feeds.reduce(
      (n, f) =>
        n +
        (!f.paused && f.folder === name ? counts.get(f.id)?.length || 0 : 0),
      0,
    );
    if (unread) return { name, unread };
  }
}
export function incomingArticles(matching: Article[], pending: Set<number>) {
  return matching.filter((a) => pending.has(a.id) && !a.seen);
}

// Only defer arrivals when there's something on screen worth keeping still.
export function showArrivals({
  manual,
  inArchives,
  visible,
  reading,
}: {
  manual: boolean;
  inArchives: boolean;
  visible: number;
  reading: boolean;
}) {
  return !inArchives && !reading && (manual || visible === 0);
}
