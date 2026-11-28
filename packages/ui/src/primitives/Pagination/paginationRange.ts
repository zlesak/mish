export type PageItem = { type: 'page'; page: number } | { type: 'gap'; key: string };

/**
 * Pages to show: always the first and last, the current one with `siblings` on each side, and a gap marker where
 * pages are skipped. A gap never hides a single page (1 … 3 becomes 1 2 3), so the number of items stays stable.
 */
export function paginationRange(page: number, pageCount: number, siblings = 1): PageItem[] {
  if (pageCount < 1) return [];
  const current = Math.min(Math.max(1, page), pageCount);
  const slots = 2 * siblings + 5; // first, last, current, siblings and two gaps
  const pages = (from: number, to: number): PageItem[] =>
    Array.from({ length: to - from + 1 }, (_, i) => ({ type: 'page', page: from + i }));
  if (pageCount <= slots) return pages(1, pageCount);

  const left = Math.max(current - siblings, 1);
  const right = Math.min(current + siblings, pageCount);
  const showLeftGap = left > 3;
  const showRightGap = right < pageCount - 2;
  if (!showLeftGap) return [...pages(1, slots - 2), { type: 'gap', key: 'end' }, ...pages(pageCount, pageCount)];
  if (!showRightGap) {
    return [...pages(1, 1), { type: 'gap', key: 'start' }, ...pages(pageCount - (slots - 3), pageCount)];
  }
  return [
    ...pages(1, 1),
    { type: 'gap', key: 'start' },
    ...pages(left, right),
    { type: 'gap', key: 'end' },
    ...pages(pageCount, pageCount),
  ];
}
