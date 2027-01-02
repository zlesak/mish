import { lazy, Suspense, useEffect, useMemo, useState, type ComponentType } from 'react';
import { Link, useParams } from 'react-router';
import { isApiError, useDropGone } from '@mish/api-client';
import { useGetQuizAttemptState, useListQuizResults, type QuizAttemptState } from '@mish/api-client/assessment';
import { useGetQuiz, useGetQuizSummary, type ProblemFieldError, type QuickQuiz } from '@mish/api-client/quizzes';
import { useFormat, useTranslation, type TFunction } from '@mish/i18n';
import { passPercentOf } from '@mish/quiz-core';
import { Button, linkButtonClass } from '@mish/ui/button';
import { Notification, usePageRetryFocus } from '@mish/ui/notification';
import { failureKind, StatePage } from '@mish/remote-kit/state-page';
import { Skeleton } from '@mish/ui/skeleton';
import { StatusBadge } from '@mish/ui/status-badge';
import { chapterHref } from '../common/chapter-link';
import { closedByDate, DueNote } from '../common/DueNote';
import { UnavailablePage } from '@mish/remote-kit/unavailable-page';
import { useProblemText } from '../common/problem';
import type { PageProps } from '../common/props';
import { SignedIn } from '../common/SignedIn';
import { useViewer } from '../common/viewer';
import { playerClock } from '../player/countdown';
import { modelHref } from '../common/model-link';
import { hrefs, pressOnce, START_STATE } from '../routes';
import { TeacherActions } from './TeacherActions';
import styles from './Detail.module.css';

// A chunk that does not load leaves the page without the time; "Pokračovat" says it in the player.
const RunningTime = lazy<ComponentType<{ remainingSeconds: number; answeredAt: number }>>(() =>
  import('./RunningTime').catch(() => ({ default: () => null })),
);

// A chunk that does not load leaves the problem's own sentence.
const MissingParts = lazy<ComponentType<{ errors: readonly ProblemFieldError[]; basePath: string; quizId: string }>>(
  () => import('./MissingParts').catch(() => ({ default: () => null })),
);

/** A quiz that is not there for this reader: unknown, a draft for a student (D7), or a malformed id. */
const isMissing = (error: unknown) => isApiError(error) && [400, 403, 404, 410].includes(error.status);

/** The quiz as the detail uses it: a student gets the summary, a teacher or admin the quiz with its findings (`issues`). */
type DetailQuiz = QuickQuiz & { issues?: readonly ProblemFieldError[]; questions?: readonly object[] };

/** `/quizzes/:quizId`: the quiz before it is started, and its management for the owner (#26, #58, boards KvizDetail). */
export function QuizDetail(props: PageProps) {
  const { t } = useTranslation('quizzes');
  return (
    // Not the listing's title: every page has its own (#39), also before the quiz's name is known.
    <SignedIn Page={props.Page} title={t('detail.title')}>
      <Loader {...props} />
    </SignedIn>
  );
}

function Loader(props: PageProps) {
  const { Page, basePath } = props;
  const { t } = useTranslation('quizzes');
  const problemText = useProblemText();
  const viewer = useViewer();
  const { quizId = '' } = useParams();
  // Whoever may see drafts reads the quiz with its findings (`getQuiz`, teacher and admin only); a student reads the
  // summary, which the API answers 404 for a draft (D7): the page then says "Kvíz se nepodařilo načíst".
  const staff = viewer.isTeacher || viewer.isAdmin;
  const full = useGetQuiz(quizId, { query: { enabled: staff } });
  const summary = useGetQuizSummary(quizId, { query: { enabled: !staff } });
  const query = staff ? full : summary;
  // #443: after a pressed "Zkusit znovu" that brought the data, the keyboard goes to the page's h1 (one that failed
  // again: to the new button), not to <body>.
  const retryFocus = usePageRetryFocus(query.isSuccess, query.isError);

  // #638: once said to be gone, a later outage must not show the old copy again.
  const gone = query.isError && isMissing(query.error);
  useDropGone(query.queryKey, gone);

  if (query.isPending)
    return (
      <Page title={t('detail.title')}>
        <Skeleton label={t('detail.loading')} rows={6} variant="text" />
      </Page>
    );
  // #638: a later read that fails keeps the loaded quiz, unless it says the quiz is not there any more.
  if (query.isError && (!query.data || gone)) {
    // One page for "not there" (D7), the problem's catalogue text otherwise.
    if (isMissing(query.error))
      return (
        <UnavailablePage
          Page={Page}
          error={query.error}
          focusHeading
          classes={{ primary: linkButtonClass('primary'), secondary: linkButtonClass('secondary') }}
          back={[{ to: hrefs.list(basePath), label: t('detail.backToList') }]}
        />
      );
    return (
      <StatePage
        Page={Page}
        kind={failureKind(query.error)}
        title={t('detail.error.title')}
        text={problemText(query.error)}
        alert
        actions={
          <>
            <Button id={retryFocus.retryId} onPress={(event) => retryFocus.arm(event.target, query.refetch())}>
              {t('common.retry')}
            </Button>
            <Link className={linkButtonClass('secondary')} to={hrefs.list(basePath)}>
              {t('detail.backToList')}
            </Link>
          </>
        }
        error={query.error}
      />
    );
  }
  return <Detail key={quizId} {...props} quiz={query.data} onChanged={() => void query.refetch()} />;
}

function Detail({ Page, basePath, quiz, onChanged }: PageProps & { quiz: DetailQuiz; onChanged: () => void }) {
  const { t } = useTranslation('quizzes');
  const format = useFormat();
  const viewer = useViewer();
  const problemText = useProblemText();
  const [actionError, setActionError] = useState<{ error: unknown; unknown?: string | undefined } | null>(null);
  // Name and description are the teacher's plain text (R42): rendered as text, never as markup.
  const name = quiz.name?.trim() || t('common.unnamed');
  const staff = viewer.isTeacher || viewer.isAdmin;
  const id = quiz.id ?? '';
  const issues = quiz.issues ?? [];
  const attempts = useAttemptState(quiz);
  const waiting = useWaitForAttempts(quiz, attempts);

  const onError = (error: unknown, unknown?: string) => {
    setActionError(error ? { error, unknown } : null);
    // A version conflict: somebody changed the quiz meanwhile; show the current one next to the message.
    if (isApiError(error) && error.status === 409) onChanged();
  };

  return (
    <Page
      title={name}
      actions={
        staff ? (
          <TeacherActions key={id} quiz={quiz} basePath={basePath} onChanged={onChanged} onError={onError} />
        ) : undefined
      }
    >
      <div className={styles.detail}>
        {actionError ? (
          <ActionError {...actionError} problemText={problemText} basePath={basePath} quizId={id} />
        ) : null}
        {staff && issues.length > 0 ? <Repair quiz={quiz} issues={issues} /> : null}
        {/* Results stay with the quiz's owner (ASM-055): said where a colleague would look for them, with whose it is
            (`ownerName`, which only a colleague is told). */}
        {viewer.isTeacher && !viewer.canManage(quiz) ? (
          <p className={styles.muted}>
            {quiz.ownerName
              ? t('detail.teacher.resultsOwner.named', { name: quiz.ownerName })
              : t('detail.teacher.resultsOwner.unnamed')}
          </p>
        ) : null}
        <div className={staff ? undefined : styles.split}>
          <section className={styles.panel} aria-labelledby="quiz-about">
            <h2 id="quiz-about">{t('detail.about')}</h2>
            {quiz.description ? <p className={styles.description}>{quiz.description}</p> : null}
            <Facts quiz={quiz} attempts={attempts} />
            <DueNote quiz={quiz} running={!!attempts.data?.running} />
            {/* Right after the description, so that a phone shows it without scrolling past the parameters.
                quiz.take: a teacher and an admin may try a published quiz too, like a student (#382). */}
            {waiting ? (
              // Long enough to keep the footer below the first screen of a phone, so that it does not jump either.
              <Skeleton label={t('common.loading')} rows={16} variant="text" />
            ) : null}
            {waiting ? null : quiz.state === 'published' ? (
              <Start quiz={quiz} attempts={attempts} basePath={basePath} needsRepair={issues.length > 0} />
            ) : null}
            {waiting ? null : (
              <dl className={styles.params}>
                {staff ? (
                  <div>
                    <dt>{t('detail.params.state')}</dt>
                    <dd className={styles.badges}>
                      <StatusBadge
                        tone={quiz.state === 'published' ? 'success' : 'neutral'}
                        label={
                          quiz.state === 'published'
                            ? t('detail.teacher.state.published')
                            : t('detail.teacher.state.draft')
                        }
                      />
                    </dd>
                  </div>
                ) : null}
                <div>
                  <dt>{t('detail.params.chapter')}</dt>
                  <dd>
                    {quiz.chapterId ? (
                      <Link to={chapterHref(quiz.chapterId)}>{quiz.chapterName ?? quiz.chapterId}</Link>
                    ) : (
                      t('detail.params.noChapter')
                    )}
                  </dd>
                </div>
                <div>
                  <dt>{t('detail.params.showCorrect')}</dt>
                  <dd>{quiz.showCorrectAnswers ? t('detail.params.yes') : t('detail.params.no')}</dd>
                </div>
                {staff && quiz.ownerId && quiz.ownerName !== undefined ? (
                  <div>
                    <dt>{t('detail.params.owner')}</dt>
                    <dd>{quiz.ownerName ?? t('detail.params.unknownOwner')}</dd>
                  </div>
                ) : null}
                {staff && quiz.creatorName && quiz.creatorId !== quiz.ownerId ? (
                  <div>
                    <dt>{t('detail.params.creator')}</dt>
                    <dd>{quiz.creatorName}</dd>
                  </div>
                ) : null}
                {staff && quiz.created ? (
                  <div>
                    <dt>{t('detail.params.created')}</dt>
                    <dd>{format.date(quiz.created)}</dd>
                  </div>
                ) : null}
                {staff && quiz.updated ? (
                  <div>
                    <dt>{t('detail.params.updated')}</dt>
                    <dd>{format.date(quiz.updated)}</dd>
                  </div>
                ) : null}
              </dl>
            )}
          </section>
          {staff || waiting ? null : <LastResult quizId={id} basePath={basePath} />}
        </div>
      </div>
    </Page>
  );
}

/**
 * The failed action of the owner's buttons: the problem's catalogue text, and for unpublished models their names. Without
 * an answer (`unknown`) it is not called a failure.
 */
function ActionError({
  error,
  unknown,
  problemText,
  basePath,
  quizId,
}: {
  error: unknown;
  unknown?: string | undefined;
  problemText: (error: unknown) => string;
  basePath: string;
  quizId: string;
}) {
  const { t } = useTranslation('quizzes');
  if (unknown)
    return (
      <Notification tone="warning" title={unknown}>
        {t('detail.teacher.checkState')}
      </Notification>
    );
  if (isApiError(error) && error.code === 'MODEL_NOT_PUBLISHED') {
    const models = Array.isArray(error.params?.['models'])
      ? (error.params['models'] as { id?: string; name?: string }[])
      : [];
    const names = models.map((m) => m.name ?? m.id).filter(Boolean);
    return (
      <Notification tone="danger" title={t('detail.teacher.modelNotPublished.title')}>
        <p>{t('detail.teacher.modelNotPublished.text')}</p>
        {names.length > 0 ? <p>{t('detail.teacher.modelNotPublished.models', { names: names.join(', ') })}</p> : null}
      </Notification>
    );
  }
  const conflict = isApiError(error) && error.status === 409;
  const missing = isApiError(error) && error.code === 'VALIDATION_FAILED' ? error.errors : undefined;
  return (
    <Notification tone="danger" title={t('detail.teacher.actionFailed')}>
      {/* The catalogue's text of a refused check speaks of marked fields: this page has none. */}
      <p>{missing?.length ? t('detail.teacher.unfinished') : problemText(error)}</p>
      {missing?.length ? (
        <Suspense fallback={null}>
          <MissingParts errors={missing} basePath={basePath} quizId={quizId} />
        </Suspense>
      ) : null}
      {conflict ? <p>{t('detail.teacher.reloaded')}</p> : null}
    </Notification>
  );
}

/**
 * `QUIZ_NEEDS_REPAIR` (R43): a question's model or area cannot be used (gone, or a model that is not published); students
 * cannot start the quiz until that is put right. A model that is only unpublished is linked: every teacher and admin, the
 * only readers of this notice, may open it (model.read-draft).
 */
function Repair({ quiz, issues }: { quiz: DetailQuiz; issues: readonly ProblemFieldError[] }) {
  const { t } = useTranslation('quizzes');
  const published = quiz.state === 'published';
  const problem = (code: string) =>
    code === 'MODEL_NOT_PUBLISHED'
      ? t('detail.teacher.repair.modelNotPublished')
      : code === 'AREA_NOT_FOUND'
        ? t('detail.teacher.repair.areaNotFound')
        : t('detail.teacher.repair.other');
  return (
    <Notification
      tone="warning"
      title={published ? t('detail.teacher.repair.titlePublished') : t('detail.teacher.repair.titleDraft')}
    >
      <p>{published ? t('detail.teacher.repair.textPublished') : t('detail.teacher.repair.textDraft')}</p>
      <ul className={styles.issues}>
        {issues.map((issue) => {
          const at = /^\/questions\/(\d+)/.exec(issue.pointer ?? '');
          const text = at
            ? t('detail.teacher.repair.item', { number: Number(at[1]) + 1, problem: problem(issue.code) })
            : t('detail.teacher.repair.itemUnknown', { problem: problem(issue.code) });
          const question = at ? (quiz.questions?.[Number(at[1])] as { modelId?: string } | undefined) : undefined;
          return (
            <li key={`${issue.pointer ?? ''}:${issue.code}`}>
              {issue.code === 'MODEL_NOT_PUBLISHED' && question?.modelId ? (
                <Link to={modelHref(question.modelId)}>{text}</Link>
              ) : (
                text
              )}
            </li>
          );
        })}
      </ul>
    </Notification>
  );
}

/**
 * The time in the line of facts. A running attempt that started with another limit than the quiz has now (an exception,
 * or the quiz changed since) is said as the attempt's; before a start, the reader's own time (QZ-095) as hers.
 */
function timeFact(t: TFunction<'quizzes'>, limit: number, data: QuizAttemptState | undefined): string {
  const attempt = data?.running?.timeLimit;
  if (attempt !== undefined && attempt !== limit)
    return attempt > 0 ? t('detail.facts.attemptTime', { minutes: attempt }) : t('detail.facts.attemptNoTime');
  const own = data?.running ? undefined : data?.ownTimeLimit;
  if (own === undefined) return limit > 0 ? t('detail.facts.time', { minutes: limit }) : t('detail.facts.noTime');
  return own > 0 ? t('detail.facts.ownTime', { minutes: own }) : t('detail.facts.ownNoTime');
}

/**
 * The facts a reader needs before starting, in one line: questions, points, time, attempts and what is needed to pass.
 * The count of used attempts is left out while one is running (the block of the start says that) on a quiz without a
 * limit; with a limit it is said, as it takes one of them. A failure to read leaves the limit without the count (the
 * player and the API enforce it anyway).
 */
function Facts({ quiz, attempts }: { quiz: QuickQuiz; attempts: AttemptState }) {
  const { t } = useTranslation('quizzes');
  const format = useFormat();
  const max = quiz.maxAttempts ?? null;
  const data = attempts.isFetchedAfterMount ? attempts.data : undefined;
  const used = data && (max !== null || (!data.running && data.attemptsUsed > 0)) ? data.attemptsUsed : null;
  const limit = max === null ? t('detail.facts.attemptsUnlimited') : t('detail.params.attemptsMax', { max });
  // A running attempt keeps the pass limit it started with (ASM-075).
  const quizPass = passPercentOf(quiz.passPercent);
  const pass = data?.running ? passPercentOf(data.running.passPercent) : quizPass;
  return (
    <ul className={styles.facts}>
      <li>{t('detail.facts.questions', { count: quiz.questionCount })}</li>
      <li>{t('detail.facts.points', { count: quiz.maxScore })}</li>
      <li>{timeFact(t, quiz.timeLimit, data)}</li>
      <li>{used === null ? limit : `${limit} (${t('detail.facts.attemptsUsed', { used })})`}</li>
      <li>
        {t('detail.params.pass')} {t('detail.params.passValue', { percent: format.percentage(pass) })}
        {pass === quizPass ? null : ` ${t('detail.params.passNext', { percent: format.percentage(quizPass) })}`}
      </li>
    </ul>
  );
}

/**
 * The reader's own attempts at this quiz (R48, attempt.take: self for every role). Not asked for a draft: nobody may
 * take it (quiz.take, #58). Read again every time the page is opened: what was read before may be over by now (an
 * attempt started or handed in meanwhile, its time up), so only `isFetchedAfterMount` answers are shown.
 */
function useAttemptState(quiz: QuickQuiz) {
  return useGetQuizAttemptState(
    { quizId: quiz.id ?? '' },
    { query: { enabled: quiz.state === 'published' && !!quiz.id, refetchOnMount: 'always' } },
  );
}

type AttemptState = ReturnType<typeof useAttemptState>;

/**
 * How long the parameters wait for the attempts: far more than a usual read takes, so that it ends within it and nothing
 * moves, and little enough that a reader on a bad connection is not kept from the rest of the page.
 */
const ATTEMPTS_WAIT_MS = 2000;

/**
 * The block of the start differs in height with the state of the attempts (none, one running, all used), so what lies
 * under it waits for the first answer of this visit and nothing already read moves. It does not wait past a first
 * failure, a pause (offline) or a short time, never again after that, and never on a page opened on a draft: what is
 * shown already (before "Publikovat") stays.
 */
function useWaitForAttempts(quiz: QuickQuiz, attempts: AttemptState): boolean {
  const [over, setOver] = useState(() => quiz.state !== 'published' || !quiz.id);
  const ended = attempts.isFetchedAfterMount || attempts.failureCount > 0 || attempts.isPaused;
  if (!over && ended) setOver(true);
  useEffect(() => {
    if (over) return;
    const timer = setTimeout(() => setOver(true), ATTEMPTS_WAIT_MS);
    return () => clearTimeout(timer);
  }, [over]);
  return !over && !ended;
}

/**
 * "Spustit kvíz" or "Pokračovat" (R48): the player starts or restores the attempt, this only leads there. A quiz that
 * needs repair (R43; only staff see its findings) offers no new start, which the server would refuse with
 * QUIZ_NEEDS_REPAIR; a running attempt is still resumed, as the server does before it looks at the findings.
 */
function Start({
  quiz,
  attempts,
  basePath,
  needsRepair,
}: {
  quiz: QuickQuiz;
  attempts: AttemptState;
  basePath: string;
  needsRepair: boolean;
}) {
  const { t } = useTranslation('quizzes');
  const id = quiz.id ?? '';
  // #1058: when the answer shown here arrived, which the time left counts from.
  const answeredAt = useMemo(() => (attempts.dataUpdatedAt ? playerClock.now() : 0), [attempts.dataUpdatedAt]);
  // No answer of this visit yet (slow, offline, being tried again, or just published).
  if (!attempts.isFetchedAfterMount) return <Skeleton label={t('common.loading')} rows={1} variant="text" />;
  // Also while a failed read of this visit is tried again: there is nothing to say but that it has failed.
  if (attempts.isError || !attempts.data)
    return <Notification tone="warning" title={t('detail.attemptsState.error')} />;
  const running = attempts.data.running;
  if (running)
    return (
      <div className={styles.start}>
        <Link className={linkButtonClass('primary')} to={hrefs.attempt(basePath, id)} onClick={pressOnce}>
          {t('detail.start.resume')}
        </Link>
        <span className={styles.hint}>
          {t('detail.start.resumeInfo', { answered: running.answeredCount, total: running.questionCount })}
        </span>
        {typeof running.remainingSeconds === 'number' ? (
          // Its line is kept while it loads, so nothing below moves (#670).
          <Suspense fallback={<span className={styles.hint}>{'\u00a0'}</span>}>
            <RunningTime key={running.attemptId} remainingSeconds={running.remainingSeconds} answeredAt={answeredAt} />
          </Suspense>
        ) : null}
      </div>
    );
  const max = quiz.maxAttempts ?? null;
  if (max !== null && attempts.data.attemptsUsed >= max)
    return <p className={styles.hint}>{t('detail.start.limitReached')}</p>;
  // QZ-093: the note above says why there is no way to start.
  if (needsRepair || closedByDate(quiz)) return null;
  const minutes = attempts.data.ownTimeLimit ?? quiz.timeLimit;
  return (
    <div className={styles.start}>
      <Link
        className={linkButtonClass('primary')}
        to={hrefs.attempt(basePath, id)}
        state={START_STATE}
        onClick={pressOnce}
      >
        {t('detail.start.button')}
      </Link>
      {minutes > 0 ? <span className={styles.hint}>{t('detail.start.hint', { minutes })}</span> : null}
    </div>
  );
}

/** The student's latest result of this quiz (R46 `latestPerQuiz`: always the caller's own). */
function LastResult({ quizId, basePath }: { quizId: string; basePath: string }) {
  const { t } = useTranslation('quizzes');
  const format = useFormat();
  const results = useListQuizResults({ quizId, latestPerQuiz: true, size: 1 }, { query: { enabled: !!quizId } });
  const last = results.data?.elements[0];
  return (
    <aside className={styles.side} aria-labelledby="quiz-last">
      <h2 id="quiz-last">{t('detail.last.title')}</h2>
      {results.isPending ? (
        <Skeleton label={t('common.loading')} rows={2} variant="text" />
      ) : results.isError ? (
        <p className={styles.muted}>{t('detail.last.error')}</p>
      ) : last ? (
        <>
          <p className={styles.score}>
            {t('detail.last.score', {
              score: last.totalScore,
              max: last.maxScore,
              percent: format.percentage(last.percentage, { score: { passPercent: passPercentOf(last.passPercent) } }),
            })}
          </p>
          <p className={styles.muted}>
            {last.created ? format.dateTime(last.created) : null}
            {last.completion === 'expired' ? ` · ${t('detail.last.expired')}` : null}
          </p>
          <div className={styles.start}>
            <Link className={linkButtonClass('secondary')} to={hrefs.result(basePath, last.id ?? '')}>
              {t('detail.last.link')}
            </Link>
            <Link className={linkButtonClass('secondary')} to={hrefs.results(basePath)}>
              {t('detail.last.all')}
            </Link>
          </div>
        </>
      ) : (
        <p className={styles.muted}>{t('detail.last.none')}</p>
      )}
    </aside>
  );
}
