import { useQuery } from '@tanstack/react-query';
import { getChapter, getGetChapterQueryKey } from '@mish/api-client/chapters';
import type { ChapterContent } from '@mish/content';

/** QZ-094: what a question can point at in the quiz's chapter, as the chapter is now. */
export type Subchapters =
  { status: 'noChapter' | 'loading' | 'failed' } | { status: 'ready'; list: readonly { id: string; title: string }[] };

export function useSubchapters(chapterId: string | null): Subchapters {
  const query = useQuery({
    // Under the chapter's own key, so a save of the chapter in this session reads it again.
    queryKey: [...getGetChapterQueryKey(chapterId ?? ''), 'subchapters'],
    enabled: chapterId !== null,
    refetchOnMount: 'always',
    queryFn: async ({ signal }) => {
      // Fetched with the chapter: a quiz without one loads none of it (the editor route's budget).
      const [chapter, { buildOutline }] = await Promise.all([
        getChapter(chapterId ?? '', { signal }),
        import('@mish/content'),
      ]);
      const content = (chapter.content ?? { blocks: [] }) as ChapterContent;
      return buildOutline(content).subchapters.map((s) => ({ id: s.id, title: s.title }));
    },
  });
  if (chapterId === null) return { status: 'noChapter' };
  if (query.data) return { status: 'ready', list: query.data };
  return { status: query.isError ? 'failed' : 'loading' };
}

/** A chosen subchapter the chapter, as read, does not have (any more). Not judged while it is not read. */
export const placeGone = (places: Subchapters, subchapterId: string | undefined): boolean =>
  places.status === 'ready' && !!subchapterId && !places.list.some((s) => s.id === subchapterId);
