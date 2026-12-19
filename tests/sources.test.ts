import { expect, test } from "bun:test";
import { load } from "cheerio";
import { datedSection, wordpressPosts } from "../src/parse";

const endpoint =
  "https://example.org/wp-json/wp/v2/posts?_embed=wp:featuredmedia";
const post = {
  type: "post",
  status: "publish",
  link: "https://example.org/post/",
  title: { rendered: "Art &amp; culture" },
  date_gmt: "2024-01-02T03:04:05",
  content: {
    rendered:
      '<script>bad()</script><p onclick="bad()">Hello<img src="/inline.jpg"></p>',
  },
  _embedded: {
    "wp:featuredmedia": [{ source_url: "https://example.org/cover.jpg" }],
  },
};
test("a public posts endpoint keeps only published articles and sanitizes their HTML", () => {
  const data = wordpressPosts(
    JSON.stringify([
      post,
      { ...post, status: "draft" },
      { ...post, content: { protected: true } },
      { ...post, link: "https://other.example.com/" },
      { ...post, date_gmt: null },
      { ...post, link: "file:///example" },
    ]),
    endpoint,
  );
  expect(data.items).toHaveLength(1);
  expect(data.items[0]).toMatchObject({
    title: "Art & culture",
    published: Date.UTC(2024, 0, 2, 3, 4, 5),
    snippet: "Hello",
    guid: post.link,
    image: "https://example.org/cover.jpg",
  });
  expect(data.items[0]?.body).toContain("feedreader-image");
  expect(data.items[0]?.body).not.toMatch(/<img|script|onclick|bad\(/);
});
test("unrelated JSON and failed post responses cannot replace a feed", () => {
  expect(() =>
    wordpressPosts(JSON.stringify([post]), "https://example.org/news"),
  ).toThrow();
  expect(() => wordpressPosts('{"code":"error"}', endpoint)).toThrow();
  expect(() => wordpressPosts("[]", endpoint)).toThrow();
});
const section = "https://example.org/photography/";
const card = (url: string) =>
  '<a aria-label="Story" href="' +
  url +
  '"><img data-src="/image.jpg"><h2>Autumn</h2><p>In the woods</p></a>';
const page = (links: string[]) =>
  load(
    "<title>Photo section</title><main>" + links.map(card).join("") + "</main>",
  );
const links = ["/2024/11/02/a", "/2024/11/02/b", "/2024/11/03/c"];
test("dated photo collections use unique local articles from the public listing", () => {
  const feed = datedSection(
    page([
      ...links,
      links[0]!,
      "/2024/02/31/d",
      "https://elsewhere.example.org/2024/11/02/e",
      "/unknown",
      "javascript:void(0)",
    ]),
    section,
  );
  expect(feed.items).toHaveLength(3);
  expect(feed.items[0]).toMatchObject({
    title: "Autumn",
    link: "https://example.org/2024/11/02/a",
    image: "https://example.org/image.jpg",
    snippet: "In the woods",
    published: Date.UTC(2024, 10, 2),
    body: "",
  });
});
test("an isolated card, a homepage or a failed feed page is not a collection", () => {
  expect(() => datedSection(page(links.slice(0, 1)), section)).toThrow();
  expect(() => datedSection(page(links), "https://example.org/")).toThrow();
  expect(() => datedSection(page(links), section + "feed/")).toThrow();
});
