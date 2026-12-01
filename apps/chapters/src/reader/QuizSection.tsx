import { useListQuizResults } from '@mish/api-client/assessment';
import { useListQuizzes } from '@mish/api-client/quizzes';
import { useFormat, useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { useProblemText } from '../common/problem';
import styles from './QuizSection.module.css';

/** The quizzes remote's base path (apps/shell/src/remotes.ts); the chapters remote links to it by path, as to models. */
const QUIZZES = '/quizzes';
/** A chapter has a handful of quizzes; the section is one page, not a listing. */
const MAX_QUIZZES = 20;

/**
 * "Ověřte si znalosti" under the text of a chapter (#48, #84, R46): the published quizzes of the chapter, each with the
 * reader's latest result when there is one. The quizzes are composed here from the quizzes API (R25: a chapter carries
 * no quizzes itself, CH-011). A chapter without quizzes gets no section at all. Its own chunk, loaded after the text,
 * so the reader's first load does not grow (nfr.md reader budget).
 */
export default function QuizSection({ chapterId }: { chapterId: string }) {
  const { t } = useTranslation('chapters');
  const format = useFormat();
  const problemText = useProblemText();
  // Only published quizzes: a teacher's own list would also hold drafts (D7), which are no study material.
  const quizzes = useListQuizzes({
    chapterId,
    state: 'published',
    sortBy: 'name',
    sortDir: 'asc',
    page: 0,
    size: MAX_QUIZZES,
  });
  const elements = quizzes.data?.elements ?? [];
  // One request for the latest result of every quiz of the chapter (R46 `latestPerQuiz`), not one per quiz.
  const results = useListQuizResults(
    { chapterId, latestPerQuiz: true, page: 0, size: MAX_QUIZZES },
    { query: { enabled: elements.length > 0 } },
  );
  const latest = new Map((results.data?.elements ?? []).map((result) => [result.quizId, result]));

  if (quizzes.isError && !quizzes.data)
    return (
      <section className={styles.section} aria-labelledby="chapter-quizzes">
        <h2 id="chapter-quizzes" className={styles.title}>
          {t('reader.quizzes.title')}
        </h2>
        <p role="alert">{t('reader.quizzes.error', { reason: problemText(quizzes.error) })}</p>
        <div>
          <Button variant="secondary" onPress={() => void quizzes.refetch()}>
            {t('common.retry')}
          </Button>
        </div>
      </section>
    );
  if (elements.length === 0) return null;

  return (
    <section className={styles.section} aria-labelledby="chapter-quizzes">
      <h2 id="chapter-quizzes" className={styles.title}>
        {t('reader.quizzes.title')}
      </h2>
      <ul className={styles.list}>
        {elements.map((quiz) => {
          const id = quiz.id ?? '';
          const result = latest.get(id);
          return (
            <li key={id} className={styles.item}>
              <div className={styles.main}>
                <a className={styles.name} href={`${QUIZZES}/${encodeURIComponent(id)}`}>
                  {quiz.name ?? t('reader.quizzes.unnamed')}
                </a>
                <span className={styles.meta}>
                  {t('reader.quizzes.questions', { count: quiz.questionCount })} ·{' '}
                  {quiz.timeLimit > 0
                    ? t('reader.quizzes.limit', { minutes: quiz.timeLimit })
                    : t('reader.quizzes.noLimit')}
                </span>
              </div>
              {result?.id ? (
                <p className={styles.result}>
                  {t('reader.quizzes.latest')}{' '}
                  <a href={`${QUIZZES}/vysledky/${encodeURIComponent(result.id)}`}>
                    {t('reader.quizzes.score', {
                      percentage: format.percentage(result.percentage, { wholeDown: true }),
                      score: result.totalScore,
                      max: result.maxScore,
                    })}
                  </a>
                  {result.created ? <span className={styles.meta}> · {format.date(result.created)}</span> : null}
                </p>
              ) : results.isSuccess ? (
                <p className={styles.result}>
                  <span className={styles.meta}>{t('reader.quizzes.noResult')}</span>
                </p>
              ) : results.isError ? null : (
                // The result line keeps its place while the results load, so nothing below jumps when they arrive
                // (DEVCR-M3-10 NIT-2; the perf spec measures CLS on the seed chapter, which has quizzes).
                <p className={`${styles.result} ${styles.pending}`} aria-hidden="true" data-pending="" />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
