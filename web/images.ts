import type { Article, Library } from "./common";
import { anchorIndex, folderPosition, preferences } from "./timeline";

export function imageUrl(article: Article, size: "card" | "full") {
  return `/api/images/${article.id}?size=${size}&v=${article.imageVersion ?? ""}`;
}

// Preload a screenful at each folder's reading position. Rotate through
// folders so a large collection cannot monopolize the browser's queue.
export function folderCovers({ articles, feeds }: Library) {
  const screenSize = 12;
  const folders = new Map(feeds.map((f) => [f.id, f.folder]));
  const groups = new Map<string, Article[]>();
  for (const article of articles) {
    const folder = folders.get(article.feedId);
    if (!folder) continue;
    const group = groups.get(folder) ?? [];
    group.push(article);
    groups.set(folder, group);
  }
  const screens: string[][] = [];
  for (const [folder, group] of groups) {
    const prefs = preferences(folder);
    if (prefs.layout === "compact") continue;
    const archived = group.every((a) => a.seen);
    const rows =
      prefs.unread && !archived ? group.filter((a) => !a.seen) : group;
    if (prefs.reverse) rows.reverse();
    const position = archived ? { top: 0 } : folderPosition(folder, prefs);
    const start = Math.max(
      0,
      anchorIndex(
        position,
        rows.map((a) => a.id),
      ),
    );
    const screen = rows.slice(start, start + screenSize).filter((a) => a.image);
    if (screen.length) screens.push(screen.map((a) => imageUrl(a, "card")));
  }
  const urls: string[] = [];
  for (let i = 0; i < screenSize; i++) {
    for (const screen of screens) {
      if (screen[i]) urls.push(screen[i]);
      if (urls.length === 96) return urls;
    }
  }
  return urls;
}

// Keep downloads independent of mounted story elements. Once complete,
// the browser's private HTTP cache owns the image, not the React tree.
export function imageQueue() {
  const recent = new Map<string, number>();
  const pending = new Set<string>();
  const active = new Set<HTMLImageElement>();
  function pump() {
    for (const url of pending) {
      if (active.size >= 2) return;
      pending.delete(url);
      const img = new Image();
      active.add(img);
      img.fetchPriority = "low";
      img.decoding = "async";
      img.onload = img.onerror = () => {
        active.delete(img);
        pump();
      };
      img.src = url;
    }
  }
  return (library: Library) => {
    const network = (
      navigator as Navigator & { connection?: { saveData?: boolean } }
    ).connection;
    if (network?.saveData) return;
    const now = Date.now();
    for (const [url, time] of recent) {
      if (now - time > 10 * 60_000 || recent.size > 256) recent.delete(url);
    }
    for (const url of folderCovers(library)) {
      if (recent.has(url)) continue;
      recent.set(url, now);
      pending.add(url);
    }
    pump();
  };
}
