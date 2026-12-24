import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLibrary } from "../src/db";
import { articleLimit, parseFeed } from "../src/parse";
import { webUrl } from "../src/network";

const feed = {
  title: "Journal",
  site: "https://example.org/",
  url: "https://example.org/feed",
  folder: "News",
};
const rss = (items: string) =>
  parseFeed(
    `<rss><channel><title>Journal</title>${items}</channel></rss>`,
    feed.url,
  );

test("distinct identifiers can share a link and follow a moved story", () => {
  const lib = openLibrary(":memory:");
  const [id] = lib.subscribe([feed]);
  const entries = `
    <item><guid>urn:one</guid><title>One</title><link>/shared</link></item>
    <item><guid>urn:two</guid><title>Two</title><link>/shared</link></item>
  `;
  lib.saveFeed(id!, rss(entries));
  const before = lib.articles();
  expect(before).toHaveLength(2);
  const first = before.find((a) => a.title === "One")!;
  lib.db
    .query("UPDATE articles SET seen=1, saved=11, opened=12 WHERE id=?")
    .run(first.id);
  lib.saveFeed(
    id!,
    rss(entries.replace("/shared", "/moved").replace("One", "Updated")),
  );
  expect(lib.articles()).toHaveLength(2);
  expect(lib.articles().find((a) => a.id === first.id)).toMatchObject({
    ...first,
    title: "Updated",
    link: "https://example.org/moved",
    seen: 1,
    saved: 11,
    opened: 12,
  });
  lib.db.close();
});

for (const order of ["AB", "BA"]) {
  test(`legacy history follows the matching title on a shared link in order ${order}`, () => {
    const lib = openLibrary(":memory:");
    const [id] = lib.subscribe([feed]);
    lib.saveFeed(id!, rss("<item><title>A</title><link>/shared</link></item>"));
    // The old schema had no identifiers. Migration leaves those GUIDs null.
    lib.db.exec(
      "UPDATE articles SET guid=NULL, published=13, seen=1, saved=11, opened=12",
    );
    const original = lib.articles()[0]!;
    const entries = [...order].map(
      (title) =>
        `<item><title>${title}</title><guid>urn:${title}</guid><link>/shared</link></item>`,
    );
    lib.saveFeed(id!, rss(entries.join("")));
    const articles = lib.articles();
    expect(articles).toHaveLength(2);
    expect(articles.find((a) => a.title === "A")).toEqual(original);
    expect(articles.find((a) => a.title === "B")).toMatchObject({
      saved: 0,
      opened: 0,
      seen: 0,
    });
    lib.db.close();
  });
}

test("replacing a feed on another host does not overwrite a reused local GUID", () => {
  const lib = openLibrary(":memory:");
  const [id] = lib.subscribe([feed]);
  const story = (host: string) =>
    parseFeed(
      `<rss><channel><item><guid isPermaLink="false">1</guid><link>/story</link></item></channel></rss>`,
      `https://${host}/feed`,
    );
  lib.saveFeed(id!, story("example.org"));
  lib.db.exec("UPDATE articles SET saved=9");
  lib.saveFeed(id!, story("example.com"));
  lib.saveFeed(id!, story("example.com"));
  expect(lib.articles()).toHaveLength(2);
  expect(lib.articles().find((a) => a.saved)).toMatchObject({
    link: "https://example.org/story",
    saved: 9,
  });
  lib.db.close();
});

test("Atom ids remain local to each subscription even after link changes", () => {
  const lib = openLibrary(":memory:");
  const [id, other] = lib.subscribe([
    feed,
    { ...feed, url: feed.url + "/other" },
  ]);
  const atom = (href: string, url: string) =>
    parseFeed(
      `<feed><entry><id>urn:article</id><title>Post</title><link href="${href}"/></entry></feed>`,
      url,
    );
  lib.saveFeed(id!, atom("/original", feed.url));
  lib.saveFeed(other!, atom("/original", feed.url + "/other"));
  lib.saveFeed(id!, atom("/new", feed.url));
  expect(
    lib
      .articles()
      .map((a) => a.link)
      .sort(),
  ).toEqual(["https://example.org/new", "https://example.org/original"]);
  lib.db.close();
});

test("tracking changes reuse a record without losing functional queries or anchors", () => {
  const lib = openLibrary(":memory:");
  const [id] = lib.subscribe([feed]);
  const entries = `
    <item><link>/story?id=42&amp;utm_source=email#top</link></item>
    <item><link>/story?id=42#middle</link></item>
    <item><link>/story?id=43#top</link></item>
  `;
  lib.saveFeed(id!, rss(entries));
  const first = lib.articles().find((a) => a.link.includes("utm_source"))!;
  lib.saveFeed(id!, rss(entries.replace("utm_source=email", "fbclid=visit")));
  expect(lib.articles()).toHaveLength(3);
  const updated = lib.articles().find((a) => a.id === first.id)!;
  expect(updated.link).toBe("https://example.org/story?id=42&fbclid=visit#top");
  expect(webUrl(updated.link)).toBe(
    "https://example.org/story?id=42&fbclid=visit",
  );
  lib.db.close();
});

test("an oldest first feed keeps recent entries beyond both earlier cutoffs", () => {
  const entries = Array.from({ length: articleLimit + 25 }, (_, i) => {
    const date = new Date(Date.UTC(2020, 0, i + 1)).toISOString();
    return `<item><title>Story ${i}</title><link>/story/${i}</link><pubDate>${date}</pubDate></item>`;
  });
  const result = rss(entries.join(""));
  expect(result.items).toHaveLength(articleLimit);
  const lib = openLibrary(":memory:");
  const [id] = lib.subscribe([feed]);
  lib.saveFeed(id!, result);
  const stored = lib.articles();
  expect(stored[0]!.title).toBe(`Story ${entries.length - 1}`);
  expect(stored.at(-1)!.title).toBe("Story 25");
  lib.db.close();
});

test("undated feeds include both ends within the retention limit", () => {
  const entries = Array.from(
    { length: articleLimit + 25 },
    (_, i) => `<item><title>Story ${i}</title><link>/story/${i}</link></item>`,
  );
  const { items } = rss(entries.join(""));
  expect(items).toHaveLength(articleLimit);
  expect(items[0]!.title).toBe("Story 0");
  expect(items.at(-1)!.title).toBe(`Story ${entries.length - 1}`);
});

test("legacy data and the ID sequence survive migration, refresh and reopening", () => {
  const dir = mkdtempSync(join(tmpdir(), "feedreader-identity-"));
  const path = join(dir, "legacy.sqlite");
  try {
    const old = new Database(path);
    old.exec(`
      CREATE TABLE feeds(
        id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
        site TEXT NOT NULL, folder TEXT NOT NULL, checked INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE articles(
        id INTEGER PRIMARY KEY AUTOINCREMENT, feedId INTEGER NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
        title TEXT NOT NULL, link TEXT NOT NULL, published INTEGER NOT NULL, image TEXT NOT NULL, snippet TEXT NOT NULL, body TEXT NOT NULL,
        seen INTEGER NOT NULL DEFAULT 0, saved INTEGER NOT NULL DEFAULT 0, opened INTEGER NOT NULL DEFAULT 0, UNIQUE(feedId,link)
      );
      CREATE INDEX latest ON articles(published DESC);
      INSERT INTO feeds VALUES(1,'https://example.org/feed','Journal','https://example.org/','News',456,''),
        (2,'https://example.org/failed','Other','https://example.org/','News',567,'timed out');
      INSERT INTO articles VALUES
        (10,1,'News','https://example.org/news?utm_medium=email',42,'pic','summary','content',1,21,22),
        (11,1,'Copy','https://example.org/news?fbclid=abc',43,'','','',0,0,0),
        (12,1,'Section','https://example.org/story',44,'','','',1,24,25),
        (150,1,'Old','https://example.org/old',1,'','','',0,0,0);
      DELETE FROM articles WHERE id=150;
    `);
    const original = old.query("SELECT * FROM articles ORDER BY id").all();
    old.close();
    const lib = openLibrary(path);
    expect(lib.feed(1)?.lastSuccess).toBe(456);
    expect(lib.feed(1)?.addressVersion).toBe(0);
    expect(lib.feed(1)?.latestPublished).toBeNull();
    expect(
      lib.db
        .query("SELECT id FROM articles WHERE sharedLink=1 ORDER BY id")
        .all(),
    ).toEqual([{ id: 10 }, { id: 11 }]);
    expect(lib.feed(2)?.lastSuccess).toBe(0);
    expect(
      lib.db
        .query(
          "SELECT id,feedId,title,link,published,image,snippet,body,seen,saved,opened FROM articles ORDER BY id",
        )
        .all(),
    ).toEqual(original);
    const parsed = rss(`
      <item><title>News</title><guid>urn:news</guid><link>/news</link></item>
      <item><title>Section</title><link>/story#section</link></item>
      <item><title>New</title><link>/story#new</link></item>
    `);
    lib.saveFeed(1, parsed);
    const success = lib.feed(1)!.lastSuccess;
    expect(success).toBeGreaterThan(456);
    expect(lib.feed(1)!.checked).toBe(success);
    lib.db.exec(
      "UPDATE feeds SET error='offline', checked=checked+1 WHERE id=1",
    );
    lib.db.close();
    const reopened = openLibrary(path);
    expect(reopened.feed(1)!.lastSuccess).toBe(success);
    expect(reopened.feed(1)?.latestPublished).toBe(
      Math.max(...reopened.articles().map((a) => a.published)),
    );
    reopened.saveFeed(1, parsed);
    const current = reopened.articles();
    expect(current).toHaveLength(4);
    expect(current.find((a) => a.id === 10)).toMatchObject({
      link: "https://example.org/news",
      published: 42,
      seen: 1,
      saved: 21,
      opened: 22,
    });
    expect(current.find((a) => a.id === 12)).toMatchObject({
      link: "https://example.org/story#section",
      published: 44,
      seen: 1,
      saved: 24,
      opened: 25,
    });
    expect(current.find((a) => a.title === "New")!.id).toBeGreaterThan(150);
    expect(reopened.db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    reopened.db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("multiple titles sharing a permalink without identifiers keep separate reading history", () => {
  const lib = openLibrary(":memory:");
  const [id] = lib.subscribe([feed]);
  const post = (name: string) =>
    `<item><title>${name}</title><link>/shared</link></item>`;
  lib.saveFeed(id, rss(post("A")));
  lib.db.exec("UPDATE articles SET seen=1, saved=11, opened=12");
  const original = lib.articles()[0]!;
  for (const names of [
    ["A", "B"],
    ["B", "A"],
  ]) {
    lib.saveFeed(id, rss(names.map(post).join("")));
    expect(lib.articles()).toHaveLength(2);
    expect(lib.articles().find((a) => a.title === "A")).toEqual(original);
    expect(lib.articles().find((a) => a.title === "B")).toMatchObject({
      seen: 0,
      opened: 0,
      saved: 0,
    });
  }
  lib.db.close();
});

test("a previously shared permalink still needs a matching title in a one item refresh", () => {
  const lib = openLibrary(":memory:");
  const [id] = lib.subscribe([feed]);
  const post = (name: string) =>
    `<item><title>${name}</title><link>/shared?utm_source=${name}</link><description>Text of ${name}</description></item>`;
  lib.saveFeed(id, rss(post("A") + post("B")));
  lib.db.exec(
    "UPDATE articles SET seen=1, saved=11, opened=12, published=13 WHERE title='A'",
  );
  const original = lib.articles().find((a) => a.saved);
  lib.saveFeed(id, rss(post("C")));
  lib.saveFeed(id, rss(post("C")));
  expect(lib.articles()).toHaveLength(3);
  expect(lib.articles().find((a) => a.saved)).toEqual(original);
  expect(lib.db.query("SELECT body FROM articles WHERE saved>0").get()).toEqual(
    {
      body: "Text of A",
    },
  );
  expect(lib.articles().find((a) => a.title === "C")).toMatchObject({
    saved: 0,
    seen: 0,
    opened: 0,
  });
  lib.db.close();
});

test("pruning a sibling does not make its shared URL safe to reuse for a bookmark", () => {
  const lib = openLibrary(":memory:");
  const [id] = lib.subscribe([feed]);
  const post = (name: string) =>
    `<item><title>${name}</title><link>/shared</link></item>`;
  lib.saveFeed(id, rss(post("A") + post("B")));
  lib.db.exec("UPDATE articles SET published=1, saved=(title='A')");
  const original = lib.articles().find((a) => a.saved);
  const template = rss(post("Another"));
  lib.saveFeed(id, {
    ...template,
    items: Array.from({ length: articleLimit }, (_, i) => ({
      ...template.items[0],
      link: feed.site + i,
    })),
  });
  expect(lib.articles().some((a) => a.title === "B")).toBeFalse();
  lib.saveFeed(id, rss(post("C")));
  expect(lib.articles().find((a) => a.saved)).toEqual(original);
  expect(lib.articles().find((a) => a.title === "C")?.saved).toBe(0);
  lib.db.close();
});

test("local identifiers have a durable scope across empty same host replacements", () => {
  const dir = mkdtempSync(join(tmpdir(), "feedreader-scope-"));
  const path = join(dir, "test.sqlite");
  try {
    const lib = openLibrary(path);
    const [id] = lib.subscribe([feed]);
    const address = feed.url + "/other";
    const story = (title: string, url: string) =>
      parseFeed(
        `<rss><channel><item><guid isPermaLink="false">1</guid><title>${title}</title><link>/${title}</link></item></channel></rss>`,
        url,
      );
    lib.saveFeed(id, story("First", feed.url));
    lib.db.exec("UPDATE articles SET seen=1, saved=2, opened=3, published=4");
    const original = lib.articles()[0];
    lib.saveFeed(id, { ...rss(""), url: address });
    lib.db.close();
    const reopened = openLibrary(path);
    reopened.saveFeed(id, story("Second", address));
    const second = reopened.articles().find((a) => a.title === "Second")!;
    expect(second).toMatchObject({ seen: 0, saved: 0, opened: 0 });
    reopened.saveFeed(id, story("Moved", address));
    expect(reopened.articles()).toHaveLength(2);
    expect(reopened.articles()).toContainEqual(original);
    expect(reopened.articles().find((a) => a.id === second.id)?.title).toBe(
      "Moved",
    );
    reopened.saveFeed(id, story("First", feed.url));
    expect(reopened.articles()).toHaveLength(2);
    expect(reopened.articles()).toContainEqual(original);
    reopened.db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("prefixed Atom entries resolve links and images against their nearest XML base", () => {
  const parsed = parseFeed(
    `
    <a:feed xmlns:a="http://www.w3.org/2005/Atom" xml:base="https://example.org/news/">
      <a:title>News</a:title>
      <a:entry xml:base="today/">
        <a:id>urn:one</a:id><a:link href="one#top"/><a:title>First</a:title>
        <a:content type="html" xml:base="../photos/"><![CDATA[<img src="coast.jpg">]]></a:content>
      </a:entry>
    </a:feed>`,
    feed.url,
  );
  expect(parsed.items[0]).toMatchObject({
    title: "First",
    guid: "urn:one",
    link: "https://example.org/news/today/one#top",
    image: "https://example.org/news/photos/coast.jpg",
  });
});
