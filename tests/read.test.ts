import { expect, test } from "bun:test";
import { atFeedEnd, crossedUnread, groupUnread } from "../web/read";

function articles(bottoms: number[], seen: number[] = []) {
  return bottoms.map((bottom, i) => ({
    dataset: { unreadId: seen.includes(i + 1) ? undefined : String(i + 1) },
    getBoundingClientRect: () => ({ bottom }),
  }));
}
test("a row must pass the top completely on a downward scroll", () => {
  const rows = articles([-51, -50, -49, 0, 1, 80]);
  expect(crossedUnread(rows, 0, 50)).toEqual([3, 4]);
  expect(crossedUnread(rows, 0, 0)).toEqual([]);
  expect(crossedUnread(rows, 0, -80)).toEqual([]);
  expect(crossedUnread([], 0, 100)).toEqual([]);
});
test("fast scrolling includes whole grid rows and skips read articles", () => {
  const rows = articles(
    [-250, -250, -250, -50, -50, -50, 20, 20, 20, 250],
    [5],
  );
  expect(crossedUnread(rows, 20, 220)).toEqual([4, 6, 7, 8, 9]);
  expect(crossedUnread(rows, 20, 1200)).toEqual([1, 2, 3, 4, 6, 7, 8, 9]);
});
test("folder counters select only unread ids within their child feeds", () => {
  const byFeed = groupUnread([
    { id: 1, seen: 1, feedId: 1 },
    { id: 2, seen: 0, feedId: 1 },
    { id: 3, seen: 0, feedId: 2 },
    { id: 4, seen: 0, feedId: 3 },
  ]);
  expect([1, 2, 5].flatMap((id) => byFeed.get(id) ?? [])).toEqual([2, 3]);
  expect(byFeed.get(3)).toEqual([4]);
});

test("the last two visible rows in a three column grid finish with the scroll", () => {
  const page = { scrollHeight: 4599, clientHeight: 958, scrollTop: 3641 };
  const rows = articles(
    [-540, -540, -540, -48, -48, -48, 401, 401, 401, 875, 875, 875],
    [1, 2, 3, 4, 5, 6],
  );
  expect(atFeedEnd(page, false)).toBe(true);
  expect(crossedUnread(rows, 0, 20, atFeedEnd(page, false))).toEqual([
    7, 8, 9, 10, 11, 12,
  ]);
  expect(crossedUnread(rows, 0, 20, atFeedEnd(page, true))).toEqual([]);
  expect(atFeedEnd({ ...page, scrollTop: 3640.5 }, false)).toBe(true);
  expect(atFeedEnd({ ...page, scrollTop: 3637 }, false)).toBe(false);
});
test("a fast scroll to the end includes crossed and final rows, never earlier rows", () => {
  const rows = articles([-801, -800, -799, 0, 160, 590, 800], [5]);
  expect(crossedUnread(rows, 0, 800, true)).toEqual([3, 4, 6, 7]);
  expect(crossedUnread(rows, 0, -1, true)).toEqual([]);
});
test("a deliberate scroll on a short or restored final screen only finishes visible rows", () => {
  const page = { scrollTop: 0, scrollHeight: 900, clientHeight: 900 };
  const rows = articles([160, 300, 650], [2]);
  expect(crossedUnread(rows, 0, 0)).toEqual([]);
  expect(crossedUnread(rows, 0, 0, atFeedEnd(page, false))).toEqual([1, 3]);
  expect(crossedUnread(articles([-40, 20, 85, 130]), 20, 0, true)).toEqual([
    3, 4,
  ]);
});
