import { test, expect } from "bun:test";
import {
  collectionRoutes,
  duplicateGroups,
  type Collections,
  type SearchFilter,
} from "../src/collections";
import { openLibrary } from "../src/db";
import { parseFeed } from "../src/parse";
import {
  activeStories,
  blankFilter,
  dailyDigest,
  digestTimeline,
  dateBound,
  groupStories,
  localDay,
  duplicateMap,
  matchingStories,
  mutedIds,
  searchCandidates,
} from "../web/collectionLogic";
import { folderVisit, selection, visibleArticles } from "../web/timeline";
import type { Article, Feed } from "../web/common";

const feed = {
  title: "Journal",
  site: "https://example.org",
  url: "https://example.org/news",
  folder: "Arts",
};
const rss = `<rss><channel><title>Arts</title>
  <item><title>A short headline</title><link>https://example.org/1</link>
  <description><![CDATA[<p>Açores by boat</p>]]></description></item>
  <item><title>Photography</title><link>https://example.org/2</link>
  <description><![CDATA[<p>Gallery of landscapes</p>]]></description></item>
</channel></rss>`;

function setup(full = false) {
  const lib = openLibrary(":memory:");
  const id = lib.subscribe([feed])[0]!;
  lib.saveFeed(id, parseFeed(rss, feed.url));
  lib.db.exec(`UPDATE articles SET published=1000*id,snippet='';
    UPDATE articles SET seen=1 WHERE title='Photography';`);
  if (full)
    lib.db.exec(
      "CREATE TABLE full_stories(id INTEGER PRIMARY KEY REFERENCES articles(id) ON DELETE CASCADE,link TEXT,body TEXT,updated INTEGER)",
    );
  const routes = collectionRoutes(lib);
  const post = (body: unknown, url = "", method = "POST") =>
    routes.request("/api/collections" + url, {
      method,
      body: JSON.stringify(body),
    });
  const search = async (filter: Partial<SearchFilter>) => {
    const response = await post({ ...blankFilter, ...filter }, "/search");
    expect(response.status).toBe(200);
    return ((await response.json()) as { ids: number[] }).ids;
  };
  const get = async () =>
    (await (await routes.request("/api/collections")).json()) as Collections;
  return { lib, id, post, search, get };
}

test("search includes archived stories and matches plain text, phrases and local date ranges", async () => {
  const { lib, id, search, post } = setup();
  const [unread, read] = lib.articles();
  expect(await search({ text: "acores by boat", scope: "body" })).toEqual([
    unread!.id,
  ]);
  expect(await search({ text: "Photography", scope: "body" })).toEqual([]);
  expect(await search({ text: "acores, photography", state: "read" })).toEqual([
    read!.id,
  ]);
  expect(
    await search({ text: "acores, photography", state: "unread" }),
  ).toEqual([unread!.id]);
  expect(
    await search({
      text: "photography",
      feed: id,
      folder: "Arts",
      scope: "title",
    }),
  ).toEqual([read!.id]);
  expect(await search({ feed: id + 1 })).toEqual([]);
  expect(await search({ since: 1000, until: 2000 })).toEqual([read!.id]);
  expect(await search({ text: 'boat" OR "photography' })).toEqual([]);
  expect((await post({ ...blankFilter, text: "***" }, "/search")).status).toBe(
    400,
  );
  expect(
    (await post({ ...blankFilter, since: 3000, until: 2000 }, "/search"))
      .status,
  ).toBe(400);
  const day = "2026-03-29";
  expect(localDay(dateBound(day))).toBe(day);
  expect(localDay(dateBound(day, true), true)).toBe(day);
  lib.db.close();
});

test("search and mute rules never join words from adjacent paragraphs", async () => {
  const { lib, id, search, post, get } = setup();
  const source = rss.replace(
    "<p>Açores by boat</p>",
    "<p>We need more water</p><p>Front pages tell the story</p>",
  );
  lib.saveFeed(id, parseFeed(source, feed.url));
  const filter = { ...blankFilter, text: "waterfront" };
  await post({ name: "Coast", kind: "mute", filter });
  expect(await search(filter)).toEqual([]);
  expect((await get()).rules[0]?.ids).toEqual([]);
  expect(await search({ text: "water front" })).toHaveLength(1);
  lib.saveFeed(
    id,
    parseFeed(source.replace("</p><p>Front", "<em>front</em>"), feed.url),
  );
  expect((await get()).rules[0]?.ids).toHaveLength(1);
  lib.db.close();
});

test("existing indexes repair joined snippets without changing publisher descriptions or reading history", async () => {
  const lib = openLibrary(":memory:");
  const [id] = lib.subscribe([feed]);
  lib.saveFeed(id, parseFeed(rss, feed.url));
  lib.db.exec(`
    UPDATE articles SET body='<p>More water</p><p>Front pages</p>',saved=14,opened=15,seen=1,
      snippet=CASE WHEN title='Photography' THEN 'Custom description' ELSE 'More waterFront pages' END;
    CREATE VIRTUAL TABLE feedreader_search USING fts5(title,snippet,body,full_body);
    INSERT INTO feedreader_search(rowid,title,snippet,body,full_body)
      SELECT id,title,snippet,' More water  Front pages ','' FROM articles;
  `);
  const before = lib.articles();
  const routes = collectionRoutes(lib);
  const search = async (text: string) => {
    const response = await routes.request("/api/collections/search", {
      method: "POST",
      body: JSON.stringify({ ...blankFilter, text }),
    });
    return (await response.json()).ids;
  };
  expect(await search("waterfront")).toEqual([]);
  expect(await search("custom description")).toHaveLength(1);
  expect(lib.articles()).toEqual(
    before.map((a) =>
      a.title === "Photography"
        ? a
        : { ...a, snippet: "More water Front pages" },
    ),
  );
  collectionRoutes(lib);
  expect(lib.db.query("SELECT * FROM feedreader_search_dirty").all()).toEqual(
    [],
  );
  lib.db.close();
});

test("full text indexing handles imports, edits, removal and cached article changes", async () => {
  const { lib, id, search } = setup(true);
  const article = lib.articles()[0]!;
  expect(await search({ text: "waterfront" })).toEqual([]);
  lib.db
    .query("INSERT INTO full_stories VALUES(?,?,?,1)")
    .run(
      article.id,
      article.link,
      '<a href="https://example.org/invisible">Waterfront</a>',
    );
  expect(await search({ text: "waterfront" })).toEqual([article.id]);
  expect(await search({ text: "invisible" })).toEqual([]);
  lib.db.exec("DELETE FROM full_stories");
  expect(await search({ text: "waterfront" })).toEqual([]);
  lib.saveFeed(
    id,
    parseFeed(rss.replace("Açores by boat", "Whale research"), feed.url),
  );
  expect(await search({ text: "research" })).toEqual([article.id]);
  expect(await search({ text: "acores" })).toEqual([]);
  lib.db.exec("DELETE FROM feeds");
  expect(await search({ text: "research" })).toEqual([]);
  expect(
    lib.db.query("SELECT COUNT(*) AS n FROM feedreader_search").get(),
  ).toEqual({
    n: 0,
  });
  lib.db.close();
});

test("mute previews and rule changes never change read status or delete stories", async () => {
  const { lib, get, search, post } = setup();
  const before = lib.articles();
  const filter = { ...blankFilter, text: "Photography" };
  const expected = await search(filter);
  const response = await post({ name: "Muted photos", kind: "mute", filter });
  expect(response.status).toBe(200);
  const { id } = (await response.json()) as { id: number };
  expect((await get()).rules[0]?.ids).toEqual(expected);
  expect((await post({ enabled: false }, "/" + id, "PATCH")).status).toBe(200);
  expect((await get()).rules[0]?.ids).toEqual([]);
  await post({ enabled: true }, "/" + id, "PATCH");
  expect((await get()).rules[0]?.ids).toEqual(expected);
  await post({}, "/" + id, "DELETE");
  expect((await get()).rules).toHaveLength(0);
  expect(
    (await post({ name: "Empty mute", kind: "mute", filter: blankFilter }))
      .status,
  ).toBe(400);
  expect(lib.articles()).toEqual(before);
  lib.db.close();
});

test("smart folders include future matches and skip paused sources", async () => {
  const { lib, id, post, get } = setup();
  await post({
    name: "Oceans",
    kind: "smart",
    filter: { ...blankFilter, text: "ocean" },
  });
  expect((await get()).rules[0]?.ids).toEqual([]);
  lib.saveFeed(
    id,
    parseFeed(rss.replace("Açores by boat", "Ocean voyage"), feed.url),
  );
  expect((await get()).rules[0]?.ids).toHaveLength(1);
  lib.db.exec("UPDATE feeds SET paused=1");
  expect((await get()).rules[0]?.ids).toHaveLength(0);
  lib.db.close();
});

test("duplicates group canonical links and distinct recent headlines across publishers only", () => {
  const title = "A very specific long headline about coastal conservation";
  const rows = [1, 2, 3, 4, 5].map((id) => ({
    id,
    feedId: id,
    canonical: "https://example.org/" + id,
    published: 0,
    title,
  }));
  rows[1]!.canonical = rows[0]!.canonical;
  rows[1]!.title = "Revised headline";
  rows[3]!.published = -3 * 86400000;
  rows[4]!.title = "Weekly digest";
  const groups = duplicateGroups(rows);
  expect(groups).toEqual([[1, 2, 3]]);
  expect(duplicateMap(groups).get(3)).toEqual([1, 2, 3]);
  expect(duplicateGroups(rows.map((a) => ({ ...a, feedId: 1 })))).toHaveLength(
    0,
  );
});

test("daily digest balances folders and publishers, removes repeats and excludes older or paused items", () => {
  const now = Date.now();
  const feeds = new Map<number, Feed>(
    [1, 2, 3, 4].map((id) => [
      id,
      {
        ...feed,
        id,
        folder: id === 3 ? "Music" : "Art",
        checked: 0,
        lastSuccess: 0,
        error: "",
        paused: Number(id === 4),
      },
    ]),
  );
  const articles: Article[] = Array.from({ length: 20 }, (_, i) => ({
    id: i + 1,
    feedId: i < 4 ? i + 1 : 1,
    title: "Example",
    published: now - i,
    link: "",
    image: false,
    seen: 0,
    saved: 0,
    opened: 0,
    snippet: "",
  }));
  articles[5]!.published = now - 86400001;
  const digest = dailyDigest(articles, feeds, duplicateMap([[1, 5]]), now);
  expect(digest).toHaveLength(12);
  expect(digest.slice(0, 3).map((a) => a.feedId)).toEqual([1, 3, 2]);
  expect(digest.some((a) => [4, 5, 6].includes(a.id))).toBeFalse();
});

test("rapid feed updates before indexing retain the newest body without duplicate trigger writes", async () => {
  const { lib, id, search } = setup(true);
  for (const text of ["First edition", "Second edition", "Final edition"]) {
    lib.saveFeed(id, parseFeed(rss.replace("Açores by boat", text), feed.url));
  }
  expect(await search({ text: "first" })).toEqual([]);
  expect(await search({ text: "final" })).toHaveLength(1);
  lib.db.close();
});

test("collection routes require a signed in session in the reader", async () => {
  const { reader } = await import("../src/app");
  const lib = openLibrary(":memory:");
  const origin = "https://reader.example.org";
  const { app } = reader(lib, {
    AUTH_PUBLIC_URL: origin,
    ALLOWED_EMAIL: "reader@example.org",
  });
  for (const [path, method] of [
    ["", "GET"],
    ["/search", "POST"],
    ["/snapshot", "POST"],
    ["", "POST"],
    ["/1", "PATCH"],
    ["/1", "DELETE"],
  ] as const) {
    const res = await app.request("/api/collections" + path, {
      method,
      headers: { origin },
    });
    expect(res.status).toBe(401);
  }
  lib.db.close();
});

test("duplicate groups follow feed changes and exclude paused subscriptions", async () => {
  const { lib, get } = setup();
  expect((await get()).duplicates).toHaveLength(0);
  const added = lib.subscribe([
    { ...feed, url: "https://example.net/feed" },
  ])[0]!;
  lib.saveFeed(added, parseFeed(rss, "https://example.net/feed"));
  expect((await get()).duplicates).toHaveLength(2);
  expect((await get()).duplicates).toHaveLength(2);
  lib.db.query("UPDATE feeds SET paused=1 WHERE id=?").run(added);
  expect((await get()).duplicates).toHaveLength(0);
  lib.db.close();
});

test("smart folder counters include only active matching unread articles", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { CollectionNav, useCollections } = await import("../web/collections");
  const { lib } = setup();
  const feeds = lib.feeds();
  const articles = lib.articles().map((a) => ({ ...a, image: false }));
  let selected: number[] = [];
  function Example() {
    const controller = useCollections(feeds, articles, "smart:1", () => {});
    const library: Collections = {
      rules: [
        {
          id: 1,
          name: "Photos",
          kind: "smart",
          enabled: true,
          filter: blankFilter,
          ids: articles.map((a) => a.id),
        },
      ],
      duplicates: [],
    };
    return createElement(CollectionNav, {
      collections: { ...controller, library },
      counter: (_, ids) => {
        selected = ids;
        return ids.length;
      },
    });
  }
  const html = renderToStaticMarkup(createElement(Example));
  expect(html).toContain("Daily digest");
  expect(html).toContain("Advanced search");
  expect(html).toContain("Photos");
  expect(selected).toEqual(articles.filter((a) => !a.seen).map((a) => a.id));
  lib.db.close();
});

test("collection dialogs expose the search, preview and filter controls", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { CollectionDialogs, useCollections } =
    await import("../web/collections");
  const { lib } = setup();
  const feeds = lib.feeds();
  const articles = lib.articles().map((a) => ({ ...a, image: false }));
  type Page = "search" | "smart" | "mute" | "manage";
  function Example({ page }: { page: Page }) {
    const controller = useCollections(feeds, articles, "all", () => {});
    return createElement(CollectionDialogs, {
      collections: { ...controller, muted: new Set([1]), editor: { page } },
    });
  }
  const html = (page: Page) =>
    renderToStaticMarkup(createElement(Example, { page }));
  const search = html("search");
  expect(search).toContain("Search library");
  expect(search).toContain("Archives");
  expect(search).toContain("Article body");
  expect(search).toContain("Include muted articles");
  expect(html("smart")).not.toContain("Include muted articles");
  expect(search).toContain("Journal");
  expect(html("smart")).toContain("Folder name");
  expect(html("mute")).toContain("Preview matches");
  expect(html("manage")).toContain("Duplicate groups");
  lib.db.close();
});

test("the legacy search index upgrades without altering articles, read status or filters", async () => {
  const lib = openLibrary(":memory:");
  const id = lib.subscribe([feed])[0]!;
  lib.saveFeed(id, parseFeed(rss, feed.url));
  lib.db.exec(`
    CREATE VIRTUAL TABLE feedreader_search USING fts5(title,snippet,body, tokenize='unicode61 remove_diacritics 2');
    CREATE TABLE feedreader_search_dirty(id INTEGER PRIMARY KEY);
    CREATE TRIGGER feedreader_search_delete AFTER DELETE ON articles BEGIN
      DELETE FROM feedreader_search WHERE rowid=old.id;
      DELETE FROM feedreader_search_dirty WHERE id=old.id;
    END;
    INSERT INTO feedreader_search(rowid,title,snippet,body) SELECT id,title,snippet,'Old index' FROM articles;
    CREATE TABLE feedreader_rules(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, kind TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, filter TEXT NOT NULL);
    UPDATE articles SET seen=1, saved=24, opened=12;
  `);
  lib.db
    .query("INSERT INTO feedreader_rules(name,kind,filter) VALUES(?,?,?)")
    .run(
      "Journeys",
      "smart",
      JSON.stringify({ ...blankFilter, text: "boat", scope: "body" }),
    );
  const before = lib.articles();
  const routes = collectionRoutes(lib);
  const library = (await (
    await routes.request("/api/collections")
  ).json()) as Collections;
  expect(library.rules[0]).toMatchObject({
    name: "Journeys",
    ids: [before[0]!.id],
  });
  expect(lib.articles()).toEqual(before);
  expect(
    lib.db.query("SELECT COUNT(*) AS n FROM feedreader_search_dirty").get(),
  ).toEqual({ n: 0 });
  collectionRoutes(lib);
  expect(
    lib.db.query("SELECT COUNT(*) AS n FROM feedreader_search_dirty").get(),
  ).toEqual({ n: 0 });
  lib.db.exec("DELETE FROM feeds");
  expect(
    lib.db.query("SELECT COUNT(*) AS n FROM feedreader_search").get(),
  ).toEqual({
    n: 0,
  });
  lib.db.close();
});

test("FTS matches inline words but never joins phrases across feed and full versions", async () => {
  const { lib, search } = setup(true);
  const a = lib.articles()[0]!;
  lib.db
    .query("UPDATE articles SET body=? WHERE id=?")
    .run("<p>Aço<strong>res</strong></p><p>Waterfront</p>", a.id);
  lib.db
    .query("INSERT INTO full_stories VALUES(?,?,?,1)")
    .run(a.id, a.link, "<p>Ferry crossing</p>");
  expect(await search({ text: "acores waterfront", scope: "body" })).toEqual([
    a.id,
  ]);
  expect(await search({ text: "ferry crossing", scope: "body" })).toEqual([
    a.id,
  ]);
  expect(await search({ text: "waterfront ferry", scope: "body" })).toEqual([]);
  expect(await search({ text: "waterfront ferry" })).toEqual([]);
  expect(await search({ text: "ferry crossing", scope: "title" })).toEqual([]);
  lib.db
    .query("UPDATE articles SET link='https://example.net/new' WHERE id=?")
    .run(a.id);
  expect(await search({ text: "ferry", scope: "body" })).toEqual([]);
  lib.db.close();
});

test("active search and smart previews apply local bookmark and read changes immediately", async () => {
  const { lib, search } = setup();
  const articles = lib.articles().map((a) => ({ ...a, image: false }));
  const [unread, read] = articles;
  const ids = new Set(
    await search(searchCandidates({ ...blankFilter, state: "saved" })),
  );
  expect(matchingStories(articles, ids, "saved")).toEqual([]);
  unread!.saved = 40;
  expect(matchingStories(articles, ids, "saved")).toEqual([unread!]);
  read!.seen = 0;
  unread!.seen = 1;
  expect(matchingStories(articles, ids, "read")).toEqual([unread!]);
  expect(matchingStories(articles, ids, "unread")).toEqual([read!]);
  expect(
    matchingStories(articles, ids, "unread", new Set([unread!.id])),
  ).toEqual(articles);
  const sources = new Map(lib.feeds().map((f) => [f.id, f]));
  const muted = new Set([unread!.id]);
  expect(
    matchingStories(activeStories(articles, sources, muted), ids, "all"),
  ).toEqual([read!]);
  expect(matchingStories(activeStories(articles, sources), ids, "all")).toEqual(
    articles,
  );
  sources.get(unread!.feedId)!.paused = 1;
  expect(activeStories(articles, sources)).toEqual([]);
  lib.db.close();
});

test("muted unread stories do not reopen Today or All or enter the archive", async () => {
  const { lib, post, get } = setup();
  const articles = lib.articles().map((a) => ({ ...a, image: false }));
  const feeds = lib.feeds();
  const sources = new Map(feeds.map((f) => [f.id, f]));
  await post({
    name: "Quiet",
    kind: "mute",
    filter: { ...blankFilter, text: "short headline" },
  });
  const muted = mutedIds((await get()).rules);
  const active = activeStories(articles, sources, muted);
  for (const view of ["all", "today", "folder:Arts"]) {
    expect(
      folderVisit(view, { articles: active, feeds, busy: false }, undefined, 1),
    ).toBe("caughtUp");
    const rows = selection(active, sources, view, 1, "");
    expect(visibleArticles(rows, "archives", false, new Set())).toEqual([
      articles[1]!,
    ]);
    expect(visibleArticles(rows, "timeline", true, new Set())).toEqual([]);
  }
  expect(lib.articles()[0]?.seen).toBe(0);
  lib.db.close();
});

test("a pending arrival does not evict an existing digest pick before reveal", () => {
  const now = 100000000;
  const feeds = new Map<number, Feed>(
    [1, 2].map((id) => [
      id,
      { ...feed, id, checked: 0, lastSuccess: 0, error: "" },
    ]),
  );
  const items: Article[] = Array.from({ length: 14 }, (_, index) => ({
    id: index + 1,
    feedId: index === 13 ? 2 : 1,
    title: "News",
    published: now - index * 1000,
    seen: 0,
    saved: 0,
    opened: 0,
    image: false,
    link: "",
    snippet: "",
  }));
  const waiting = new Set([1, 14]);
  const existing = items.filter((a) => !waiting.has(a.id));
  const expected = dailyDigest(existing, feeds, new Map(), now);
  const rows = digestTimeline(items, feeds, [[13, 14]], now, waiting);
  expect(rows.filter((a) => !waiting.has(a.id))).toEqual(expected);
  const revealed = digestTimeline(items, feeds, [[13, 14]], now, new Set());
  expect(revealed).toHaveLength(12);
  expect(rows.filter((a) => waiting.has(a.id))).toEqual(
    revealed.filter((a) => waiting.has(a.id)),
  );
  for (const item of rows.filter((a) => waiting.has(a.id))) {
    expect(rows.indexOf(item)).toBe(revealed.indexOf(item));
  }
});

test("duplicate groups do not count a single source twice or group unrelated homepage links", () => {
  const title = "A lengthy headline shared between news publications";
  const common = {
    canonical: "https://example.org/report",
    title,
    published: 0,
  };
  const stories = [
    { ...common, id: 1, feedId: 1 },
    { ...common, id: 2, feedId: 2 },
    { ...common, id: 3, feedId: 2 },
  ];
  expect(duplicateGroups(stories)).toEqual([[1, 2]]);
  expect(
    duplicateGroups(
      stories.map((s) => ({
        ...s,
        canonical: "https://example.org/",
        title: "Item " + s.id,
      })),
    ),
  ).toEqual([]);
});

test("a deleted duplicate group returns to the available groups without showing a singleton", () => {
  const { lib } = setup();
  const items = lib.articles().map((a) => ({ ...a, image: false }));
  const third = { ...items[0]!, id: 3 };
  const all = [third, ...items];
  const groups = [[3, 4], items.map((a) => a.id)];
  expect(groupStories(all, groups, 3)).toEqual(items);
  expect(groupStories(all, groups, 4)).toEqual(items);
  expect(groupStories(all, groups)).toEqual(items);
  lib.db.close();
});

test("muting the source that connects two unrelated articles dissolves their duplicate group", async () => {
  const { lib, get, post } = setup();
  const feeds = lib.subscribe([
    { ...feed, title: "Bridge", url: "https://example.net/feed" },
    { ...feed, title: "Other", url: "https://example.com/feed" },
  ]);
  const title = "A lengthy matching headline about public transportation";
  for (const [index, id] of feeds.entries()) {
    const link =
      index === 0 ? "https://example.org/1" : "https://example.com/other";
    const source = lib.feed(id)!;
    lib.saveFeed(
      id,
      parseFeed(
        `<rss><channel><title>Journal</title><item><title>${title}</title><link>${link}</link></item></channel></rss>`,
        source.url,
      ),
    );
  }
  expect((await get()).duplicates[0]).toHaveLength(3);
  const mute = await post({
    name: "Muted bridge",
    kind: "mute",
    filter: { ...blankFilter, text: "transportation", feed: feeds[0] },
  });
  const { id } = (await mute.json()) as { id: number };
  expect((await get()).duplicates).toEqual([]);
  await post({ enabled: false }, "/" + id, "PATCH");
  expect((await get()).duplicates[0]).toHaveLength(3);
  lib.db.close();
});

test("a less recent digest arrival keeps its destination index", () => {
  const now = 100000000;
  const feeds = new Map<number, Feed>([
    [1, { ...feed, id: 1, checked: 0, lastSuccess: 0, error: "" }],
  ]);
  const items: Article[] = Array.from({ length: 14 }, (_, index) => ({
    id: index + 1,
    feedId: 1,
    title: "News",
    published: now - index * 1000,
    seen: 0,
    saved: 0,
    opened: 0,
    image: false,
    link: "",
    snippet: "",
  }));
  const pending = new Set([9]);
  const before = digestTimeline(items, feeds, [], now, pending);
  const after = digestTimeline(items, feeds, [], now, new Set());
  expect(before[8]!.id).toBe(9);
  expect(after[8]!.id).toBe(9);
  expect(before.filter((a) => !pending.has(a.id))).toHaveLength(12);
});
