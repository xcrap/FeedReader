// scrollTop can be fractional even though the two heights are integers.
// The bottom of a partially rendered timeline is only a loading boundary.
export function atFeedEnd(
  page: Pick<HTMLElement, "scrollTop" | "clientHeight" | "scrollHeight">,
  hasMore: boolean,
) {
  return (
    !hasMore && page.scrollHeight - page.clientHeight - page.scrollTop <= 1
  );
}

// Equal bottoms form a grid row. Masonry cards can end out of order.
export function crossedUnread(
  rows: ArrayLike<{
    getBoundingClientRect(): { bottom: number };
    dataset: { [key: string]: string | undefined };
  }>,
  top: number,
  distance: number,
  finish = false,
  masonry = false,
) {
  const ids: number[] = [];
  if (distance < 0 || (distance === 0 && !finish)) return ids;
  if (masonry) {
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      if (!row.dataset.unreadId) continue;
      const bottom = row.getBoundingClientRect().bottom;
      if (bottom > top - distance && (bottom <= top || finish))
        ids.push(Number(row.dataset.unreadId));
    }
    return ids;
  }
  let low = 0,
    high = rows.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (rows[mid]!.getBoundingClientRect().bottom <= top - distance)
      low = mid + 1;
    else high = mid;
  }
  for (let i = low; i < rows.length; i++) {
    const row = rows[i]!;
    // At the real end the rows still in view can never cross the top.
    // Keep the lower bound above so a restored position skips earlier rows.
    if (!finish && row.getBoundingClientRect().bottom > top) break;
    if (row.dataset.unreadId) ids.push(Number(row.dataset.unreadId));
  }
  return ids;
}

export function groupUnread(
  articles: readonly { id: number; feedId: number; seen: number }[],
) {
  const groups = new Map<number, number[]>();
  for (const { id, feedId, seen } of articles) {
    if (seen) continue;
    const ids = groups.get(feedId);
    if (ids) ids.push(id);
    else groups.set(feedId, [id]);
  }
  return groups;
}
