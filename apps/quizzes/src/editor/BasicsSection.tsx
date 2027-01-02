// "Název a nastavení" of the editor with what stands under it for a stored quiz.
import type { QuizWithAnswers } from '@mish/api-client/quizzes';
import { useTranslation } from '@mish/i18n';
import { LazySection, lazyRetry } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { BasicsPanel } from './BasicsPanel';
import type { useQuizCheck } from './useQuizCheck';
import type { useQuizDraft } from './useQuizDraft';

// Its own chunk: the pickers and the searches are not part of the editor's first load.
const TimeExceptions = lazyRetry(() => import('./TimeExceptions'));

export function BasicsSection({
  form,
  data,
  messages,
  quiz,
}: {
  form: ReturnType<typeof useQuizDraft>;
  data: ReturnType<typeof useQuizCheck>;
  messages: ReadonlyMap<string, string>;
  quiz: QuizWithAnswers | undefined;
}) {
  const { t } = useTranslation('quiz-editor');
  return (
    <div onFocus={() => form.show(null)}>
      <BasicsPanel
        draft={form.draft}
        onChange={form.changeBasics}
        messages={messages}
        chapter={data.chapter}
        onChapter={(chapter) => {
          data.noteChapter(chapter);
          form.changeBasics({ chapterId: chapter?.id ?? null });
        }}
        chaptersFailed={data.chaptersFailed}
        joinedChapter={quiz?.chapterId ? { id: quiz.chapterId, name: quiz.chapterName ?? quiz.chapterId } : undefined}
        stored={quiz?.id ? { passPercent: form.initial.passPercent } : undefined}
      />
      {/* QZ-095: of the stored quiz, and offered only where it has a limit. */}
      {quiz?.id && quiz.timeLimit > 0 ? (
        <LazySection fallback={<Skeleton label={t('moreTime.loading')} rows={2} />}>
          <TimeExceptions quizId={quiz.id} />
        </LazySection>
      ) : null}
    </div>
  );
}
