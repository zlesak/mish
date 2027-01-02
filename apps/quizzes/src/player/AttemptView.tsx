// The running attempt (#89): one question at a time in a fieldset, numbers with their state (ASM-023), progress and the
// server-timed countdown (R44), saving after each change (R48), the summary before sending (ASM-024/025 in the new UI)
// and the automatic submission at the end of the time, once and without the summary (ASM-013, ASM-014). The page never
// grades and never holds the key: it sends answers and shows what the server returns.
// R65 (#137): answers not confirmed yet are also kept in the local queue (IndexedDB, localQueue.ts) and come back after
// a reload; `online` sends them (and a waiting submission) at once. The server's time rules are unchanged: what it
// did not take before `deadline + 15 s` is named in the end dialog as not counted (ASM-063).
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type ComponentType,
  type Ref,
} from 'react';
import { useTranslation } from '@mish/i18n';
import { isEmptyAnswer } from '@mish/quiz-core';
import { ApiError } from '@mish/api-client';
import { useAuth } from '@mish/auth';
import { useWideLayout } from '@mish/remote-kit/scene-layout';
import { SIGN_OUT_CHECK_EVENT, useIsOpen, type SignOutCheck } from '@mish/ui/leave-guard';
import { LazySection, lazyRetry } from '@mish/ui/notification';
import type { RemotePageProps } from '@mish/mf-config/contract';
import type { Attempt } from '@mish/api-client/assessment';
import { apiSource, TrialContext, type AttemptSource } from './source';
import type { AttemptQuestion as Question } from '@mish/api-client/assessment';
import { AUTO_SUBMIT_AT_SECONDS, Countdown, playerClock } from './countdown';
import { pendingPresses, leftPages, Submission, type SubmissionPage, type SubmissionState } from './submission';
import { isSignedOut } from './problem';
import { AnswerSaver } from './saves';
import { isExpired, notCounted, type AttemptQueue, type QueuedAnswers } from './localQueue';
import { TimeWarningContext, useTimeWarning } from './timeWarning';
import { loginPutOff } from './loginPutOff';
import type { Ending, LostReason } from './EndingDialog';
import { AttemptColumns, LOW_QUERY, SMALL_BAR_QUERY } from './AttemptColumns';
import { AttemptBar } from './AttemptBar';
import { AttemptNotices } from './AttemptNotices';
import { AttemptQuestion } from './AttemptQuestion';
import { StepButtons } from './AttemptFoot';
import { AttemptSummary } from './AttemptSummary';
import { saveText, type Stale } from './noticeTexts';
import styles from './Player.module.css';

/** How often the warning and the automatic submission are checked (~1 s); the timer ticks on its own (#450). */
const TICK_MS = 1000;
/** At most one time check with the server per this interval when the page comes back (focus, visible again). */
const RESYNC_MIN_MS = 5000;
/** The longest a press of "Odevzdat" waits for the server's stored answers before it hands in (#716). */
const READ_BEFORE_HAND_IN_MS = 3000;

/** What to say about a submission whose page is gone; `withdraw` takes back what was said. */
export type LeftSubmission =
  /** `timeUp`: the time of the attempt is over, so nothing is said about it running. */
  | { kind: 'refused'; timeUp: boolean }
  | { kind: 'unanswered' }
  | { kind: 'closed' }
  | { kind: 'withdraw' }
  | { kind: 'uncounted'; numbers: number[] };

export interface AttemptViewProps {
  Page: ComponentType<RemotePageProps>;
  attempt: Attempt;
  /** Go to the result of this attempt. */
  onResult: (resultId: string) => void;
  /** A submission the student left did not simply succeed (a success goes to `onResult`). */
  onLeft: (message: LeftSubmission) => void;
  /** R65: the local queue of this attempt (none without IndexedDB or a user). */
  queue?: AttemptQueue | null;
  /** R65: answers found in the local queue when the attempt was opened (sent again, ASM-062). */
  queued?: QueuedAnswers | undefined;
  /**
   * #385 D: the student chose "Pokračovat v kvízu": the resume screen and its button are gone, so the first question's
   * legend takes the focus, as after a move to another step. A start without the question leaves the focus where the
   * navigation put it (the main content).
   */
  focusStep?: boolean;
  /** The page's title where it is not the quiz's name. */
  title?: string;
  /** Absent: the student's attempt in the API. */
  source?: AttemptSource;
}

// The end-of-attempt dialog (time up, closed elsewhere) is rare: its own chunk, so the dialog stack of @mish/ui is not
// part of the attempt route's first load (nfr.md shared 270 kB).
const EndingDialog = lazyRetry(() => import('./EndingDialog'));

/** A closed attempt's state as the reason its missing answers are missing (EndingDialog). */
export const reasonOf = (state: Attempt['state']): LostReason => (state === 'submitted' ? 'elsewhere' : 'time');

/** The notice after a read no press asked for; a stronger one already shown stays. */
const afterRead = (shown: Stale, gaveWay: boolean): Stale => {
  if (!gaveWay) return shown || 'loaded';
  return shown === 'held' || shown === 'replaced' ? 'replaced' : 'gaveWay';
};

/** The numbers of the questions in the bar, and the way to the summary. */
function StepNumbers({
  questions,
  step,
  isDone,
  rowRef,
  onGo,
}: {
  questions: readonly Question[];
  /** The step on screen; `questions.length` is the summary. */
  step: number;
  isDone: (questionId: string) => boolean;
  /** The row that scrolls. */
  rowRef: Ref<HTMLDivElement>;
  onGo: (index: number) => void;
}) {
  const { t } = useTranslation('quiz-player');
  const total = questions.length;
  return (
    <nav aria-label={t('player.nav.label')} className={`${styles.barNumbers} ${styles.attemptNumbers}`}>
      <div ref={rowRef} className={styles.numbersScroll}>
        <ol className={styles.steps}>
          {questions.map((q, index) => {
            const done = isDone(q.questionId);
            return (
              <li key={q.questionId}>
                <button
                  type="button"
                  className={styles.step}
                  data-done={done || undefined}
                  aria-current={index === step ? 'step' : undefined}
                  aria-label={
                    done
                      ? t('player.nav.questionAnswered', { n: q.number })
                      : t('player.nav.questionUnanswered', { n: q.number })
                  }
                  onClick={() => onGo(index)}
                >
                  {q.number}
                </button>
              </li>
            );
          })}
        </ol>
      </div>
      {/* Outside what scrolls: the way to the summary is always in sight (#999). */}
      <button
        type="button"
        className={`${styles.step} ${styles.summaryStep}`}
        aria-current={step >= total ? 'step' : undefined}
        aria-label={t('player.nav.summary')}
        onClick={() => onGo(total)}
      >
        {t('player.nav.summaryShort')}
      </button>
    </nav>
  );
}

/** The index of the first question with no answer on the server or waiting in this browser; none: the summary's. */
function firstUnanswered(attempt: Attempt, queued: QueuedAnswers | undefined): number {
  const saved = new Map(attempt.savedAnswers.map((s) => [s.questionId, s.answer]));
  const index = attempt.questions.findIndex((q) => {
    const answer = queued?.[q.questionId]?.answer ?? saved.get(q.questionId);
    return answer === undefined || isEmptyAnswer(answer);
  });
  return index < 0 ? attempt.questions.length : index;
}

export function AttemptView({
  Page,
  attempt: initial,
  onResult,
  onLeft,
  queue = null,
  queued,
  focusStep = false,
  source,
  title,
}: AttemptViewProps) {
  const { t } = useTranslation('quiz-player');
  const [io] = useState(() => source ?? apiSource(initial.attemptId));
  const { trial } = io;
  const [attempt, setAttempt] = useState(initial);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  // #1057: a quiz continued later opens at the first question without an answer, on the summary when all have one.
  const [firstStep] = useState(() => firstUnanswered(initial, queued));
  const [step, setStep] = useState(firstStep);
  const smallBar = useWideLayout(undefined, undefined, SMALL_BAR_QUERY);
  const lowWindow = useWideLayout(undefined, undefined, LOW_QUERY);
  /** The step on screen, for the handlers outside render (the automatic submission leaves it too). */
  const stepRef = useRef(firstStep);
  // After a move to another step the new question's legend takes the focus: reading continues there, not at the top.
  // #385 D: also on the first render after "Pokračovat v kvízu".
  const focusStepRef = useRef(focusStep);
  useEffect(() => {
    if (!focusStepRef.current) return;
    focusStepRef.current = false;
    document.getElementById('quiz-step')?.focus();
  }, [step]);
  // The numbers stand in one row: the one on screen is brought into it.
  const numbersRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = numbersRef.current;
    const current = row?.querySelector<HTMLElement>('[aria-current]');
    if (row && current) row.scrollLeft = current.offsetLeft - (row.clientWidth - current.offsetWidth) / 2;
  }, [step]);
  const { came: warned, raise: warn, onFullscreen } = useTimeWarning();
  /** Answers of another window are shown (#716, `Stale`). */
  const [stale, setStale] = useState<Stale>(false);
  /** The notice changed without a press while the focus was elsewhere: a change of a held one is read out. */
  const [spoken, setSpoken] = useState(false);
  /** Counts the reloads that dropped a change, so a press knows whether one happened while it waited. */
  const dropsRef = useRef(0);
  /** Counts the reloads that replaced the answers (`onStale`). */
  const swappedRef = useRef(0);
  /** #716: handing in waited for the answers of another window to be shown, or failed: where the keyboard goes. */
  const [held, setHeld] = useState(0);
  const [failures, setFailures] = useState(0);
  /** Set while the server is asked what it holds before a submission; aborting it ends the wait. */
  const checkingRef = useRef<AbortController | null>(null);
  const [refused, setRefused] = useState<{ writeLimit: boolean; number: number } | null>(null);
  const [sending, setSending] = useState(false);
  const [submitError, setSubmitError] = useState<unknown>(null);
  /** The server may hold the submission (submission.ts): the notice then does not say that it failed. */
  const [unsure, setUnsure] = useState(false);
  const [ending, setEnding] = useState<Ending | null>(null);
  /** A submission is on its way (or done): the one guard against a second one, manual or automatic (ASM-013). */
  const finishedRef = useRef(false);
  /** The attempt is over (result received, or closed): no more ticks, no more resyncs. */
  const doneRef = useRef(false);
  const onResultRef = useRef(onResult);
  const onLeftRef = useRef(onLeft);
  const isOpen = useIsOpen();
  /** The submission of this attempt on its way (submission.ts); it may be an earlier page's. */
  const submissionRef = useRef<Submission | null>(null);
  const reloadRef = useRef<() => void>(() => undefined);
  /** After a read no press asked for. A notice with the focus is drawn anew when it changes: the focus goes with it. */
  const noteRead = useCallback((gaveWay: boolean) => {
    const onNotice = !!document.getElementById('quiz-stale')?.contains(document.activeElement);
    setStale((shown) => afterRead(shown, gaveWay));
    setSpoken(gaveWay && !onNotice);
    if (onNotice) setHeld((n) => n + 1);
  }, []);

  // The countdown and the saver live as long as the page shows this attempt; both are plain objects (tested alone).
  const [countdown] = useState(() => new Countdown(initial, playerClock.now()));
  const [saver] = useState(
    () =>
      new AnswerSaver(initial.savedAnswers, {
        send: (questionId, body) =>
          loginPutOff()
            ? // As the refused request would end: the saver tries again.
              Promise.reject(new ApiError({ type: 'about:blank', title: '', status: 401, code: 'UNAUTHENTICATED' }))
            : io.save(questionId, body),
        persist: (pending) => queue?.write(pending),
        schedule: (fn, ms) => {
          const id = setTimeout(fn, ms);
          return () => clearTimeout(id);
        },
      }),
  );

  /** Question numbers of question ids, in the attempt's order. */
  const numbersOf = useCallback(
    (questionIds: readonly string[]) =>
      initial.questions.filter((q) => questionIds.includes(q.questionId)).map((q) => q.number),
    [initial.questions],
  );

  /**
   * The attempt closed without this page's submission (409 ATTEMPT_CLOSED, or a read found it closed): the end dialog,
   * and which local answers the server does not hold (ASM-063) – from the closed attempt's saved answers, read now if
   * not given; `submitted` = another tab submitted it, so time is not the reason (DEVCR NIT-3). The local record goes
   * once that is known; if the read fails it stays and the next visit says it.
   */
  const closeWith = useCallback(
    (resultId: string | undefined, closed?: Pick<Attempt, 'state' | 'savedAnswers'>) => {
      saver.stop();
      if (isOpen()) onLeftRef.current({ kind: 'withdraw' });
      const local = saver.unsaved();
      // #384: the attempt is over – a failure of an earlier try and its "Odeslat znovu" do not stay under the dialog.
      setSubmitError(null);
      setEnding({ kind: 'closed', resultId });
      if (local.length === 0) return void queue?.clear();
      queue?.markClosed();
      const finish = (closed: Pick<Attempt, 'state' | 'savedAnswers'>) => {
        const lost = numbersOf(notCounted(local, closed.savedAnswers));
        void queue?.clear();
        setEnding({ kind: 'closed', resultId, uncounted: lost, reason: reasonOf(closed.state) });
      };
      if (closed) return finish(closed);
      void io.read().then(
        (fresh) => (fresh.state === 'in-progress' ? undefined : finish(fresh)),
        // eslint-disable-next-line mish/no-dropped-rejection -- a local record, if this browser keeps one, stays for the next visit
        () => undefined,
      );
    },
    [saver, queue, numbersOf, io, isOpen],
  );

  // A layout effect, not a passive one (DEVCR-V11-3 R3-MAJOR-1): the handlers are in place within the commit, before any
  // input or response can reach the saver – a 409 handled with no handlers would stop saving and show no dialog.
  useLayoutEffect(() => {
    onResultRef.current = onResult;
    onLeftRef.current = onLeft;
    saver.setEvents({
      onTiming: (timing) => {
        countdown.sync(timing, playerClock.now());
        queue?.setTiming(timing.deadline, timing.serverNow);
      },
      onClosed: (resultId) => {
        // The page's own submission may have closed the attempt itself; a read for the dialog now could land after its
        // result and replace "Čas vypršel" with "closed" (#338, like the resync in DEVCR-M3-9 R2-3).
        if (finishedRef.current && !doneRef.current) return submissionRef.current?.noteClosed(resultId);
        finishedRef.current = true;
        doneRef.current = true;
        closeWith(resultId);
      },
      onStale: () => reloadRef.current(),
      canReplace: () => !finishedRef.current,
      onReplaced: () => {
        // As a reload that dropped a change: a press that is waiting hands nothing in under it.
        dropsRef.current += 1;
        swappedRef.current += 1;
        noteRead(true);
      },
      onRefused: (_error, writeLimit, questionId) =>
        setRefused({ writeLimit, number: attempt.questions.find((q) => q.questionId === questionId)?.number ?? 0 }),
      onChange: rerender,
    });
    // Another tab saved a newer answer: take the server's attempt (answers, time) and continue from its savedSeq.
    reloadRef.current = () => {
      void io.read().then(
        (fresh) => {
          if (finishedRef.current) return;
          if (fresh.state !== 'in-progress') {
            finishedRef.current = true;
            doneRef.current = true;
            closeWith(fresh.resultId ?? undefined, fresh);
            return;
          }
          const gaveWay = saver.reset(fresh.savedAnswers);
          if (gaveWay) dropsRef.current += 1;
          swappedRef.current += 1;
          countdown.sync(fresh, playerClock.now());
          setAttempt(fresh);
          noteRead(gaveWay);
        },
        // The newer answer normally came with the answer to the save (`storedAnswer`); the next re-check on focus or
        // `online`, or the hand-in, reads the rest.
        // eslint-disable-next-line mish/no-dropped-rejection -- see above
        () => undefined,
      );
    };
  });

  // R65, ASM-062: the answers of the local queue go again once, when the page opens the attempt (replays carry their
  // own clientSeq; the server keeps only newer ones) – before the countdown's first tick, so an automatic
  // submission at once (time already up) carries them.
  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    if (queued) saver.restore(queued);
  }, [saver, queued]);

  const uncountedOf = useCallback(
    // Past deadline + 15 s the server closed the attempt from its saved answers and dropped these (ASM-063): the ones
    // its result does not hold were not counted.
    ({ result, answers }: Extract<SubmissionState, { kind: 'stored' }>) =>
      result.completion === 'expired'
        ? numbersOf(
            notCounted(
              answers,
              result.items.map((i) => ({ questionId: i.questionId, answer: i.answer })),
            ),
          )
        : [],
    [numbersOf],
  );

  /** A draft on the question shown (an open answer being typed) is saved after a failed submission. */
  const flushStep = useCallback(() => {
    const left = initial.questions[stepRef.current];
    if (left) saver.flush(left.questionId);
  }, [initial.questions, saver]);

  /** The submission's state on this page. */
  const show = useCallback(
    (state: SubmissionState) => {
      if (state.kind === 'sending') {
        setSending(true);
        setSubmitError(null);
        return;
      }
      if (state.kind === 'retrying') {
        setSending(true); // a page that comes back joins here
        setUnsure(state.unsure);
        return setSubmitError(state.error);
      }
      submissionRef.current = null;
      setSending(false);
      if (state.kind === 'failed') {
        // ASM-022: nothing is lost, the player is enabled again and the student sends again.
        setSubmitError(state.error);
        // A session that ended (no outcome) says nothing about a try that got no answer before it.
        if (state.outcome) setUnsure(state.outcome === 'unanswered');
        finishedRef.current = false;
        setFailures((n) => n + 1);
        flushStep();
        return;
      }
      doneRef.current = true;
      // Closed in the meantime: its result exists (the server names it, or the attempt does).
      if (state.kind === 'closed') return closeWith(state.resultId);
      saver.stop();
      void queue?.clear();
      setSubmitError(null); // #384: a failed try before this one (offline) is not shown under the end dialog
      if (state.auto || state.result.completion === 'expired') {
        setEnding({ kind: 'expired', resultId: state.result.id, uncounted: uncountedOf(state) });
      } else if (state.result.id) onResultRef.current(state.result.id);
    },
    [saver, queue, closeWith, uncountedOf, flushStep],
  );

  /** The same, once this page is gone: a message says it. */
  const whenLeft = useCallback(
    (state: SubmissionState) => {
      const tell = onLeftRef.current;
      if (state.kind === 'sending') return;
      if (state.kind === 'retrying') return tell({ kind: 'unanswered' });
      if (state.kind === 'failed') {
        // With the session over, what was said stays and nothing more is sent.
        if (!state.outcome) return;
        flushStep();
        if (state.outcome === 'unanswered') return tell({ kind: 'unanswered' });
        const left = countdown.left(playerClock.now());
        return tell({ kind: 'refused', timeUp: countdown.hasLimit && (left ?? 0) <= AUTO_SUBMIT_AT_SECONDS });
      }
      saver.stop();
      doneRef.current = true;
      // The local record of a closed attempt stays: the next visit says which answers were not counted.
      if (state.kind === 'closed') {
        queue?.markClosed();
        return tell({ kind: 'closed' });
      }
      void queue?.clear();
      const numbers = uncountedOf(state);
      if (numbers.length > 0) tell({ kind: 'uncounted', numbers });
      else if (state.result.id) onResultRef.current(state.result.id);
    },
    [saver, queue, countdown, uncountedOf, flushStep],
  );

  const showRef = useRef(show);
  const whenLeftRef = useRef(whenLeft);
  const [page] = useState<SubmissionPage>(() => ({
    show: (state) => showRef.current(state),
    left: (state) => whenLeftRef.current(state),
    saver,
    timeUp: () => countdown.hasLimit && (countdown.left(playerClock.now()) ?? 0) <= AUTO_SUBMIT_AT_SECONDS,
  }));
  useLayoutEffect(() => {
    showRef.current = show;
    whenLeftRef.current = whenLeft;
  });

  const join = useCallback(
    (submission: Submission) => {
      finishedRef.current = true;
      submissionRef.current = submission;
      // What was said about an earlier try does not hold any more: the page shows this one.
      onLeftRef.current({ kind: 'withdraw' });
      submission.attach(page);
      submission.start();
    },
    [page],
  );

  const submit = useCallback(
    (auto: boolean) => {
      if (finishedRef.current) return;
      // Handed in now: that it was not, no longer holds.
      setStale((shown) => (shown === 'held' ? 'loaded' : shown === 'replaced' ? 'gaveWay' : shown));
      join(Submission.create(initial.attemptId, auto, io.submit));
    },
    [initial.attemptId, io, join],
  );
  // A press hands in only what was seen (#716): answers another window stored meanwhile are shown first. A read that
  // fails or takes long changes nothing – the submission says what is wrong.
  const handIn = async () => {
    if (finishedRef.current || checkingRef.current) return;
    const wait = new AbortController();
    checkingRef.current = wait;
    pendingPresses.set(initial.quizId, wait);
    const swapped = swappedRef.current;
    const drops = dropsRef.current;
    setSubmitError(null);
    setSending(true);
    const limit = setTimeout(() => wait.abort(), READ_BEFORE_HAND_IN_MS);
    let readError: unknown;
    // Raced with the abort: also a request still waiting for its token holds nothing back.
    const fresh = await Promise.race([
      io.read({ signal: wait.signal }).catch((error: unknown) => {
        readError = error;
        return null;
      }),
      new Promise<null>((resolve) => wait.signal.addEventListener('abort', () => resolve(null))),
    ]);
    clearTimeout(limit);
    checkingRef.current = null;
    if (pendingPresses.get(initial.quizId) === wait) pendingPresses.delete(initial.quizId);
    // The student opened the attempt again meanwhile: that page decides.
    if (wait.signal.reason === 'dropped') return;
    // The end of the time, or a save that found the attempt closed, came first.
    if (finishedRef.current) return;
    const adopted = fresh?.state === 'in-progress' && saver.adopt(fresh.savedAnswers);
    if (adopted || swappedRef.current !== swapped) {
      setSending(false);
      setStale(adopted === 'replaced' || dropsRef.current !== drops ? 'replaced' : 'held');
      setSpoken(false);
      setHeld((n) => n + 1);
      if (!onPageRef.current) onLeftRef.current({ kind: 'refused', timeUp: false });
      return;
    }
    // The re-login was closed on the read: a submission now would open it again. With time left nothing is sent by
    // itself, so the page says to press again.
    if (loginPutOff() && isSignedOut(readError)) {
      setSending(false);
      setSubmitError(readError);
      setFailures((n) => n + 1);
      if (!onPageRef.current) onLeftRef.current({ kind: 'refused', timeUp: false });
      return;
    }
    submit(false);
    // Left while the server was asked: the outcome is said in a message.
    if (!onPageRef.current) submissionRef.current?.detach(page);
  };
  // The notice about the other window, or (the pressed button was gone or disabled) a button to try again.
  useEffect(() => {
    if (held) document.getElementById('quiz-stale')?.focus();
  }, [held]);
  useEffect(() => {
    if (!failures || (document.activeElement && document.activeElement !== document.body)) return;
    (document.getElementById('quiz-submit') ?? document.getElementById('quiz-submit-again'))?.focus();
  }, [failures]);
  // A submission still on its way from an earlier visit goes on here; leaving hands it back to the messages.
  useEffect(() => {
    const earlier = Submission.running(initial.attemptId);
    if (earlier) join(earlier);
    return () => submissionRef.current?.detach(page);
  }, [initial.attemptId, join, page]);
  const submitRef = useRef(submit);
  useEffect(() => {
    submitRef.current = submit;
  });

  // The countdown: the warning a minute before (ASM-011) and the automatic submission (ASM-013). No re-render per tick:
  // the timer shows the seconds itself (QuizTimer, #450).
  useEffect(() => {
    if (!countdown.hasLimit) return;
    const tick = () => {
      if (doneRef.current) return;
      const at = playerClock.now();
      if (countdown.takeWarning(at)) warn();
      if (countdown.takeExpiry(at)) void submitRef.current(true);
    };
    tick();
    const id = setInterval(tick, TICK_MS);
    return () => clearInterval(id);
  }, [countdown, warn]);

  // Back from a hidden tab or a sleeping laptop: timers were throttled and the monotonic clock may have stood still, so
  // ask the server how much is left (and whether the attempt is still open) instead of trusting the count (NIT-1).
  useEffect(() => {
    // No check yet: the first one always goes. Not 0 – the page clock counts from the page load, so within its first
    // 5 s a return to the tab would ask nothing.
    let last = Number.NEGATIVE_INFINITY;
    const resync = () => {
      // A submission in flight decides the end itself (its result, or 409 closed); a resync now could find the attempt
      // already submitted and flash the "closed" dialog before the result page (DEVCR-M3-9 R2-3).
      if (doneRef.current || finishedRef.current || document.visibilityState !== 'visible') return;
      // A press is asking already, and decides with what it reads (#716).
      if (checkingRef.current || loginPutOff()) return;
      const at = playerClock.now();
      if (at - last < RESYNC_MIN_MS) return;
      last = at;
      void io.read().then(
        (fresh) => {
          if (doneRef.current || finishedRef.current) return;
          if (fresh.state !== 'in-progress') {
            finishedRef.current = true;
            doneRef.current = true;
            closeWith(fresh.resultId ?? undefined, fresh);
            return;
          }
          countdown.sync(fresh, playerClock.now());
          // #716: another window may have answered meanwhile.
          const adopted = !checkingRef.current && saver.adopt(fresh.savedAnswers);
          if (adopted) noteRead(adopted === 'replaced');
          else setSpoken(false);
          rerender(); // the timer shows the server's time at once
        },
        // eslint-disable-next-line mish/no-dropped-rejection -- a failed re-check is repeated at the next one
        () => undefined,
      );
    };
    // Once this window was left, or the connection was lost, the next check is not held back.
    const again = () => {
      last = Number.NEGATIVE_INFINITY;
    };
    const onVisibility = () => (document.visibilityState === 'hidden' ? again() : resync());
    const onOnline = () => {
      again();
      resync();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', resync);
    window.addEventListener('blur', again);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', resync);
      window.removeEventListener('blur', again);
      window.removeEventListener('online', onOnline);
    };
  }, [io, countdown, closeWith, saver, noteRead]);

  // Back online, waiting saves and a waiting submission go at once (R65).
  useEffect(() => {
    const onOnline = () => {
      if (doneRef.current) return;
      saver.retryNow();
    };
    window.addEventListener('online', onOnline);
    // No saver.stop() or cancel on unmount (DEVCR-V11-3 R2-MAJOR-1): leaving the player inside the app fires no
    // beforeunload, so the retries in memory keep running and still deliver the answers once the network is back.
    return () => window.removeEventListener('online', onOnline);
  }, [saver]);

  // Signed in again: what waited goes at once. A waiting hand-in carries the answers; a save beside it could find the
  // attempt closed.
  const auth = useAuth().state;
  const signedIn = auth.status === 'signed-in';
  const putOff = auth.status === 'expired' && auth.dismissed === true;
  const wasSignedInRef = useRef(signedIn);
  useEffect(() => {
    const back = signedIn && !wasSignedInRef.current;
    wasSignedInRef.current = signedIn;
    if (!back || doneRef.current) return;
    const submission = Submission.running(initial.attemptId);
    if (submission) submission.retryNow();
    else saver.retryNow();
  }, [signedIn, saver, initial.attemptId]);

  // Unsaved answers may not reach the server (the queue is a backup, R65): the browser asks before leaving.
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!finishedRef.current && !trial && saver.pending) event.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [saver, trial]);

  // Signing out asks about an attempt that is not submitted (NAV-006). Answers the server does not have go with it,
  // also once the student has left the page: the saver goes on sending them, so the listener stays while it has some,
  // until the server would take them no more or the attempt is opened again.
  const onPageRef = useRef(false);
  const timed = countdown.hasLimit;
  /** serverNow − Date.now() as the attempt was read: the deadline is the server's. */
  const [skewMs] = useState(() => Date.parse(initial.serverNow) - Date.now());
  useEffect(() => {
    onPageRef.current = true;
    // A trial has no attempt that signing out could lose.
    if (trial)
      return () => {
        onPageRef.current = false;
      };
    const unsent = () => saver.unsaved().length > 0;
    const check = (event: Event) => {
      if (doneRef.current || (!onPageRef.current && !unsent())) return;
      const now = Date.now();
      const { deadline } = initial;
      if (!onPageRef.current && isExpired({ deadline, skewMs, updatedAt: now }, now)) return;
      const running = timed && !(deadline !== null && Date.parse(deadline) < now + skewMs);
      // The session may end next: a press still waiting for its read hands in now (#716).
      checkingRef.current?.abort();
      const found = (event as CustomEvent<SignOutCheck>).detail;
      found.attempt = {
        unsent: unsent() || found.attempt?.unsent === true,
        timed: running || found.attempt?.timed === true,
      };
    };
    const earlier = leftPages.get(initial.attemptId);
    if (earlier && earlier.saver !== saver) {
      saver.restore(earlier.saver.pendingQueue());
      earlier.retire();
    }
    leftPages.delete(initial.attemptId);
    window.addEventListener(SIGN_OUT_CHECK_EVENT, check);
    return () => {
      onPageRef.current = false;
      if (!unsent()) return window.removeEventListener(SIGN_OUT_CHECK_EVENT, check);
      leftPages.set(initial.attemptId, {
        saver,
        retire: () => {
          saver.stop();
          doneRef.current = true;
          window.removeEventListener(SIGN_OUT_CHECK_EVENT, check);
        },
      });
    };
  }, [saver, timed, skewMs, initial, trial]);

  const questions = attempt.questions;
  const total = questions.length;
  // An answer the server refused is not sent with the submission (saves.ts), so the result will say "Nezodpovězeno":
  // the progress, the numbers and the summary say so already (DEVCR-M3-9 R2-2).
  const counts = (questionId: string) => saver.isAnswered(questionId) && !saver.isRefused(questionId);
  const answered = questions.filter((q) => counts(q.questionId)).length;
  const missing = questions.filter((q) => !counts(q.questionId));
  const current = step >= total ? null : questions[step]!;

  const warningUp = warned !== null && !(sending && putOff);
  const timeWarning = countdown.hasLimit ? { up: warningUp, speak: warned === 'full', onFullscreen } : null;

  const goTo = (index: number) => {
    stepRef.current = index;
    focusStepRef.current = true;
    setStep(index);
  };

  // #999: the save state, by the time in the small bar of a phone, else under the question. One copy, so it is said once.
  const saveState =
    current && !trial ? (
      <p key={current.questionId} className={styles.saveState} aria-live="polite">
        {saveText(t, saver.status(current.questionId))}
      </p>
    ) : null;
  // A trial has nothing to say about saving: in the small bar and in the foot its mark takes that place.
  const status = trial ? trial.mark : saveState;
  const disabled = sending || !!ending;

  return (
    <Page
      title={title ?? attempt.quizName}
      sceneContent={(heading) => (
        <TimeWarningContext value={timeWarning}>
          <TrialContext value={!!trial}>
            <AttemptColumns
              bar={
                <AttemptBar
                  heading={heading}
                  answered={answered}
                  total={total}
                  countdown={countdown}
                  lowWindow={lowWindow}
                  mark={smallBar || lowWindow ? null : trial?.mark}
                  saveState={smallBar && !lowWindow ? status : null}
                >
                  <StepNumbers questions={questions} step={step} isDone={counts} rowRef={numbersRef} onGo={goTo} />
                </AttemptBar>
              }
              model={current?.type === 'TEXTURE_CLICK' ? current.questionId : null}
              quizModel={questions.some((q) => q.type === 'TEXTURE_CLICK')}
              foot={
                <StepButtons
                  step={step}
                  total={total}
                  lowWindow={lowWindow}
                  countdown={countdown}
                  saveState={status}
                  onGo={goTo}
                  sending={sending}
                  ended={!!ending}
                  failed={!!submitError}
                  missing={missing.length}
                  onSubmit={() => void handIn()}
                />
              }
              messages={
                <>
                  {trial?.notice}
                  <AttemptNotices
                    warning={{ up: warningUp, speak: warned === 'page' }}
                    offline={saver.offline ? { kept: !!queue?.healthy, pending: saver.pendingCount } : null}
                    stale={stale}
                    spoken={spoken}
                    refused={refused}
                    error={submitError}
                    unsure={unsure}
                    sending={sending}
                    putOff={putOff}
                    signedIn={signedIn}
                    timed={timed}
                    onSubmitAgain={() => void handIn()}
                  />
                </>
              }
            >
              {current ? (
                // By the model for a question on one: its scene stays for the next question on the same model.
                <AttemptQuestion
                  key={current.type === 'TEXTURE_CLICK' ? `model ${current.model.fileId}` : current.questionId}
                  question={current}
                  total={total}
                  saver={saver}
                  disabled={disabled}
                  saveState={smallBar || lowWindow ? null : saveState}
                />
              ) : (
                <AttemptSummary questions={questions} missing={missing} onGo={goTo} />
              )}
            </AttemptColumns>
          </TrialContext>
          {ending ? (
            <LazySection floating fallback={null}>
              <EndingDialog ending={ending} onResult={onResult} />
            </LazySection>
          ) : null}
        </TimeWarningContext>
      )}
    />
  );
}
