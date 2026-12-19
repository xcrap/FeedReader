import type { Article, Feed } from "./common";
import type { Rule, SearchFilter } from "../src/collections";

export const blankFilter: SearchFilter = {
  text: "",
  feed: 0,
  folder: "",
  state: "all",
  scope: "any",
  since: 0,
  until: 0,
};

export function mutedIds(rules: Rule[] = []) {
  const ids = new Set<number>();
  for (const rule of rules) {
    if (rule.enabled && rule.kind === "mute")
      for (const id of rule.ids) ids.add(id);
  }
  return ids;
}

// Keep the full set of text matches. Read and save actions can still be in
// the browser write queue when a search or preview starts.
export function searchCandidates(filter: SearchFilter): SearchFilter {
  return { ...filter, state: "all" };
}

export function matchingStories(
  articles: Article[],
  ids: ReadonlySet<number>,
  state: SearchFilter["state"],
  passed?: ReadonlySet<number>,
) {
  return articles.filter(
    (a) =>
      ids.has(a.id) &&
      (matchesState(a, state) || (state === "unread" && passed?.has(a.id))),
  );
}

export function activeStories(
  articles: Article[],
  sources: Map<number, Feed>,
  muted?: ReadonlySet<number>,
) {
  return articles.filter((a) => {
    const source = sources.get(a.feedId);
    return source && !source.paused && !muted?.has(a.id);
  });
}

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

export function groupStories(
  visible: Article[],
  groups: number[][],
  selected?: number,
) {
  const byId = new Map(visible.map((a) => [a.id, a]));
  const active = groups
    .map((ids) => ids.filter((id) => byId.has(id)))
    .filter((ids) => ids.length > 1);
  const group = selected && active.find((ids) => ids.includes(selected));
  return (group ? [group] : active).flatMap((ids) =>
    ids.map((id) => byId.get(id)!),
  );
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

// A new story can replace a current pick or increase the score of an
// existing duplicate. Until the reader reveals arrivals, keep both the
// previous picks and their order. The timeline hides the pending IDs.
export function digestTimeline(
  articles: Article[],
  sources: Map<number, Feed>,
  groups: number[][],
  now: number,
  pending?: ReadonlySet<number>,
) {
  const next = dailyDigest(articles, sources, duplicateMap(groups), now);
  if (!pending?.size) return next;
  const waiting = new Set(
    articles.filter((a) => pending.has(a.id) && !a.seen).map((a) => a.id),
  );
  if (!waiting.size) return next;
  const existing = dailyDigest(
    articles.filter((a) => !waiting.has(a.id)),
    sources,
    duplicateMap(groups.map((ids) => ids.filter((id) => !waiting.has(id)))),
    now,
  );
  // Keep the new picks at their destination indices so revealing a lower
  // ranked arrival scrolls to it instead of jumping to the first story.
  next.forEach((article, index) => {
    if (waiting.has(article.id)) existing.splice(index, 0, article);
  });
  return existing;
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
