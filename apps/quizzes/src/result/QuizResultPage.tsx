// One finished attempt `results/:resultId` (#70, R45–R47, screen "Kvízy" 4): the score first, then question after
// question with the outcome (Správně / Špatně / Nezodpovězeno) and the student's answer. Correct answers appear only
// when the API sends `correctAnswer` (R47: the server decides, the field is simply missing otherwise); without them the
// page says the teacher has not published them. The result stays readable after the quiz is deleted (ASM-043). The API
// names the student only on somebody else's result (ASM-070); the name stays out of the page's title.
import { useEffect, useRef, useState, type ComponentType } from 'react';
import { Link, useParams } from 'react-router';
import { gradeOf, passPercentOf } from '@mish/quiz-core';
import { useFormat, useTranslation } from '@mish/i18n';
import { Button, linkButtonClass } from '@mish/ui/button';
import { Notification, usePageRetryFocus } from '@mish/ui/notification';
import { failureKind, StatePage } from '@mish/remote-kit/state-page';
import { Skeleton } from '@mish/ui/skeleton';
import type { RemotePageProps } from '@mish/mf-config/contract';
import { isApiError, useDropGone } from '@mish/api-client';
import { useGetQuizAttemptState, useGetQuizResult } from '@mish/api-client/assessment';
import { useGetQuizSummary } from '@mish/api-client/quizzes';
import { useProblemText } from '../player/problem';
import { chapterHref } from '../common/chapter-link';
import { useViewer } from '../common/viewer';
import { hrefs, pressOnce, START_STATE } from '../routes';
import { AttemptColumns } from '../player/AttemptColumns';
import { ResultItem } from './ResultItem';
import styles from '../player/Player.module.css';
import { UnavailablePage } from '@mish/remote-kit/unavailable-page';

const isGone = (error: unknown) => isApiError(error) && [403, 404].includes(error.status);

/**
 * What the API answered for `id` during this visit of the page. Data kept from an earlier visit never counts; a later
 * read that fails in passing keeps the last answer (the link must not go from under the keyboard); 403 and 404 drop it.
 */
function useVisitAnswer<Q extends { data: unknown; error: unknown; isError: boolean; isFetchedAfterMount: boolean }>(
  id: string,
  query: Q,
): Q['data'] | undefined {
  const [kept, setKept] = useState<{ id: string; data: Q['data'] }>();
  let next = kept?.id === id ? kept : undefined;
  if (query.isError && isGone(query.error)) next = undefined;
  else if (query.isFetchedAfterMount && !query.isError && query.data !== undefined && query.data !== next?.data)
    next = { id, data: query.data };
  if (next !== kept) setKept(next);
  return next?.data;
}

/**
 * "Zkusit znovu" (ASM-069): only a student at their own result, and only while the API says that a new attempt can be
 * started: the quiz is there for them and published, none is running and one is left (ASM-049). Both are asked again
 * whenever the result is opened; until both have answered, nothing is offered.
 */
function useCanRetry(quizId: string, ownByStudent: boolean): boolean {
  const options = { query: { enabled: ownByStudent, retry: false, refetchOnMount: 'always' as const } };
  const quiz = useVisitAnswer(quizId, useGetQuizSummary(quizId, options));
  const mine = useVisitAnswer(quizId, useGetQuizAttemptState({ quizId }, options));
  if (!ownByStudent || !quiz || !mine) return false;
  const max = quiz.maxAttempts ?? null;
  return quiz.state === 'published' && !mine.running && (max === null || mine.attemptsUsed < max);
}

/** "Moje výsledky", from a page the remote gives no base path to (apps/shell/src/remotes.ts). */
const RESULTS_PATH = hrefs.results('/quizzes');

export function QuizResultPage({ Page }: { Page: ComponentType<RemotePageProps> }) {
  const { resultId = '' } = useParams();
  const { t } = useTranslation('quiz-player');
  const format = useFormat();
  const problemText = useProblemText();
  // Nothing of a result stays in the client after the page is left (ASM-071): it may hold the key with the names of
  // areas, the next visit must show only what the server says then, and an attempt started from here sees none of it.
  const query = useGetQuizResult(resultId, { query: { retry: false, gcTime: 0 } });
  // The step belongs to its result: another one in the same route starts at its summary.
  const [shown, setShown] = useState({ resultId, step: 0 });
  const step = shown.resultId === resultId ? shown.step : 0;
  const focusStepRef = useRef(false);
  const numbersRef = useRef<HTMLElement>(null);
  useEffect(() => {
    // The current number in sight, where the numbers scroll sideways.
    const current = numbersRef.current?.querySelector<HTMLElement>('[aria-current="step"]');
    const list = numbersRef.current;
    if (current && list) list.scrollLeft = current.offsetLeft - list.clientWidth / 2 + current.offsetWidth / 2;
    if (!focusStepRef.current) return;
    focusStepRef.current = false;
    document.getElementById('quiz-step')?.focus();
  }, [step]);

  // #443: after a pressed "Zkusit znovu" that brought the result, the keyboard goes to the page's h1.
  const retryFocus = usePageRetryFocus(query.isSuccess, query.isError);
  const gone = query.isError && isApiError(query.error) && [400, 403, 404, 410].includes(query.error.status);
  // #638: once said to be gone, a later outage must not show the old copy again.
  useDropGone(query.queryKey, gone);

  const viewer = useViewer();
  const ownByStudent = !viewer.isTeacher && !viewer.isAdmin && query.data?.userId === viewer.user?.id;
  const canRetry = useCanRetry(query.data?.quizId ?? '', !!query.data && ownByStudent);

  if (query.isPending) {
    return (
      <Page title={t('result.title')}>
        {/* About as tall as the result's summary card and first question, so the page below does not jump when the
            result arrives (M3-12 perf: CLS 0.091 with 4 rows on the reference network, limit 0.1). */}
        <Skeleton label={t('common.loading')} rows={10} />
      </Page>
    );
  }
  // #638: a later read that fails keeps the loaded result, unless it says the result is not there any more.
  if (query.isError && (!query.data || gone)) {
    // Not there or not for this viewer (D7): the same words for both.
    if (gone)
      return (
        <UnavailablePage
          Page={Page}
          error={query.error}
          focusHeading
          classes={{ primary: linkButtonClass('primary'), secondary: linkButtonClass('secondary') }}
          back={[{ to: RESULTS_PATH, label: t('common.toList') }]}
        />
      );
    return (
      <StatePage
        Page={Page}
        kind={failureKind(query.error)}
        title={t('result.loadFailed')}
        text={problemText(query.error)}
        alert
        actions={
          <>
            <Button id={retryFocus.retryId} onPress={(event) => retryFocus.arm(event.target, query.refetch())}>
              {t('common.retry')}
            </Button>
            <Link className={linkButtonClass('secondary')} to=".." relative="path">
              {t('common.toList')}
            </Link>
          </>
        }
        error={query.error}
      />
    );
  }

  const result = query.data;
  const items = result.items;
  const total = items.length;
  const correctCount = items.filter((i) => i.outcome === 'correct').length;
  const toPractice = items.map((item, index) => ({ item, index })).filter(({ item }) => item.outcome !== 'correct');
  const passPercent = passPercentOf(result.passPercent);
  const grade = gradeOf(result, passPercent);
  const gradeText =
    grade === 'excellent'
      ? t('result.grade.excellent')
      : grade === 'good'
        ? t('result.grade.good')
        : grade === 'passed'
          ? t('result.grade.passed')
          : t('result.grade.failed');
  const goTo = (index: number) => {
    focusStepRef.current = true;
    setShown({ resultId, step: index });
  };
  const stepLabel = (outcome: string, n: number) =>
    outcome === 'correct'
      ? t('result.stepCorrect', { n })
      : outcome === 'incorrect'
        ? t('result.stepIncorrect', { n })
        : t('result.stepUnanswered', { n });
  const mark = (outcome: string) => (outcome === 'correct' ? '✓' : outcome === 'incorrect' ? '✗' : '–');
  // From results/:resultId back to the quiz (`/:quizId`) and its attempt page.
  const quizPath = `../../${encodeURIComponent(result.quizId)}`;

  const item = step === 0 ? undefined : items[step - 1];

  return (
    <Page
      title={t('result.heading', { name: result.name ?? '' })}
      sceneContent={(heading) => (
        <AttemptColumns
          bar={
            <>
              <div className={styles.barName}>
                {heading}
                {/* Sent only for somebody else's result; in the bar, so it stands at every step. */}
                {result.userName !== undefined ? (
                  <p className={styles.barStudent}>
                    {t('result.student', { name: result.userName || t('result.unknownStudent') })}
                  </p>
                ) : null}
              </div>
              <nav ref={numbersRef} aria-label={t('result.parts')} className={styles.barNumbers}>
                <ol className={styles.steps}>
                  <li>
                    <button
                      type="button"
                      className={styles.step}
                      aria-current={step === 0 ? 'step' : undefined}
                      aria-label={t('result.summaryStep')}
                      onClick={() => goTo(0)}
                    >
                      {t('result.summaryShort')}
                    </button>
                  </li>
                  {items.map((item, index) => (
                    <li key={item.questionId}>
                      <button
                        type="button"
                        className={styles.step}
                        data-outcome={item.outcome}
                        aria-current={step === index + 1 ? 'step' : undefined}
                        aria-label={stepLabel(item.outcome, index + 1)}
                        onClick={() => goTo(index + 1)}
                      >
                        <span className={styles.stepNumber}>{index + 1}</span>
                        <span className={styles.stepMark}>{mark(item.outcome)}</span>
                      </button>
                    </li>
                  ))}
                </ol>
              </nav>
              {/* The summary has the score large. */}
              {item ? (
                <div className={styles.barActions}>
                  <p className={styles.barScore}>
                    <strong>{format.percentage(result.percentage, { score: { passPercent } })}</strong>{' '}
                    <span>{t('result.totalScoreValue', { score: result.totalScore, max: result.maxScore })}</span>
                  </p>
                </div>
              ) : null}
            </>
          }
          messages={null}
          model={item?.question.type === 'TEXTURE_CLICK' ? item.questionId : null}
          quizModel={items.some((i) => i.question.type === 'TEXTURE_CLICK')}
          foot={
            <div className={styles.stepButtons}>
              <Button variant="secondary" isDisabled={step === 0} onPress={() => goTo(step - 1)}>
                {t('result.previous')}
              </Button>
              <span className={styles.muted}>
                {step === 0 ? t('result.summaryShort') : t('result.position', { n: step, total })}
              </span>
              <Button isDisabled={step === total} onPress={() => goTo(step + 1)}>
                {t('result.next')}
              </Button>
            </div>
          }
        >
          {step === 0 ? (
            <section className={styles.card} aria-labelledby="quiz-step">
              <h2 id="quiz-step" tabIndex={-1} className={styles.h2}>
                {t('result.score')}
              </h2>
              <div className={styles.score}>
                <span className={styles.scoreBig}>
                  {format.percentage(result.percentage, { score: { passPercent } })}
                </span>
                <span className={styles.prompt}>{gradeText}</span>
                <span className={styles.muted}>
                  {t('result.passMark', { percent: format.percentage(passPercent) })}
                </span>
                <dl className={styles.params}>
                  <div>
                    <dt>{t('result.totalScore')}</dt>
                    <dd>{t('result.totalScoreValue', { score: result.totalScore, max: result.maxScore })}</dd>
                  </div>
                  <div>
                    <dt>{t('result.correctCount')}</dt>
                    <dd>{t('result.correctCountValue', { correct: correctCount, total })}</dd>
                  </div>
                  {result.created ? (
                    <div>
                      <dt>{t('result.submittedAt')}</dt>
                      <dd>{format.dateTime(result.created)}</dd>
                    </div>
                  ) : null}
                  {result.chapterName ? (
                    <div>
                      <dt>{t('result.chapter')}</dt>
                      <dd>
                        {result.chapterId ? (
                          <Link to={chapterHref(result.chapterId)}>{result.chapterName}</Link>
                        ) : (
                          result.chapterName
                        )}
                      </dd>
                    </div>
                  ) : null}
                  <div>
                    <dt>{t('result.attempt')}</dt>
                    <dd>{result.attemptNumber}</dd>
                  </div>
                </dl>
              </div>
              {result.completion === 'expired' ? <p className={styles.text}>{t('result.expiredNote')}</p> : null}
              {/* What the quiz's teacher sees, and that no attempt replaces another: said to the student only. */}
              {ownByStudent ? <p className={styles.hint}>{t('result.teacherSees')}</p> : null}
              {!result.showsCorrectAnswers ? (
                <Notification tone="info" live="off" title={t('result.hiddenTitle')}>
                  {t('result.hiddenText')}
                </Notification>
              ) : null}
              {toPractice.length > 0 ? (
                <>
                  <h3 className={styles.h2}>{t('result.practice')}</h3>
                  <ul className={styles.missing}>
                    {toPractice.map(({ item, index }) => (
                      <li key={item.questionId} className={styles.missingRow}>
                        <Button variant="secondary" onPress={() => goTo(index + 1)}>
                          {t('player.summary.goTo', { n: index + 1 })}
                        </Button>
                        <span className={styles.missingText}>{item.question.questionText}</span>
                        <span className={styles.tag} data-tone={item.outcome}>
                          {item.outcome === 'incorrect'
                            ? t('result.outcome.incorrect')
                            : t('result.outcome.unanswered')}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
              {/* "Zpět na kvíz" first and the retry after it, in a place held from the start: the answer arrives later,
                  and nothing already shown may move under a finger (a press on "back" must not start an attempt). */}
              <div className={styles.actionsRow}>
                <Link className={linkButtonClass('secondary')} to={quizPath} relative="path">
                  {t('common.backToQuiz')}
                </Link>
                {canRetry ? (
                  <Link
                    className={linkButtonClass('primary')}
                    to={`${quizPath}/attempt`}
                    relative="path"
                    state={START_STATE}
                    onClick={pressOnce}
                  >
                    {t('result.tryAgain')}
                  </Link>
                ) : ownByStudent ? (
                  <span className={linkButtonClass('primary', styles.reserved)} aria-hidden="true">
                    {t('result.tryAgain')}
                  </span>
                ) : null}
              </div>
            </section>
          ) : (
            <ResultItem
              item={items[step - 1]!}
              number={step}
              total={total}
              chapter={result.chapterId ? { id: result.chapterId, name: result.chapterName ?? '' } : undefined}
            />
          )}
        </AttemptColumns>
      )}
    />
  );
}
