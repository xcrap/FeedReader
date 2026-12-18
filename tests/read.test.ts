import { expect, test } from "bun:test";
import { crossedUnread, groupUnread } from "../web/read";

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
