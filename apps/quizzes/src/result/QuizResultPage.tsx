// One finished attempt `results/:resultId` (#70, R45–R47, screen "Kvízy" 4): the score first, then question after
// question with the outcome (Správně / Špatně / Nezodpovězeno) and the student's answer. Correct answers appear only
// when the API sends `correctAnswer` (R47: the server decides, the field is simply missing otherwise); without them the
// page says the teacher has not published them. The result stays readable after the quiz is deleted (ASM-043). The API
// names the student only on somebody else's result (ASM-070); the name stays out of the page's title.
import { useState, type ComponentType } from 'react';
import { Link, useParams } from 'react-router';
import { useFormat, useTranslation } from '@mish/i18n';
import { Button, linkButtonClass } from '@mish/ui/button';
import { usePageRetryFocus } from '@mish/ui/notification';
import { failureKind, StatePage } from '@mish/remote-kit/state-page';
import { Skeleton } from '@mish/ui/skeleton';
import type { RemotePageProps } from '@mish/mf-config/contract';
import { isApiError, useDropGone } from '@mish/api-client';
import { useGetQuizAttemptState, useGetQuizResult } from '@mish/api-client/assessment';
import { useGetQuizSummary } from '@mish/api-client/quizzes';
import { closedByDate } from '../common/DueNote';
import { useProblemText } from '../player/problem';
import { useViewer } from '../common/viewer';
import { hrefs, pressOnce, START_STATE } from '../routes';
import { ResultScreen } from './ResultScreen';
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
 * started: the quiz is there for them and published, no date has closed it (QZ-093), none is running and one is left
 * (ASM-049). Both are asked again whenever the result is opened; until both have answered, nothing is offered.
 */
function useCanRetry(quizId: string, ownByStudent: boolean): boolean {
  const options = { query: { enabled: ownByStudent, retry: false, refetchOnMount: 'always' as const } };
  const quiz = useVisitAnswer(quizId, useGetQuizSummary(quizId, options));
  const mine = useVisitAnswer(quizId, useGetQuizAttemptState({ quizId }, options));
  if (!ownByStudent || !quiz || !mine) return false;
  const max = quiz.maxAttempts ?? null;
  return (
    quiz.state === 'published' && !closedByDate(quiz) && !mine.running && (max === null || mine.attemptsUsed < max)
  );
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
  // From results/:resultId back to the quiz (`/:quizId`) and its attempt page.
  const quizPath = `../../${encodeURIComponent(result.quizId)}`;

  return (
    <ResultScreen
      Page={Page}
      title={t('result.heading', { name: result.name ?? '' })}
      resultKey={resultId}
      stepInAddress
      result={result}
      // Sent only for somebody else's result; in the bar, so it stands at every step.
      note={
        result.userName !== undefined ? (
          <p className={styles.barStudent}>
            {t('result.student', { name: result.userName || t('result.unknownStudent') })}
          </p>
        ) : null
      }
      submittedAt={result.created ?? undefined}
      attemptNumber={result.attemptNumber}
      notes={
        <>
          {result.completion === 'expired' ? <p className={styles.text}>{t('result.expiredNote')}</p> : null}
          {result.missedDueAt ? (
            <p className={styles.text}>{t('result.lateNote', { date: format.dateTime(result.missedDueAt) })}</p>
          ) : null}
          {/* What the quiz's teacher sees, and that no attempt replaces another: said to the student only. */}
          {ownByStudent ? <p className={styles.hint}>{t('result.teacherSees')}</p> : null}
        </>
      }
      // "Zpět na kvíz" first and the retry after it, in a place held from the start: the answer arrives later,
      // and nothing already shown may move under a finger (a press on "back" must not start an attempt).
      actions={
        <>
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
        </>
      }
    />
  );
}
