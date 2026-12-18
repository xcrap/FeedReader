import type { Library } from "./db";
import { webUrl } from "./network";
import type { fetchFeed } from "./parse";

export function feedAddress(value: unknown) {
  if (typeof value !== "string") return "";
  const url = value.trim();
  if (!url || url.length > 4096) return "";
  return webUrl(/^[a-z][a-z\d+.-]*:/i.test(url) ? url : "https://" + url);
}

type Preview = {
  id: number;
  original: string;
  requested: string;
  data: Awaited<ReturnType<typeof fetchFeed>>;
};

// Keep the exact articles shown for confirmation without fetching a second
// time. Limit the number and lifetime of parsed feeds retained in memory.
export function feedPreviews(lib: Library) {
  const previews = new Map<string, Preview>();
  const duplicate = lib.db.prepare(
    "SELECT 1 FROM feeds WHERE id<>? AND url IN (?,?)",
  );
  function taken(id: number, url: string) {
    return !!duplicate.get(
      id,
      url.replace(/^http:/, "https:"),
      url.replace(/^https:/, "http:"),
    );
  }
  function remember(preview: Preview) {
    if (previews.size >= 3) previews.delete(previews.keys().next().value!);
    const token = crypto.randomUUID();
    previews.set(token, preview);
    setTimeout(() => previews.delete(token), 300_000).unref();
    const { data } = preview;
    return {
      token,
      title: data.title.slice(0, 200),
      titles: data.items
        .toSorted((a, b) => b.published - a.published)
        .slice(0, 3)
        .map((item) => item.title),
    };
  }
  function consume(
    token: string,
    id: number,
    original: string,
    requested: string,
  ) {
    const match = previews.get(token);
    if (
      match?.id !== id ||
      match.original !== original ||
      match.requested !== requested
    )
      return;
    previews.delete(token);
    return match.data;
  }
  return { taken, remember, consume };
}
