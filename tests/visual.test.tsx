import { menuPosition } from "../web/ArticleMenu";
import { activity, Statistics } from "../web/LibraryTools";
import { paragraphAt } from "../web/ReaderBody";
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { coverSlides, swipeDirection } from "../web/Gallery";
import { crossedUnread } from "../web/read";
import { Reader, Story, StoryList } from "../web/Stories";
import { Layout } from "../web/Preferences";
import type { Article, Feed } from "../web/common";

const article: Article = {
  id: 8,
  feedId: 1,
  title: "Winter light",
  link: "",
  image: true,
  imageVersion: "abc",
  published: 1,
  snippet: "One morning",
  seen: 0,
  saved: 0,
  opened: 0,
};
const feed: Feed = {
  id: 1,
  title: "Landscapes",
  folder: "Photos",
  url: "https://example.org/rss",
  site: "https://example.org",
  checked: 1,
  lastSuccess: 1,
  error: "",
};
const noop = () => {};

test("five column grid finishes the two remaining articles on the last row", () => {
  const rows = [-90, -90, -90, -90, -90, -10, -10, -10, -10, -10, 120, 120].map(
    (bottom, i) => ({
      dataset: { unreadId: String(i + 1) },
      getBoundingClientRect: () => ({ bottom }),
    }),
  );
  expect(crossedUnread(rows, 0, 50)).toEqual([6, 7, 8, 9, 10]);
  expect(crossedUnread(rows, 0, 50, true)).toEqual([6, 7, 8, 9, 10, 11, 12]);
  expect(crossedUnread(rows, 0, 0, true)).toEqual([11, 12]);
  expect(crossedUnread(rows, 0, -50, true)).toEqual([]);
});

test("photo viewer preserves source order, skips missing covers and selects the clicked article", () => {
  const other = { ...article, id: 2, title: "Clear sky" };
  const photos = coverSlides(
    [other, { ...article, id: 3, image: false }, article],
    article,
  );
  expect(photos.start).toBe(1);
  expect(photos.items.map((item) => item.caption)).toEqual([
    "Clear sky",
    "Winter light",
  ]);
  expect(photos.items[1]?.src).toBe("/api/images/8?size=full&v=abc");
  expect(photos.items[0]?.article).toBe(other);
});

test("gallery swipes ignore short, diagonal and vertical movements", () => {
  expect(swipeDirection(-80, 10)).toBe(1);
  expect(swipeDirection(90, 20)).toBe(-1);
  expect(swipeDirection(10, 5)).toBe(0);
  expect(swipeDirection(90, 90)).toBe(0);
  expect(swipeDirection(-8, 100)).toBe(0);
});

test("five column grid opens the article from its photo and renders alternative sources and save controls", () => {
  const html = renderToStaticMarkup(
    <>
      <Layout layout="grid5" change={noop} />
      <StoryList layout="grid5">
        <Story
          article={article}
          feed={feed}
          open={noop}
          act={noop}
          onBoard={noop}
          duplicates={3}
          onDuplicates={noop}
          priority="auto"
        />
      </StoryList>
    </>,
  );
  expect(html).toContain("5 column grid view");
  expect(html).toContain("stories grid grid5");
  // The headline button covers the card, so nothing may sit over the photo.
  expect(html).toMatch(/<div class="picture"[^>]*><img [^>]*><\/div>/);
  expect(html).toContain("<h3><button>Winter light</button></h3>");
  expect(html).toContain("View 3 sources");
  expect(html).toContain("Article actions");
  expect(html).toContain('data-unread-id="8"');
});

test("feed entries without a public link still support focus mode and omit link actions", () => {
  const html = renderToStaticMarkup(
    <Reader
      article={article}
      feed={feed}
      act={noop}
      close={noop}
      onLoaded={noop}
    />,
  );
  expect(html).toContain("Focus mode");
  expect(html).toContain('aria-label="Article text"');
  expect(html).toMatch(/tabindex="0"/i);
  expect(html).not.toContain("Copy link");
  expect(html).not.toContain("Read original");
  expect(html).not.toContain("Open original");
});

test("activity separates scrolling, bookmarks and opened stories per source", () => {
  const second = { ...feed, id: 2 };
  const rows = activity(
    [second, feed],
    [
      { ...article, seen: 1 },
      { ...article, id: 9, opened: 8, seen: 1 },
      { ...article, id: 10, feedId: 2, saved: 9 },
    ],
  );
  expect(rows).toEqual([
    { feed, total: 2, opened: 1, saved: 0, seen: 2 },
    { feed: second, total: 1, opened: 0, saved: 1, seen: 0 },
  ]);
});

test("both grids load the same cached thumbnails as the list", () => {
  const render = (layout: "grid" | "list" | "grid5") =>
    renderToStaticMarkup(
      <StoryList layout={layout}>
        <Story
          article={article}
          feed={feed}
          priority="auto"
          open={noop}
          act={noop}
        />
      </StoryList>,
    );
  for (const layout of ["grid", "list", "grid5"] as const)
    expect(render(layout)).toContain("/api/images/8?size=card&amp;v=abc");
});

test("paragraph resume starts only when the text reaches the reading edge", () => {
  const blocks = [
    { top: 320, bottom: 390 },
    { top: 400, bottom: 480 },
  ].map((rect) => ({ getBoundingClientRect: () => rect }));
  expect(paragraphAt(blocks, 14)).toBe(0);
  expect(paragraphAt(blocks, 320)).toBe(1);
  expect(paragraphAt(blocks, 390)).toBe(2);
  expect(paragraphAt(blocks, 420)).toBe(2);
  expect(paragraphAt(blocks, 480)).toBe(0);
});

test("statistics include per-source read counts and an empty library message", () => {
  const render = (feeds: Feed[], articles: Article[]) =>
    renderToStaticMarkup(
      <Statistics feeds={feeds} articles={articles} close={noop} goto={noop} />,
    );
  expect(render([feed], [{ ...article, seen: 1 }])).toContain("1 read");
  expect(render([], [])).toContain("No subscriptions yet.");
});

test("article actions follow the pointer, flip at edges and align with the dots", () => {
  const pos = (x: number, y: number) =>
    menuPosition({ x, y }, 226, 120, 1000, 700);
  expect(pos(35, 51)).toEqual({ left: 39, top: 55 });
  expect(pos(980, 670)).toEqual({ left: 750, top: 546 });
  expect(pos(980, 40)).toEqual({ left: 750, top: 44 });
  expect(pos(25, 670)).toEqual({ left: 29, top: 546 });
  expect(
    menuPosition({ x: 100, y: 75 }, 226, 120, 375, 790, {
      right: 100,
      bottom: 75,
      top: 44,
    }),
  ).toEqual({ left: 8, top: 79 });
});
