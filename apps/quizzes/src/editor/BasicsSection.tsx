// "Název a nastavení" of the editor with what stands under it for a stored quiz.
import { useEffect, useRef, useState } from 'react';
import { useListQuizTimeExceptions, type QuizWithAnswers } from '@mish/api-client/quizzes';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { LazySection, lazyRetry } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { BasicsPanel } from './BasicsPanel';
import { focusField } from './fields';
import type { useQuizCheck } from './useQuizCheck';
import type { useQuizDraft } from './useQuizDraft';
import styles from './Editor.module.css';

// Its own chunk, loaded when the teacher opens it: the editor's budgets have no room for the list and the pickers.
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
      {/* QZ-095: of the stored quiz. */}
      {quiz?.id ? <MoreTime quizId={quiz.id} limit={quiz.timeLimit} /> : null}
    </div>
  );
}

/** "Čas navíc" as a heading that opens. `limit`: the stored quiz's minutes, 0 = none. */
export function MoreTime({ quizId, limit }: { quizId: string; limit: number }) {
  const { t } = useTranslation('quiz-editor');
  const [pressed, setPressed] = useState<boolean>();
  // Without a limit nothing is offered; entries set before are still said, as a new limit brings them back.
  const kept = useListQuizTimeExceptions(quizId, { query: { enabled: limit === 0, refetchOnMount: 'always' } });
  const entries = kept.data?.elements;
  // A read that failed is said, open, by the list itself; the count outlasts a retry, which makes the query pending.
  const failed = limit === 0 && kept.errorUpdateCount > 0;
  const open = pressed ?? failed;
  const shown = limit > 0 || !!entries?.length || (!entries && failed);
  useLeftFocus(shown);
  if (!shown) return null;

  return (
    <div className={styles.panel}>
      <h2 className={styles.panelTitle}>
        <Button variant="secondary" aria-expanded={open} onPress={() => setPressed(!open)}>
          {limit === 0 && entries ? t('moreTime.kept') : t('moreTime.open')}
        </Button>
      </h2>
      {open ? (
        <LazySection fallback={<Skeleton label={t('moreTime.open')} rows={2} />}>
          <TimeExceptions quizId={quizId} limit={limit} />
        </LazySection>
      ) : null}
    </div>
  );
}

/** The last kept entry removed takes the section with it: the keyboard goes to the limit, which is what is left. */
function useLeftFocus(shown: boolean) {
  const wasRef = useRef(false);
  useEffect(() => {
    if (!shown && wasRef.current && document.activeElement === document.body) focusField(document, ['/timeLimit']);
    wasRef.current = shown;
  }, [shown]);
}
