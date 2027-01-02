// The attempt page `/:quizId/attempt` (#89, R44, R48): finds the student's running attempt first – after a closed window
// it asks "Pokračovat v kvízu? 4 z 8 otázek" and reads the attempt (getQuizAttempt), never a repeated start, because a
// quiz whose publishing was cancelled or that was deleted answers the start with 404 while its running attempt goes on
// (ASM-058) – and otherwise starts one (POST /attempts, idempotent on the server, ASM-004). Then the player.
// #714: an attempt is started only when the student has just asked for it (START_STATE); opened any other way (Back,
// Forward, a reload, a bookmark, a new tab) the page without a running attempt says what a start means (StartView).
// R65: answers of this quiz still in the local queue (localQueue.ts) go back to the player of a running attempt; for an
// attempt that closed meanwhile the page says which of them were not counted (ASM-063) instead of starting a new one.
// #384: the resume question (ResumeView) already sends them and counts the time down; an attempt that ended while it
// was shown ends with the same dialog as in the player, not with a silent jump to the result.
import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import { Link, useLocation, useNavigate, useNavigationType, useParams } from 'react-router';
import { useAuth } from '@mish/auth';
import { useFormat, useTranslation } from '@mish/i18n';
import { LazySection, lazyRetry, usePageRetryFocus } from '@mish/ui/notification';
import { useIsOpen } from '@mish/ui/leave-guard';
import { closeToast, showToast } from '@mish/ui/toast';
import { failureKind, StatePage } from '@mish/remote-kit/state-page';
import { Skeleton } from '@mish/ui/skeleton';
import { Button, linkButtonClass } from '@mish/ui/button';
import type { RemotePageProps } from '@mish/mf-config/contract';
import {
  getQuizAttempt,
  getQuizAttemptState,
  startQuizAttempt,
  type Attempt,
  type AttemptSummary,
} from '@mish/api-client/assessment';
import { getQuiz, getQuizSummary, type ProblemFieldError, type QuickQuiz } from '@mish/api-client/quizzes';
import { reasonOf, type LeftSubmission } from './AttemptSession';
import { AttemptView } from './AttemptView';
import type { Ending, LostReason } from './EndingDialog';
import { ResumeView } from './ResumeView';
import { leftPages, pendingPresses } from './submission';
import { StartView } from './StartView';
import { hrefs, START_STATE } from '../routes';
import { useViewer } from '../common/viewer';
import { useProblemText } from './problem';
import {
  AttemptQueue,
  entriesList,
  loadForQuiz,
  mergeEntries,
  notCounted,
  queueBackend,
  type QueueRecord,
  type QueueStore,
  type QueuedAnswers,
  toReplay,
} from './localQueue';
import styles from './Player.module.css';
import { isApiError } from '@mish/api-client';
import { UnavailablePage } from '@mish/remote-kit/unavailable-page';

type Phase =
  | { kind: 'loading' }
  | { kind: 'start'; quiz: QuickQuiz & { issues?: readonly ProblemFieldError[] }; used: number }
  | { kind: 'resume'; running: AttemptSummary }
  | {
      kind: 'playing';
      attempt: Attempt;
      queue: AttemptQueue | null;
      queued: QueuedAnswers | undefined;
      /** #385 D: shown after "Pokračovat v kvízu" (the first question takes the focus). */
      resumed: boolean;
    }
  | {
      kind: 'lost';
      numbers: number[];
      resultId: string | undefined;
      reason: LostReason;
      /** #385: shown in place of the resume screen (its heading takes the focus the removed button had). */
      focus?: boolean;
    }
  | { kind: 'ended'; ending: Ending }
  /** `focus`: #385, as for `lost`. */
  | { kind: 'error'; error: unknown; focus?: boolean };

/**
 * #385: the focus is on <body> or inside the page (its content, header or footer: the shell's page template is rendered
 * again with the outcome that replaces the resume screen, so that focus is lost anyway): the outcome may take it. Focus
 * elsewhere (outside the page) is the student's and stays.
 */
function focusGoesWithResume(): boolean {
  const active = document.activeElement;
  return !active || active === document.body || active.closest('main, header, footer') !== null;
}

/** #385: the error notice shown after "Pokračovat v kvízu" takes the focus by this id (the lost card: its heading). */
const OUTCOME_ID = 'player-outcome';
/** The list, from a page the remote gives no base path to (apps/shell/src/remotes.ts). */
const LIST_PATH = hrefs.list('/quizzes');

// The end dialog has its own chunk (as in AttemptView): the attempt route's first load does not carry the dialog stack.
const EndingDialog = lazyRetry(() => import('./EndingDialog'));

/** Question numbers of the given question ids, in the attempt's order. */
export const questionNumbers = (attempt: Pick<Attempt, 'questions'>, questionIds: readonly string[]) =>
  attempt.questions.filter((q) => questionIds.includes(q.questionId)).map((q) => q.number);

const lostPhase = (closed: Attempt, questionIds: readonly string[]): Extract<Phase, { kind: 'lost' }> => ({
  kind: 'lost',
  numbers: questionNumbers(closed, questionIds),
  resultId: closed.resultId ?? undefined,
  reason: reasonOf(closed.state),
});

/**
 * ASM-063: the local record of an attempt that is closed now – the numbers of its answers the server does not hold.
 * The record is deleted once that is known (read failed: kept, the next visit asks again), and only when the page is still
 * there to say it (`isShown`).
 */
async function lostOf(
  store: QueueStore,
  records: readonly QueueRecord[],
  isShown: () => boolean,
  closed?: Attempt,
): Promise<Extract<Phase, { kind: 'lost' }> | null> {
  const attempt = closed ?? (await getQuizAttempt(records[0]!.attemptId));
  if (attempt.state === 'in-progress' || !isShown()) return null;
  // Every tab's record of the attempt counts (#234).
  const lost = notCounted(entriesList(mergeEntries(records)), attempt.savedAnswers);
  // eslint-disable-next-line mish/no-dropped-rejection -- a record left over is read and removed at the next visit
  for (const record of records) await store.delete(record.key).catch(() => undefined);
  return lost.length === 0 ? null : lostPhase(attempt, lost);
}

/**
 * The same for the answers that a page of the attempt left before still holds in memory: all there is of them in a browser
 * that keeps none. Said here, so that page says it no more.
 */
function lostWithPage(closed: Attempt): Extract<Phase, { kind: 'lost' }> | null {
  const page = leftPages.get(closed.attemptId);
  if (!page) return null;
  const lost = notCounted(page.saver.unsaved(), closed.savedAnswers);
  page.retire();
  leftPages.delete(closed.attemptId);
  return lost.length === 0 ? null : lostPhase(closed, lost);
}

/** One message about the submission of an attempt at a time: a later one replaces it, this id takes it back. */
const submissionToast = (attemptId: string) => `quiz-submission:${attemptId}`;
/** The warnings shown, by attempt; `uncounted` = it names the answers that were not counted. */
const warned = new Map<string, { quizId: string; uncounted: boolean }>();

/**
 * Takes back the warnings of a quiz with no running attempt: they are over, all but the numbers of the uncounted
 * answers, which are said nowhere else and stay until a new attempt starts.
 */
function takeBack(quizId: string, newAttempt = false) {
  for (const [attemptId, warning] of warned) {
    if (warning.quizId !== quizId || (warning.uncounted && !newAttempt)) continue;
    warned.delete(attemptId);
    closeToast(submissionToast(attemptId));
  }
}

/** From `/:quizId/attempt` to a result of the remote (`results/:resultId`), relative to the current URL. */
export const resultPath = (resultId: string) => `../../results/${encodeURIComponent(resultId)}`;

export function QuizPlayerPage({ Page }: { Page: ComponentType<RemotePageProps> }) {
  const { quizId = '' } = useParams();
  // One player per quiz: a way from one attempt page to another never shows the first one's questions.
  return <Player key={quizId} Page={Page} quizId={quizId} />;
}

function Player({ Page, quizId }: { Page: ComponentType<RemotePageProps>; quizId: string }) {
  const { t } = useTranslation('quiz-player');
  const format = useFormat();
  const problemText = useProblemText();
  const viewer = useViewer();
  // As in the detail: only staff read the quiz with its findings (`issues`), which keep it from being started.
  const staff = viewer.isTeacher || viewer.isAdmin;
  const navigate = useNavigate();
  const { pathname, search, hash, state: navigation, key: navigationKey } = useLocation();
  // #714: asked by a press just now. The state of a history entry survives a reload and Back, so it is removed at once;
  // a step through the history (POP) never asks, also onto an entry left before this page could remove it.
  const navigationType = useNavigationType();
  const [asked] = useState(
    () => (navigation as Partial<typeof START_STATE> | null)?.start === true && navigationType !== 'POP',
  );
  const asksStill = (navigation as Partial<typeof START_STATE> | null)?.start === true;
  useEffect(() => {
    if (asksStill) void navigate({ pathname, search, hash }, { replace: true, state: null });
  }, [asksStill, pathname, search, hash, navigate]);
  // The way back from a failed submission only returns to a running attempt: it never starts (and spends) another one.
  const [resumeOnly] = useState(() => (navigation as { resumeOnly?: boolean } | null)?.resumeOnly === true);
  // #584: a request can outlive the player; its end must then not take the student away from where they went.
  const isOpen = useIsOpen();
  // A hand-in pressed on an earlier visit of this page and not sent yet is off: the student is back (#716).
  useEffect(() => pendingPresses.get(quizId)?.abort('dropped'), [quizId]);
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const userId = useAuth().user?.id;
  const [store] = useState(() => queueBackend.open());
  /** This user's local records of this quiz (read once at the start). */
  const recordsRef = useRef<QueueRecord[]>([]);

  const play = useCallback(
    /**
     * `resumed`: the student chose to continue (or the resume question found it closed) – a closed end is shown.
     * `takesFocus` (#385): whether a lost card replacing the resume screen takes the focus, asked when it is shown.
     */
    async (attempt: Attempt, resumed = false, takesFocus: () => boolean = () => resumed) => {
      // Read again now, not the list of the page load: another tab may have written since (#234; "Pokračovat" can come
      // minutes after the load, and adopting a stale list would delete answers that tab wrote meanwhile).
      const latest =
        // eslint-disable-next-line mish/no-dropped-rejection -- the records read with the page are used instead
        store && userId ? await loadForQuiz(store, userId, attempt.quizId, Date.now()).catch(() => null) : null;
      const own = (latest ?? recordsRef.current).filter((r) => r.attemptId === attempt.attemptId);
      if (attempt.state !== 'in-progress') {
        takeBack(attempt.quizId);
        // Closed while the answers waited in this browser: say which were not counted (ASM-063) before the result.
        // eslint-disable-next-line mish/no-dropped-rejection -- without it the lost card is left out and the result is shown
        const kept = store && own.length > 0 ? await lostOf(store, own, isOpen, attempt).catch(() => null) : null;
        // Left meanwhile: what a page before holds waits for the next visit.
        const held = isOpen() ? lostWithPage(attempt) : null;
        const lost = kept ?? held;
        if (lost) return setPhase(takesFocus() ? { ...lost, focus: true } : lost);
        // #384: the student expected to continue, but the server closed it past the deadline: say so, as the player
        // does (ASM-047), and lead to the result from the dialog.
        if (resumed && attempt.state === 'closed')
          return setPhase({ kind: 'ended', ending: { kind: 'closed', resultId: attempt.resultId ?? undefined } });
        // A closed attempt (submitted, or closed by the server on this read) has its result (ASM-048).
        if (attempt.resultId && isOpen())
          void navigate(resultPath(attempt.resultId), { relative: 'path', replace: true });
        return;
      }
      let queue: AttemptQueue | null = null;
      if (store && userId) {
        queue = new AttemptQueue(store, {
          userId,
          attemptId: attempt.attemptId,
          quizId: attempt.quizId,
          tabId: queueBackend.tabId(),
          deadline: attempt.deadline,
          skewMs: 0,
        });
        queue.setTiming(attempt.deadline, attempt.serverNow);
      }
      // #234: the records of other tabs (or an earlier load) of this attempt are merged by the highest `seq` per
      // question and taken over by this tab's record, so two tabs never overwrite each other's answers.
      const queued = own.length > 0 ? toReplay(mergeEntries(own), attempt.savedAnswers) : undefined;
      if (queue && queued)
        queue.adopt(
          queued,
          own.map((r) => r.key),
        );
      setPhase({ kind: 'playing', attempt, queue, queued, resumed });
    },
    [isOpen, navigate, store, userId],
  );

  // #993: "Zkusit znovu" of a load that failed reads everything again. Safe to repeat: the reads change nothing and a
  // start is idempotent on the server while the attempt runs (ASM-004).
  const [loads, setLoads] = useState(0);
  const afterRetryRef = useRef<((outcome: { isError: boolean }) => void) | null>(null);
  const retryFocus = usePageRetryFocus(phase.kind !== 'loading' && phase.kind !== 'error', phase.kind === 'error');
  useEffect(() => {
    if (phase.kind === 'loading') return;
    afterRetryRef.current?.({ isError: phase.kind === 'error' });
    afterRetryRef.current = null;
  }, [phase]);
  const retry = (pressed: EventTarget) => {
    retryFocus.arm(pressed, new Promise((resolve) => (afterRetryRef.current = resolve)));
    setPhase({ kind: 'loading' });
    setLoads((n) => n + 1);
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const state = await getQuizAttemptState({ quizId });
        if (cancelled) return;
        const records = store && userId ? await loadForQuiz(store, userId, quizId, Date.now()).catch(() => []) : [];
        recordsRef.current = records;
        // Records of attempts that are not the running one closed meanwhile (ASM-063, newest first).
        const others = records.filter((r) => r.attemptId !== state.running?.attemptId);
        for (const attemptId of new Set(others.map((r) => r.attemptId))) {
          const own = others.filter((r) => r.attemptId === attemptId);
          const lost = store
            ? await lostOf(store, own, () => !cancelled).catch(async () => {
                // The attempt cannot be read, but it does not run: the record waits, and a sign-out asks nobody (NAV-006).
                // eslint-disable-next-line mish/no-dropped-rejection -- the record stays as it was; only a sign-out asks about it
                for (const r of own) await store.put({ ...r, closed: true }).catch(() => undefined);
                return null;
              })
            : null;
          if (cancelled) return;
          if (lost) {
            leftPages.get(attemptId)?.retire();
            leftPages.delete(attemptId);
            return setPhase(lost);
          }
        }
        const leftBefore = [...leftPages].filter(([id, p]) => p.quizId === quizId && id !== state.running?.attemptId);
        for (const [attemptId] of leftBefore) {
          // eslint-disable-next-line mish/no-dropped-rejection -- the page that was left still holds them for the next visit
          const closed = await getQuizAttempt(attemptId).catch(() => null);
          if (cancelled) return;
          const lost = closed && closed.state !== 'in-progress' ? lostWithPage(closed) : null;
          if (lost) return setPhase(lost);
        }
        if (cancelled) return;
        if (!state.running) takeBack(quizId);
        if (state.running) {
          setPhase({ kind: 'resume', running: state.running });
          return;
        }
        // The results list it, also for a quiz that is not published or there any more.
        if (resumeOnly) return void navigate('../../results', { relative: 'path', replace: true });
        if (!asked) {
          const quiz = staff ? await getQuiz(quizId) : await getQuizSummary(quizId);
          if (!cancelled) setPhase({ kind: 'start', quiz, used: state.attemptsUsed });
          return;
        }
        const attempt = await startQuizAttempt({ quizId });
        takeBack(quizId, true);
        if (!cancelled) await play(attempt);
      } catch (error) {
        if (!cancelled) setPhase({ kind: 'error', error });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [quizId, play, store, userId, resumeOnly, asked, staff, navigate, loads]);

  const resume = async (attemptId: string) => {
    setBusy(true);
    try {
      await play(await getQuizAttempt(attemptId), true);
    } catch (error) {
      setPhase({ kind: 'error', error, focus: true });
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    setBusy(true);
    try {
      const attempt = await startQuizAttempt({ quizId });
      takeBack(quizId, true);
      // As after "Pokračovat": the pressed button is gone, the first question takes the focus.
      await play(attempt, true);
    } catch (error) {
      setPhase({ kind: 'error', error, focus: true });
    } finally {
      setBusy(false);
    }
  };

  // #385: an outcome that replaces the resume screen (its "Pokračovat" button is gone) takes the focus, as the first
  // question does (AttemptView `focusStep`) and the end dialog does by itself; a page load leaves it to the navigation.
  const focusOutcome = (phase.kind === 'error' || phase.kind === 'lost') && phase.focus === true;
  useEffect(() => {
    if (focusOutcome) document.getElementById(phase.kind === 'lost' ? 'lost-title' : OUTCOME_ID)?.focus();
  }, [focusOutcome, phase]);

  // "Back to the attempt" pressed on its own page: on the resume question it continues, in the player it goes to the
  // question.
  const [openedAt] = useState(navigationKey);
  const back = (navigation as { resumeOnly?: boolean } | null)?.resumeOnly === true && navigationKey !== openedAt;
  const onBackRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    onBackRef.current = () => {
      if (phase.kind === 'resume') void resume(phase.running.attemptId);
      else document.getElementById('quiz-step')?.focus();
    };
  });
  useEffect(() => {
    if (back) onBackRef.current();
  }, [back, navigationKey]);

  /** The message about a submission the student left, with a way on that they choose themselves. */
  const tellLeft = (message: LeftSubmission, attempt: Attempt) => {
    const id = submissionToast(attempt.attemptId);
    if (message.kind === 'withdraw') return closeToast(id);
    warned.set(attempt.attemptId, { quizId: attempt.quizId, uncounted: message.kind === 'uncounted' });
    const name = attempt.quizName;
    const toAttempt = (label: string) => ({
      label,
      onPress: () => void navigate(pathname, { state: { resumeOnly: true } }),
    });
    const toResults = {
      label: t('player.left.toResults'),
      onPress: () => void navigate(pathname.replace(/\/[^/]+\/attempt\/?$/, '/results')),
    };
    let content;
    if (message.kind === 'refused') {
      const time = message.timeUp ? t('player.resume.timeUp') : t('player.left.timeRuns');
      const timed = attempt.deadline ? ` ${time}` : '';
      content = {
        title: t('player.left.notSubmitted'),
        description: t('player.left.notSubmittedText', { name }) + timed,
        action: toAttempt(t('player.left.toAttempt')),
      };
    } else if (message.kind === 'unanswered') {
      content = {
        title: t('player.left.submitUnknown'),
        description: t('player.left.submitUnknownText', { name }),
        action: toAttempt(t('player.left.check')),
      };
    } else if (message.kind === 'closed') {
      content = { title: t('player.closed.title'), description: name, action: toResults };
    } else {
      const list = t('player.lost.list', { count: message.numbers.length, numbers: message.numbers.join(', ') });
      content = { title: t('player.lost.title'), description: `${name}. ${list}`, action: toResults };
    }
    showToast({ id, tone: 'warning', ...content });
  };

  // While loading or on an error the h1 is the route's own title (the anonymous notice shows the same one).
  const title = t('quizzes:attempt.title');
  switch (phase.kind) {
    case 'loading':
      return (
        <Page title={title}>
          <Skeleton label={t('player.loading')} rows={4} />
        </Page>
      );
    case 'error': {
      // Not there or not for this student (D7): the same page as everywhere, with the way to join by a code.
      if (isApiError(phase.error) && [400, 403, 404, 410].includes(phase.error.status))
        return (
          <UnavailablePage
            Page={Page}
            error={phase.error}
            focusHeading
            classes={{ primary: linkButtonClass('primary'), secondary: linkButtonClass('secondary') }}
            back={[{ to: LIST_PATH, label: t('common.toList') }]}
          />
        );
      // QZ-093: the quiz closed by its date is a state of the quiz, not a failure: no code for the administrator.
      const closedAt =
        isApiError(phase.error) && phase.error.code === 'QUIZ_PAST_DUE' ? phase.error.params?.['dueAt'] : undefined;
      if (typeof closedAt === 'string')
        return (
          <StatePage
            Page={Page}
            kind="unavailable"
            title={t('player.closedByDate.title')}
            text={
              <span id={phase.focus ? OUTCOME_ID : undefined} tabIndex={phase.focus ? -1 : undefined}>
                {t('player.closedByDate.text', { date: format.dateTime(closedAt) })}
              </span>
            }
            actions={
              <>
                <Link className={linkButtonClass('primary')} to=".." relative="path">
                  {t('common.backToQuiz')}
                </Link>
                <Link className={linkButtonClass('secondary')} to="../.." relative="path">
                  {t('common.toList')}
                </Link>
              </>
            }
          />
        );
      // A refusal (an answer 4xx, but for a timeout and too many requests) stays one: nothing to try again.
      const refused =
        isApiError(phase.error) && phase.error.status < 500 && phase.error.status !== 408 && phase.error.status !== 429;
      return (
        <StatePage
          Page={Page}
          kind={failureKind(phase.error)}
          title={title}
          text={
            // Focused instead of announced: the alert role would read it a second time.
            <span
              id={phase.focus ? OUTCOME_ID : undefined}
              tabIndex={phase.focus ? -1 : undefined}
              role={phase.focus ? undefined : 'alert'}
            >
              <strong>{t('player.loadFailed')}</strong> {problemText(phase.error)}
            </span>
          }
          actions={
            <>
              {refused ? null : (
                <Button id={retryFocus.retryId} onPress={(event) => retry(event.target)}>
                  {t('common.retry')}
                </Button>
              )}
              <Link
                className={refused ? linkButtonClass('primary') : linkButtonClass('secondary')}
                to=".."
                relative="path"
              >
                {t('common.backToQuiz')}
              </Link>
              <Link className={linkButtonClass('secondary')} to="../.." relative="path">
                {t('common.toList')}
              </Link>
            </>
          }
          error={phase.error}
        />
      );
    }
    case 'start':
      return <StartView Page={Page} quiz={phase.quiz} used={phase.used} busy={busy} onStart={() => void start()} />;
    case 'resume':
      return (
        <ResumeView
          key={phase.running.attemptId}
          Page={Page}
          title={title}
          running={phase.running}
          store={store}
          userId={userId}
          busy={busy}
          onContinue={() => void resume(phase.running.attemptId)}
          // The resume screen found the attempt closed by itself (a refused save, `online`, back in the tab): what
          // replaces it takes the focus only when the focus goes away with it (DEVCR MINOR-7); otherwise the error stays
          // an alert and the lost card is left for the student to reach.
          onAttempt={(attempt) =>
            void play(attempt, true, focusGoesWithResume).catch((error: unknown) =>
              setPhase(focusGoesWithResume() ? { kind: 'error', error, focus: true } : { kind: 'error', error }),
            )
          }
        />
      );
    case 'ended':
      return (
        <Page title={title}>
          <div className={styles.actionsRow}>
            <Link className={linkButtonClass('secondary')} to=".." relative="path">
              {t('common.backToQuiz')}
            </Link>
          </div>
          <LazySection floating fallback={null}>
            <EndingDialog
              ending={phase.ending}
              onResult={(resultId) => void navigate(resultPath(resultId), { relative: 'path', replace: true })}
            />
          </LazySection>
        </Page>
      );
    case 'lost':
      return (
        <Page title={title}>
          <section className={styles.card} data-tone="warning" aria-labelledby="lost-title">
            <h2 id="lost-title" className={styles.h2} tabIndex={phase.focus ? -1 : undefined}>
              {t('player.lost.title')}
            </h2>
            <p className={styles.text}>
              {phase.reason === 'elsewhere' ? t('player.lost.submitted') : t('player.lost.closed')}
            </p>
            <p className={styles.text}>
              {t('player.lost.list', { count: phase.numbers.length, numbers: phase.numbers.join(', ') })}
            </p>
            <div className={styles.actionsRow}>
              {phase.resultId ? (
                <Link className={linkButtonClass('primary')} to={resultPath(phase.resultId)} relative="path" replace>
                  {t('player.lost.show')}
                </Link>
              ) : null}
              <Link className={linkButtonClass('secondary')} to=".." relative="path">
                {t('common.backToQuiz')}
              </Link>
            </div>
          </section>
        </Page>
      );
    case 'playing':
      return (
        <AttemptView
          key={phase.attempt.attemptId}
          Page={Page}
          attempt={phase.attempt}
          queue={phase.queue}
          queued={phase.queued}
          focusStep={phase.resumed}
          onResult={(resultId) => {
            // #714: the result takes the finished attempt's place in the history.
            if (isOpen()) void navigate(resultPath(resultId), { relative: 'path', replace: true });
            else {
              const id = submissionToast(phase.attempt.attemptId);
              showToast({ id, tone: 'success', title: t('player.submit.done'), description: phase.attempt.quizName });
            }
          }}
          onLeft={(message) => tellLeft(message, phase.attempt)}
        />
      );
  }
}
