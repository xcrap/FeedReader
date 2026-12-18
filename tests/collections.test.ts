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
  blankFilter,
  dailyDigest,
  dateBound,
  localDay,
  duplicateMap,
} from "../web/collectionLogic";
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
  expect(lib.db.query("SELECT COUNT(*) AS n FROM folio_search").get()).toEqual({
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
      collections: { ...controller, editor: { page } },
    });
  }
  const html = (page: Page) =>
    renderToStaticMarkup(createElement(Example, { page }));
  const search = html("search");
  expect(search).toContain("Search library");
  expect(search).toContain("Archives");
  expect(search).toContain("Article body");
  expect(search).toContain("Journal");
  expect(html("smart")).toContain("Folder name");
  expect(html("mute")).toContain("Preview matches");
  expect(html("manage")).toContain("Duplicate groups");
  lib.db.close();
});
