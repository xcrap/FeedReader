import { activity } from "../web/LibraryTools";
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

test("masonry counts only crossed cards when neighboring columns have taller photos", () => {
  const rows = [300, -51, -50, 0, 1, -24, 152].map((bottom, i) => ({
    dataset: { unreadId: String(i + 1) },
    getBoundingClientRect: () => ({ bottom }),
  }));
  expect(crossedUnread(rows, 0, 50, false, true)).toEqual([4, 6]);
  expect(crossedUnread(rows, 0, 50, true, true)).toEqual([1, 4, 5, 6, 7]);
  expect(crossedUnread(rows, 0, 0, true, true)).toEqual([1, 5, 7]);
  expect(crossedUnread(rows, 0, -50, true, true)).toEqual([]);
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

test("masonry renders accessible photo, article, alternative sources and save controls", () => {
  const html = renderToStaticMarkup(
    <>
      <Layout layout="masonry" change={noop} />
      <StoryList layout="masonry">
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
  expect(html).toContain("Masonry view");
  expect(html).toContain("stories masonry");
  expect(html).toContain("View photo for Winter light");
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
