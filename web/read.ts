// Article bottoms are ordered in every layout. Equal bottoms form one grid row.
// Only measure the rows crossed by this scroll, even after a large jump.
export function crossedUnread(
  rows: ArrayLike<{
    getBoundingClientRect(): { bottom: number };
    dataset: { [key: string]: string | undefined };
  }>,
  top: number,
  distance: number,
) {
  const ids: number[] = [];
  if (distance <= 0) return ids;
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
    if (row.getBoundingClientRect().bottom > top) break;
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
