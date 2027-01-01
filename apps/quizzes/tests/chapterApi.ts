// Chapters for the choices of this remote's tests: more of them than one page holds, searched by name as the server does.
export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export const CHAPTERS = Array.from({ length: 304 }, (_, i) => ({
  id: `c${i + 1}`,
  name: `Kapitola ${String(i + 1).padStart(3, '0')}`,
  ownerId: 'alice-sub',
  ownerName: 'Alice',
  updated: '2026-12-12T10:00:00Z',
}));

/** `listChapters`: a part by name, and the number of all that match. */
export function listChapters(url: URL, chapters = CHAPTERS): Response {
  const name = (url.searchParams.get('name') ?? '').toLowerCase();
  const size = Number(url.searchParams.get('size') ?? 20);
  const found = chapters.filter((c) => c.name.toLowerCase().includes(name));
  return json({ elements: found.slice(0, size), total: found.length, page: 0, size });
}

/** `getChapterSummary` by the path's id; 404 for an unknown one. */
export function chapterSummary(url: URL): Response {
  const found = CHAPTERS.find((c) => url.pathname === `/api/chapters/${c.id}/summary`);
  return found ? json(found) : json({ type: 'about:blank', title: 'x', status: 404, code: 'NOT_FOUND' }, 404);
}
