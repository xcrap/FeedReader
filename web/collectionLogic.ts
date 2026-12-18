import type { Article, Feed } from "./common";
import type { SearchFilter } from "../src/collections";

export const blankFilter: SearchFilter = {
  text: "",
  feed: 0,
  folder: "",
  state: "all",
  scope: "any",
  since: 0,
  until: 0,
};

export function matchesState(a: Article, state: SearchFilter["state"]) {
  switch (state) {
    case "saved":
      return !!a.saved;
    case "read":
      return !!a.seen;
    case "unread":
      return !a.seen;
    default:
      return true;
  }
}

export function duplicateMap(groups: number[][]) {
  const result = new Map<number, number[]>();
  for (const group of groups) for (const id of group) result.set(id, group);
  return result;
}

// Editorial variety without external services. Take the strongest story
// from each folder first, then each publisher, before filling any gaps.
export function dailyDigest(
  stories: Article[],
  sources: Map<number, Feed>,
  duplicates: Map<number, number[]>,
  now: number,
) {
  const ranked = stories
    .filter((a) => a.published >= now - 86_400_000 && a.published <= now)
    .map((a) => ({
      article: a,
      score:
        (a.published - now) / 3_600_000 +
        Number(a.image) * 2 +
        Math.min(a.snippet.length / 80, 4) +
        Math.min((duplicates.get(a.id)?.length || 1) - 1, 3) * 2,
    }))
    .sort((a, b) => b.score - a.score || b.article.id - a.article.id);
  const folders = new Set<string>();
  const feeds = new Set<number>();
  const used = new Set<number>();
  const picks: Article[] = [];
  for (const pass of ["folders", "feeds", "fill"]) {
    for (const { article } of ranked) {
      const feed = sources.get(article.feedId);
      if (!feed || feed.paused || used.has(article.id)) continue;
      if (pass === "folders" && folders.has(feed.folder)) continue;
      if (pass !== "fill" && feeds.has(feed.id)) continue;
      picks.push(article);
      used.add(article.id);
      for (const id of duplicates.get(article.id) ?? []) used.add(id);
      folders.add(feed.folder);
      feeds.add(feed.id);
      if (picks.length === 12) return picks;
    }
  }
  return picks;
}

export function dateBound(value: string, end = false) {
  if (!value) return 0;
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year!, month! - 1, day! + Number(end)).getTime();
}

export function localDay(timestamp: number, end = false) {
  if (!timestamp) return "";
  const date = new Date(timestamp - Number(end));
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}
