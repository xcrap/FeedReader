import { test, expect } from "bun:test";
import { openLibrary } from "../src/db";
import { parseFeed, exportOpml, outlines } from "../src/parse";
import { webUrl, publicIP } from "../src/network";
import { reader } from "../src/app";
import { digest } from "../src/auth";

const feed = {
  title: "News & Art",
  site: "https://example.org/",
  url: "https://example.org/feed/?x=1&y=2",
  folder: '"Design"',
};
const rss = `<rss><channel><title>News &amp; Art</title><link>https://example.org</link>
<item><title>A story</title><link>https://example.org/1</link>
<description><![CDATA[<script>bad()</script><p onclick="bad()">Hello <b>world</b>.</p><img src="/a.jpg"><a href="javascript:bad()">X</a><a href="/news">Good</a>]]></description></item></channel></rss>`;

test("OPML escapes names, keeps folders and removes duplicates", () => {
  expect(outlines(exportOpml([feed, feed]))).toEqual([feed]);
  expect(
    outlines("<body><outline xmlUrl='file:///tmp/test'/></body>"),
  ).toHaveLength(0);
});

test("RSS reader strips scripts, event handlers and unsafe links", () => {
  const entry = parseFeed(rss, feed.url).items[0]!;
  expect(entry.image).toBe("https://example.org/a.jpg");
  expect(entry.body).toContain("<b>world</b>");
  expect(entry.body).toContain('href="https://example.org/news"');
  expect(entry.body).not.toMatch(/<img|script|onclick|bad\(/);
});
test("Atom resolves alternate links and publication dates", () => {
  const entry = parseFeed(
    '<feed><title>Test</title><entry><link rel="self" href="/meta"/><link rel="alternate" href="/story"/><published>2026-01-02T00:00:00Z</published><title>Title</title><summary>Text</summary></entry></feed>',
    feed.url,
  ).items[0]!;
  expect(entry.link).toBe("https://example.org/story");
  expect(entry.published).toBe(Date.UTC(2026, 0, 2));
  expect(() => parseFeed("<html/>", feed.url)).toThrow();
});
test("network fetches exclude local and reserved destinations", () => {
  for (const ip of [
    "127.0.0.1",
    "169.254.169.254",
    "10.0.0.1",
    "192.168.10.1",
    "::1",
    "::ffff:127.0.0.1",
    "0.0.0.0",
  ])
    expect(publicIP(ip)).toBeFalse();
  expect(publicIP("1.1.1.1")).toBeTrue();
  for (const url of [
    "https://user:pass@example.org",
    "file:///tmp/secret",
    "http://example.org:8080",
    "javascript:alert(1)",
  ])
    expect(webUrl(url)).toBe("");
});
test("refresh preserves bookmarks and reading history and deduplicates entries", async () => {
  const lib = openLibrary(":memory:");
  const [id] = lib.subscribe([
    feed,
    feed,
    { ...feed, url: feed.url.replace("https:", "http:") },
  ]);
  expect(lib.feeds()).toHaveLength(1);
  const save = () => lib.saveFeed(id!, parseFeed(rss, feed.url));
  save();
  const origin = "https://reader.example.org",
    email = "reader@example.org";
  const { app } = reader(lib, {
    ALLOWED_EMAIL: email,
    AUTH_PUBLIC_URL: origin,
  });
  lib.db
    .query("INSERT INTO sessions VALUES (?,?,?)")
    .run(digest("example"), Date.now() + 5000, email);
  const headers = { cookie: "__Host-feedreader-session=example", origin };
  const action = (action: string) =>
    app.request("/api/articles", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ ids: [1], action }),
    });
  expect((await action("open")).status).toBe(200);
  expect((await action("save")).status).toBe(200);
  save();
  expect(lib.articles()).toHaveLength(1);
  const a = lib.articles()[0]!;
  expect(a.opened).toBeGreaterThan(0);
  expect(a.saved).toBeGreaterThan(0);
  expect(a.seen).toBe(1);
  await action("unread");
  await action("unsave");
  expect(lib.articles()[0]).toMatchObject({
    seen: 0,
    saved: 0,
    opened: a.opened,
  });
  expect(
    (await app.request("/api/feeds/" + id, { headers, method: "DELETE" }))
      .status,
  ).toBe(400);
  expect(lib.articles()).toHaveLength(1);
  expect(
    (
      await app.request("/api/feeds/" + id, {
        headers,
        method: "DELETE",
        body: JSON.stringify({ original: lib.feed(id!) }),
      })
    ).status,
  ).toBe(200);
  expect(lib.articles()).toHaveLength(0);
  lib.db.close();
});
