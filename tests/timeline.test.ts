import { expect, test } from "bun:test";
import type { Article, Feed } from "../web/common";
import { folderCovers, imageUrl } from "../web/images";
import {
  anchorIndex,
  restoreLimit,
  folderOf,
  folderStory,
  folderVisit,
  isInbox,
  lastView,
  mergeLibrary,
  removedView,
  nextUnreadFolder,
  incomingArticles,
  showArrivals,
  preferences,
  savePreferences,
  selection,
  visibleArticles,
  type Snapshot,
} from "../web/timeline";

const feeds: Feed[] = ["Art", "Art", "Travel"].map((folder, i) => ({
  id: i + 1,
  folder,
  title: "Journal " + i,
  site: "",
  url: "",
  checked: 0,
  lastSuccess: 0,
  error: "",
}));
const byID = new Map(feeds.map((f) => [f.id, f]));
function article(id: number, feedId = 1): Article {
  return {
    id,
    feedId,
    title: "Item " + id,
    snippet: "Sample",
    link: "",
    published: id,
    image: false,
    saved: 0,
    seen: 0,
    opened: 0,
  };
}
test("a folder search and its bulk actions use only matching subscriptions", () => {
  const items = [article(1), article(2, 2), article(3, 3)];
  const matches = (view: string, query = "sample") =>
    selection(items, byID, view, 2, query).map((a) => a.id);
  expect(matches("folder:Art")).toEqual([1, 2]);
  expect(matches("folder:Travel", "journal 1")).toEqual([]);
  expect(matches("folder:Art", "journal 1")).toEqual([2]);
  expect(matches("feed:2")).toEqual([2]);
  expect(matches("feed:4")).toEqual([]);
  expect(matches("today")).toEqual([2, 3]);
  expect(matches("all")).toEqual([1, 2, 3]);
  items[0]!.saved = 12;
  items[2]!.saved = 23;
  expect(matches("saved")).toEqual([3, 1]);
  expect(matches("history")).toEqual([]);
});
test("refresh accumulates only new articles while updating existing read and feed status", () => {
  const original: Snapshot = {
    articles: [article(1)],
    feeds,
    busy: false,
    pending: new Set(),
  };
  const incoming = {
    ...original,
    articles: [article(2), { ...article(1), seen: 1 }],
    busy: true,
  };
  const first = mergeLibrary(original, incoming, false);
  expect([...first.pending]).toEqual([2]);
  expect(first.busy).toBe(true);
  expect(first.articles[1]?.seen).toBe(1);
  const latest = {
    ...incoming,
    articles: [article(3, 3), ...incoming.articles],
    busy: false,
  };
  const next = mergeLibrary(first, latest, false);
  expect([...next.pending]).toEqual([3, 2]);
  expect(
    selection(next.articles, byID, "folder:Art", 0, "")
      .filter((a) => next.pending.has(a.id))
      .map((a) => a.id),
  ).toEqual([2]);
  expect(mergeLibrary(next, latest, true).pending.size).toBe(0);
  expect(
    mergeLibrary({ ...original, articles: [] }, latest, false).pending.size,
  ).toBe(0);
  expect(mergeLibrary(next, incoming, false).pending.has(3)).toBe(false);
});
test("returning to a long timeline follows the article even after another batch arrives", () => {
  const position = { id: 123, next: 124, top: 6000 };
  const order = Array.from({ length: 185 }, (_, i) => i + 1);
  expect(anchorIndex(position, order)).toBe(122);
  expect(anchorIndex(position, [201, 202, ...order])).toBe(124);
  expect(anchorIndex(position, [2, 3, 124])).toBe(2);
  expect(anchorIndex(position, [])).toBe(-1);
});
test("folder preferences persist separately, apply to child feeds and recover from deleted views", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key),
      setItem: (key: string, value: string) => storage.set(key, value),
    },
  });
  try {
    const prefs = {
      layout: "compact",
      autoRead: false,
      unread: true,
      reverse: true,
    } as const;
    savePreferences("Art", prefs);
    expect(preferences(folderOf("feed:1", feeds))).toEqual(prefs);
    expect(preferences(folderOf("folder:Art", feeds))).toEqual(prefs);
    expect(preferences("Travel")).toEqual({
      layout: "list",
      autoRead: true,
      reverse: false,
      unread: true,
    });
    expect(preferences("").unread).toBeFalse();
    storage.set(
      "feedreader:folder:Travel",
      JSON.stringify({
        layout: "grid",
        unread: false,
        autoRead: false,
        reverse: false,
      }),
    );
    const migrated = preferences("Travel");
    expect(migrated).toEqual({
      layout: "grid",
      unread: true,
      autoRead: false,
      reverse: false,
    });
    expect(preferences("Travel", true).unread).toBeFalse();
    savePreferences("Travel", { ...migrated, layout: "list" }, false);
    expect(preferences("Travel").unread).toBeTrue();
    expect(preferences("Travel", true).unread).toBeFalse();
    savePreferences("Travel", { ...migrated, unread: false });
    expect(preferences("Travel").unread).toBeFalse();
    savePreferences("Travel", migrated);
    expect(preferences("Travel", true).unread).toBeTrue();
    const items = Array.from({ length: 40 }, (_, i) => ({
      ...article(i + 1, i < 20 ? 1 : 3),
      image: true,
      imageVersion: "update",
      seen: Number(i === 18),
    }));
    const covers = () => folderCovers({ articles: items, feeds, busy: false });
    expect(covers()).toHaveLength(12);
    expect(covers()[0]).toBe(imageUrl(items[20]!, "card"));
    savePreferences("Art", { ...prefs, layout: "grid" });
    storage.set(
      'feedreader:position:["folder:Art",true,true,0]',
      JSON.stringify({ id: 19, next: 18, top: 300 }),
    );
    expect(covers().slice(0, 4)).toEqual([
      "/api/images/18?size=card&v=update",
      "/api/images/21?size=card&v=update",
      "/api/images/17?size=card&v=update",
      "/api/images/22?size=card&v=update",
    ]);
    storage.set("feedreader:view", JSON.stringify("folder:Art"));
    expect(lastView(feeds)).toBe("folder:Art");
    expect(lastView([])).toBe("today");
    storage.set("feedreader:view", JSON.stringify("smart:5"));
    expect(lastView(feeds, [5])).toBe("smart:5");
    expect(lastView(feeds, [6])).toBe("today");
    storage.set(
      "feedreader:folder:Art",
      JSON.stringify({ ...prefs, layout: "masonry" }),
    );
    expect(preferences("Art").layout).toBe("grid5");
    savePreferences("Art", { ...prefs, layout: "grid5" });
    expect(preferences("Art").layout).toBe("grid5");
    expect(covers().slice(0, 2)).toEqual([
      imageUrl(items[17]!, "card"),
      imageUrl(items[20]!, "card"),
    ]);
    storage.set("feedreader:folder:Art", "invalid");
    expect(preferences("Art").autoRead).toBe(true);
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("three unread stories stay together and a previous archive position cannot skip them", () => {
  const items = Array.from({ length: 139 }, (_, i) => ({
    ...article(i + 1, 1 + (i % 2)),
    seen: Number(![1, 16, 98].includes(i + 1)),
  }));
  const lib = { articles: items, feeds, busy: false };
  const visit = folderVisit("folder:Art", lib);
  const rows = visibleArticles(items, visit, true, new Set());
  expect(rows.map((a) => a.id)).toEqual([1, 16, 98]);
  expect(
    anchorIndex(
      { id: 137, next: 138, top: 6500 },
      rows.map((a) => a.id),
    ),
  ).toBe(-1);
  const archive = visibleArticles(items, "archives", false, new Set());
  expect(archive).toHaveLength(136);
  expect(archive.every((a) => a.seen)).toBeTrue();
  items[0]!.seen = 1;
  expect(visibleArticles(items, visit, true, new Set([1]))).toHaveLength(3);
  expect(
    visibleArticles(items, visit, true, new Set()).map((a) => a.id),
  ).toEqual([16, 98]);
  expect(visibleArticles(items, visit, false, new Set())).toHaveLength(139);
});

test("deep restoration leaves more than a viewport of compact rows to scroll into", () => {
  expect(restoreLimit(-1)).toBe(40);
  expect(restoreLimit(31)).toBe(80);
  expect(restoreLimit(122)).toBe(200);
});

test("a story link can only resume the folder of an existing article", () => {
  const data = { articles: [article(45, 3)], feeds, busy: false };
  expect(folderStory("#story/45", data)).toEqual({
    view: "folder:Travel",
    id: 45,
  });
  expect(folderStory("#story/46", data)).toBeUndefined();
  expect(folderStory("#story/45/extra", data)).toBeUndefined();
});

test("only a fully read, nonempty folder opens with the Archives button", () => {
  const lib = {
    feeds,
    busy: false,
    articles: [{ ...article(1), seen: 1 }, article(2, 2), article(3, 3)],
  };
  expect(folderVisit("folder:Art", lib)).toBe("timeline");
  lib.articles[1]!.seen = 1;
  expect(folderVisit("folder:Art", lib)).toBe("caughtUp");
  expect(folderVisit("folder:Art", lib, 1)).toBe("archives");
  expect(folderVisit("folder:Travel", lib)).toBe("timeline");
  expect(folderVisit("folder:Art", { ...lib, articles: [] })).toBe("timeline");
  for (const view of ["all", "today", "saved", "history", "feed:1"]) {
    expect(folderVisit(view, lib)).toBe("timeline");
  }
  lib.articles[1]!.seen = 0;
  expect(folderVisit("folder:Art", lib)).toBe("timeline");
});

test("incoming notices disappear immediately after marking the pending stories read", () => {
  const matching = [article(1), { ...article(2), seen: 1 }, article(3)];
  const pending = new Set([1, 2]);
  expect(incomingArticles(matching, pending)).toEqual([matching[0]]);
  matching[0]!.seen = 1;
  expect(incomingArticles(matching, pending)).toHaveLength(0);
});

test("a removed view falls back, while a paused source remains available from settings", () => {
  expect(removedView("folder:Travel", feeds)).toBeFalse();
  expect(removedView("folder:Art", feeds.slice(1))).toBeFalse();
  expect(removedView("feed:1", feeds.slice(1))).toBeTrue();
  const paused = feeds.map((f) => ({
    ...f,
    paused: Number(f.folder === "Art"),
  }));
  expect(removedView("folder:Art", paused)).toBeTrue();
  expect(removedView("feed:1", paused)).toBeFalse();
  expect(removedView("saved", [])).toBeFalse();
});

test("the next unread folder wraps, skips paused sources and excludes the current folder", () => {
  const counts = new Map([
    [1, [1, 5]],
    [2, [2]],
    [3, [3, 4]],
  ]);
  const folders = ["Art", "Travel"];
  expect(nextUnreadFolder("Travel", folders, feeds, counts)).toEqual({
    name: "Art",
    unread: 3,
  });
  expect(nextUnreadFolder("Art", folders, feeds, counts)).toEqual({
    name: "Travel",
    unread: 2,
  });
  expect(
    nextUnreadFolder(
      "Art",
      folders,
      feeds.map((f) => ({ ...f, paused: Number(f.id === 3) })),
      counts,
    ),
  ).toBeUndefined();
});

test("All articles separates unread stories across folders from Archives", () => {
  const items = [{ ...article(1), seen: 1 }, article(2, 3), article(3, 2)];
  const library = { feeds, busy: false, articles: items };
  const matching = selection(items, byID, "all", 0, "");
  const visit = folderVisit("all", library);
  expect(visit).toBe("timeline");
  expect(
    visibleArticles(matching, visit, true, new Set()).map((a) => a.id),
  ).toEqual([2, 3]);
  expect(
    visibleArticles(matching, "archives", false, new Set()).map((a) => a.id),
  ).toEqual([1]);
  items[2]!.seen = 1;
  expect(folderVisit("all", library)).toBe("timeline");
  expect(
    folderVisit("all", {
      ...library,
      feeds: feeds.map((f) => ({ ...f, paused: Number(f.id === 3) })),
    }),
  ).toBe("caughtUp");
  items[1]!.seen = 1;
  expect(folderVisit("all", library)).toBe("caughtUp");
  expect(folderVisit("all", { ...library, articles: [] })).toBe("timeline");
  expect(folderVisit("today", library)).toBe("timeline");
});

test("Today separates unread and archived stories at local midnight", () => {
  const midnight = new Date(2026, 8, 15).getTime();
  const yesterday = { ...article(1), published: midnight - 1 };
  const read = { ...article(2), published: midnight, seen: 1 };
  const fresh = { ...article(3), published: midnight + 1 };
  const paused = { ...article(4, 3), published: midnight + 2 };
  const library = {
    feeds: feeds.map((f) => ({ ...f, paused: Number(f.id === 3) })),
    articles: [yesterday, read, fresh, paused],
    busy: false,
  };
  const visit = () => folderVisit("today", library, undefined, midnight);
  const today = selection(
    [yesterday, read, fresh],
    byID,
    "today",
    midnight,
    "",
  );
  expect(isInbox("today")).toBeTrue();
  expect(isInbox("all")).toBeTrue();
  expect(isInbox("saved")).toBeFalse();
  expect(visit()).toBe("timeline");
  expect(visibleArticles(today, visit(), isInbox("today"), new Set())).toEqual([
    fresh,
  ]);
  expect(visibleArticles(today, "archives", false, new Set())).toEqual([read]);
  fresh.seen = 1;
  expect(visit()).toBe("caughtUp");
  expect(folderVisit("all", library)).toBe("timeline");
  expect(folderVisit("today", library, undefined, midnight + 3)).toBe(
    "timeline",
  );
});

test("Refresh fills an empty inbox, then shows later batches through the final poll", () => {
  for (const view of ["all", "today", "folder:Art"]) {
    const read = { ...article(1), seen: 1 };
    let library: Snapshot = {
      articles: [read],
      feeds,
      busy: false,
      pending: new Set(),
    };
    let visit = folderVisit(view, library, undefined, 0);
    expect(visit).toBe("caughtUp");
    for (const [incoming, busy] of [
      [[], true],
      [[article(2)], true],
      [[article(3), article(2)], false],
    ] as const) {
      library = mergeLibrary(
        library,
        { articles: [...incoming, read], feeds, busy },
        false,
      );
      const matching = selection(library.articles, byID, view, 0, "");
      const shown = visibleArticles(
        matching.filter((a) => !library.pending.has(a.id)),
        visit,
        true,
        new Set(),
      );
      const arrivals = incomingArticles(matching, library.pending);
      if (
        arrivals.length &&
        showArrivals({
          manual: true,
          inArchives: visit === "archives",
          visible: shown.length,
          reading: false,
        })
      ) {
        visit = "timeline";
        library.pending.clear();
      }
      expect(library.pending.size).toBe(0);
      expect(visibleArticles(matching, visit, true, new Set())).toEqual([
        ...incoming,
      ]);
    }
  }
});

test("background arrivals fill an empty list and respect reading and explicit Archives", () => {
  const empty = {
    manual: false,
    inArchives: false,
    visible: 0,
    reading: false,
  };
  expect(showArrivals(empty)).toBeTrue();
  expect(showArrivals({ ...empty, visible: 4 })).toBeFalse();
  expect(showArrivals({ ...empty, visible: 4, manual: true })).toBeTrue();
  expect(showArrivals({ ...empty, inArchives: true })).toBeFalse();
  expect(showArrivals({ ...empty, reading: true })).toBeFalse();
});
