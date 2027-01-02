import { useMemo, useState } from 'react';
import { useListChapters } from '@mish/api-client/chapters';
import type { QuizWithAnswers } from '@mish/api-client/quizzes';
import { useTranslation } from '@mish/i18n';
import { useChapterGone, useChapterNames } from '../common/useChapterNames';
import type { ChapterChoice } from './ChapterField';
import { checkDraft } from './check';
import type { Draft } from './draft';
import { modelStatuses, useModels } from './useModels';
import { useSubchapters } from './useSubchapters';

/**
 * Kontrola over the draft, with what it needs read: the models of the texture questions and the chapters. Also the
 * linked chapter as the form names it, which comes from the same reads.
 */
export function useQuizCheck(quiz: QuizWithAnswers | undefined, draft: Draft) {
  const { t } = useTranslation('quiz-editor');
  const modelIds = useMemo(
    () => [...new Set(draft.questions.flatMap((q) => (q.type === 'TEXTURE_CLICK' && q.modelId ? [q.modelId] : [])))],
    [draft.questions],
  );
  const models = useModels(modelIds);
  const places = useSubchapters(draft.chapterId);
  const chapterList = useListChapters({ size: 100, sortBy: 'name', sortDir: 'asc' });
  // The chapter chosen here: the choice searches all of them, this list holds only the first.
  const [pickedChapter, setPickedChapter] = useState<ChapterChoice | null>(null);
  const linkedName =
    chapterList.data?.elements.find((c) => c.id === draft.chapterId)?.name ??
    (pickedChapter?.id === draft.chapterId ? pickedChapter?.name : undefined) ??
    (quiz?.chapterId === draft.chapterId ? quiz?.chapterName : undefined);
  // Neither (a restored local draft of a chapter past the list): read by its id; one that cannot be read shows by it.
  const otherName = useChapterNames(draft.chapterId && !linkedName && !chapterList.isPending ? [draft.chapterId] : []);
  // #724: a restored draft may hold a chapter that was deleted since.
  const chapterGone = useChapterGone(linkedName || draft.chapterId === quiz?.chapterId ? null : draft.chapterId);
  const chapterMayExist =
    draft.chapterId === null ||
    // The quiz's own chapter and one just chosen stand, whether the list shows them or not.
    draft.chapterId === quiz?.chapterId ||
    draft.chapterId === pickedChapter?.id ||
    chapterList.data?.elements.some((c) => c.id === draft.chapterId) ||
    // Not judged while the list is loading, failed, or may not show everything.
    !chapterList.isSuccess ||
    chapterList.data.total > chapterList.data.elements.length;
  const chapterExists = !chapterGone && chapterMayExist;

  const statusKey = [...models]
    .map(([id, m]) => `${id}:${m.status}:${m.model?.version ?? ''}:${m.model?.state ?? ''}`)
    .join('|');
  const check = useMemo(
    () => checkDraft({ draft, models: modelStatuses(models), chapterExists }),
    // `models` is rebuilt on every render; `statusKey` says when what the check reads of it has changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps, @eslint-react/exhaustive-deps
    [draft, statusKey, chapterExists],
  );

  return {
    check,
    models,
    places,
    chapterExists,
    chaptersFailed: chapterList.isError,
    chapter: draft.chapterId
      ? {
          id: draft.chapterId,
          name: chapterGone ? t('basics.chapterGone') : (linkedName ?? otherName(draft.chapterId) ?? draft.chapterId),
        }
      : null,
    /** The chapter picked in the form; the caller puts it into the draft. */
    noteChapter(chapter: ChapterChoice | null) {
      // The same one confirmed again says nothing new about it.
      if (chapter?.id !== draft.chapterId) setPickedChapter(chapter);
    },
  };
}
