import { useListMyAttempts, useListQuizResults } from '@mish/api-client/assessment';
import { useListQuizzes, type QuickQuiz } from '@mish/api-client/quizzes';
import { useFormat, usePartialNote, useTranslation, type TFunction } from '@mish/i18n';
import { useRef, useState } from 'react';
import { Button } from '@mish/ui/button';
import { useRetryFocus } from '@mish/ui/notification';
import { useProblemText } from '../common/problem';
import { useViewer } from '../common/viewer';
import styles from './QuizSection.module.css';

/** The quizzes remote's base path (apps/shell/src/remotes.ts); the chapters remote links to it by path, as to models. */
const QUIZZES = '/quizzes';
/** A chapter has a handful of quizzes; the section is one page, not a listing: the rest is in the quizzes listing. */
const MAX_QUIZZES = 20;
/** The API's largest page: a latest result of any quiz of the chapter may be newer than those of the ones shown. */
const MAX_RESULTS = 100;
/** The API's most running attempts in one read. */
const MAX_RUNNING = 20;

/** The id of the section's heading, where "a quiz follows" leads. */
const HEADING_ID = 'chapter-quizzes';
/** The published quizzes of the chapter: a teacher's own list would also hold drafts (D7), which are no study material. */
const quizzesOf = (chapterId: string) =>
  ({ chapterId, state: 'published', sortBy: 'name', sortDir: 'asc', page: 0, size: MAX_QUIZZES }) as const;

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
  const quizzes = useListQuizzes(quizzesOf(chapterId));
  const elements = quizzes.data?.elements ?? [];
  const partialNote = usePartialNote();
  const note = partialNote('quizzesOnly', quizzes.data);
  // The listing's own filter; the scope in the address keeps a teacher's remembered "Moje" out (#57).
  const allHref = `${QUIZZES}?chapter=${encodeURIComponent(chapterId)}&scope=all&state=published`;
  // #1058: a started quiz is not "not filled in". What is said of the reader's attempts was read in this visit: the
  // cache of the last one may be before a start or a hand-in.
  const attempts = useListMyAttempts(
    { state: 'in-progress', size: MAX_RUNNING },
    { query: { enabled: elements.length > 0, refetchOnMount: 'always' } },
  );
  const attemptsDone = attempts.isFetchedAfterMount || attempts.isPaused;
  // One request for the latest result of every quiz of the chapter (R46 `latestPerQuiz`), not one per quiz. Read after
  // the running attempts: that read closes one whose time is over, and its result is there only then.
  const results = useListQuizResults(
    { chapterId, latestPerQuiz: true, page: 0, size: MAX_RESULTS },
    { query: { enabled: elements.length > 0 && attemptsDone, staleTime: 0, refetchOnMount: 'always' } },
  );
  const read = attemptsDone && (results.isFetchedAfterMount || results.isPaused);
  const latest = new Map((results.data?.elements ?? []).map((result) => [result.quizId, result]));
  const startedKnown = attempts.isSuccess;
  const running = new Set(
    startedKnown && Array.isArray(attempts.data) ? attempts.data.map((attempt) => attempt.quizId) : [],
  );
  const viewer = useViewer();
  const student = !viewer.isTeacher && !viewer.isAdmin;
  // #441: once a pressed "Zkusit znovu" has brought the quizzes, the keyboard goes to the heading (after one that failed
  // again, to the new button), not to <body>; nothing moves while it is pending (useRetryFocus). After a retry the
  // section stays, so the heading is there through the pending read and when the chapter turns out to have no quizzes
  // (the section then says so: the reader asked, the answer is in place, not a section that vanishes with the focus).
  const failed = quizzes.isError && !quizzes.data;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const retryFocus = useRetryFocus(quizzes.isSuccess, failed, headingRef);
  const [retried, setRetried] = useState(false);

  if (failed)
    return (
      <section className={styles.section} aria-labelledby={HEADING_ID}>
        <h2 id={HEADING_ID} ref={headingRef} tabIndex={-1} className={styles.title}>
          {t('reader.quizzes.title')}
        </h2>
        <p role="alert">{t('reader.quizzes.error', { reason: problemText(quizzes.error) })}</p>
        <div>
          <Button
            id={retryFocus.retryId}
            variant="secondary"
            onPress={(event) => {
              setRetried(true);
              retryFocus.arm(event.target, quizzes.refetch());
            }}
          >
            {t('common.retry')}
          </Button>
        </div>
      </section>
    );
  if (elements.length === 0 && !retried) return null;
  if (elements.length === 0)
    return (
      <section className={styles.section} aria-labelledby={HEADING_ID}>
        <h2 id={HEADING_ID} ref={headingRef} tabIndex={-1} className={styles.title}>
          {t('reader.quizzes.title')}
        </h2>
        {quizzes.isPending ? <p role="status">{t('common.loading')}</p> : <p>{t('reader.quizzes.empty')}</p>}
      </section>
    );

  return (
    <section className={styles.section} aria-labelledby={HEADING_ID}>
      <h2 id={HEADING_ID} ref={headingRef} tabIndex={-1} className={styles.title}>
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
                  {t('reader.quizzes.questions', { count: quiz.questionCount })} · {limitText(t, quiz)}
                  {quiz.dueAt ? (
                    <>
                      {' · '}
                      {dueText(t, quiz, format.dateTime(quiz.dueAt))}
                    </>
                  ) : null}
                </span>
              </div>
              {!read ? (
                // The line keeps its place while the reads run, so nothing below jumps when they arrive (the
                // perf spec measures CLS on the seed chapter, which has quizzes).
                <p className={`${styles.result} ${styles.pending}`} aria-hidden="true" data-pending="" />
              ) : (
                <>
                  {running.has(id) ? (
                    <p className={styles.result}>
                      {t('reader.quizzes.running')}{' '}
                      <a href={`${QUIZZES}/${encodeURIComponent(id)}/attempt`}>{t('reader.quizzes.resume')}</a>
                    </p>
                  ) : null}
                  {result?.id ? (
                    <p className={styles.result}>
                      {t('reader.quizzes.latest')}{' '}
                      <a href={`${QUIZZES}/results/${encodeURIComponent(result.id)}`}>
                        {t('reader.quizzes.score', {
                          percentage: format.percentage(result.percentage, {
                            score: { passPercent: result.passPercent ?? 60 },
                          }),
                          score: result.totalScore,
                          max: result.maxScore,
                        })}
                      </a>
                      {result.created ? <span className={styles.meta}> · {format.date(result.created)}</span> : null}
                    </p>
                  ) : startedKnown && results.isSuccess && !running.has(id) ? (
                    <p className={styles.result}>
                      <span className={styles.meta}>{t('reader.quizzes.noResult')}</span>
                    </p>
                  ) : null}
                </>
              )}
            </li>
          );
        })}
      </ul>
      {note ? (
        <p>
          {note} <a href={allHref}>{t('reader.quizzes.all', { count: quizzes.data?.total ?? 0 })}</a>
        </p>
      ) : null}
      {/* #1058: the words of the result (quiz-player:result.teacherSees). */}
      {student ? <p className={styles.meta}>{t('reader.quizzes.teacherSees')}</p> : null}
    </section>
  );
}

/** The date of a quiz in the line about it; one that closes the quiz says so (QZ-093). */
function dueText(t: TFunction, quiz: { pastDue?: boolean; closeAfterDue?: boolean }, date: string) {
  if (quiz.closeAfterDue)
    return quiz.pastDue ? t('reader.quizzes.closed', { date }) : t('reader.quizzes.closes', { date });
  return quiz.pastDue ? t('reader.quizzes.pastDue', { date }) : t('reader.quizzes.due', { date });
}

/**
 * #1057: under the text of the last subchapter, that quizzes follow – their section lies below the model's column, under
 * the edge of a computer's window. The same request as the section's (one call); nothing without a quiz.
 */
export function QuizAhead({ chapterId }: { chapterId: string }) {
  const { t } = useTranslation('chapters');
  const quizzes = useListQuizzes(quizzesOf(chapterId));
  const count = quizzes.data?.total ?? 0;
  if (!quizzes.data?.elements?.length) return null;
  return (
    <p className={styles.ahead}>
      <span>{t('reader.quizzes.ahead', { count })}</span>{' '}
      <Button
        variant="quiet"
        onPress={() => {
          const heading = document.getElementById(HEADING_ID);
          heading?.scrollIntoView?.({ block: 'start' });
          heading?.focus({ preventScroll: true });
        }}
      >
        {t('reader.quizzes.title')}
      </Button>
    </p>
  );
}

/** The limit of a quiz under the text; the reader's own (QZ-095) is said as hers. */
function limitText(t: TFunction<'chapters'>, { timeLimit, ownTimeLimit }: QuickQuiz): string {
  if (ownTimeLimit === undefined)
    return timeLimit > 0 ? t('reader.quizzes.limit', { minutes: timeLimit }) : t('reader.quizzes.noLimit');
  return ownTimeLimit > 0 ? t('reader.quizzes.ownLimit', { minutes: ownTimeLimit }) : t('reader.quizzes.ownNoLimit');
}
