// The running attempt (#89): one question at a time in a fieldset, numbers with their state (ASM-023), progress and the
// server-timed countdown (R44), saving after each change (R48), the summary before sending (ASM-024/025 in the new UI)
// and the automatic submission at the end of the time, once and without the summary (ASM-013, ASM-014). The page never
// grades and never holds the key: it sends answers and shows what the server returns.
// R65 (#137): answers not confirmed yet are also kept in the local queue (IndexedDB, localQueue.ts) and come back after
// a reload; `online` sends them (and a waiting submission) at once. The server's time rules are unchanged: what it
// did not take before `deadline + 15 s` is named in the end dialog as not counted (ASM-063).
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type ComponentType } from 'react';
import { useTranslation } from '@mish/i18n';
import { ApiError, isApiError } from '@mish/api-client';
import { useAuth } from '@mish/auth';
import { useWideLayout } from '@mish/remote-kit/scene-layout';
import { Button } from '@mish/ui/button';
import { SIGN_OUT_CHECK_EVENT, useIsOpen, type SignOutCheck } from '@mish/ui/leave-guard';
import { Notification, LazySection, lazyRetry } from '@mish/ui/notification';
import type { RemotePageProps } from '@mish/mf-config/contract';
import {
  getQuizAttempt,
  saveAttemptAnswer,
  type Attempt,
  type AttemptQuestion,
  type StudentAnswer,
} from '@mish/api-client/assessment';
import { AUTO_SUBMIT_AT_SECONDS, Countdown, playerClock } from './countdown';
import { pendingPresses, leftPages, Submission, type SubmissionPage, type SubmissionState } from './submission';
import { QuizTimer } from './TimeLeft';
import { useProblemText } from './problem';
import { QuestionInput } from './questions';
import { AnswerSaver, type SaveStatus } from './saves';
import { isExpired, notCounted, type AttemptQueue, type QueuedAnswers } from './localQueue';
import { useTypeLabel } from './labels';
import { TimeWarningContext, useTimeWarning } from './timeWarning';
import { loginPutOff } from './loginPutOff';
import type { Ending, LostReason } from './EndingDialog';
import { AttemptColumns, LOW_QUERY, SMALL_BAR_QUERY } from './AttemptColumns';
import { reachScrolled } from './sceneStage';
import styles from './Player.module.css';

/** How often the warning and the automatic submission are checked (~1 s); the timer ticks on its own (#450). */
const TICK_MS = 1000;
/** At most one time check with the server per this interval when the page comes back (focus, visible again). */
const RESYNC_MIN_MS = 5000;
/** The longest a press of "Odevzdat" waits for the server's stored answers before it hands in (#716). */
const READ_BEFORE_HAND_IN_MS = 3000;
/** A notice that takes the focus is read by that: not announced as well. */
const FOCUSED = { live: 'off' } as const;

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
}

// The end-of-attempt dialog (time up, closed elsewhere) is rare: its own chunk, so the dialog stack of @mish/ui is not
// part of the attempt route's first load (nfr.md shared 270 kB).
const EndingDialog = lazyRetry(() => import('./EndingDialog'));

/** A closed attempt's state as the reason its missing answers are missing (EndingDialog). */
export const reasonOf = (state: Attempt['state']): LostReason => (state === 'submitted' ? 'elsewhere' : 'time');

/** Matching answered in part ("Rozpracováno 2 ze 3"): pairs chosen of left items. */
function partial(question: AttemptQuestion, answer: StudentAnswer | undefined): { done: number; total: number } | null {
  if (question.type !== 'MATCHING' || answer?.type !== 'MATCHING') return null;
  const done = Object.keys(answer.matches).length;
  const total = question.leftItems.length;
  return done > 0 && done < total ? { done, total } : null;
}

type Stale = false | 'loaded' | 'gaveWay' | 'held' | 'replaced';

/** The notice after a read no press asked for; a stronger one already shown stays. */
const afterRead = (shown: Stale, gaveWay: boolean): Stale => {
  if (!gaveWay) return shown || 'loaded';
  return shown === 'held' || shown === 'replaced' ? 'replaced' : 'gaveWay';
};

const isSignedOut = (error: unknown) => isApiError(error) && error.status === 401;

export function AttemptView({
  Page,
  attempt: initial,
  onResult,
  onLeft,
  queue = null,
  queued,
  focusStep = false,
}: AttemptViewProps) {
  const { t } = useTranslation('quiz-player');
  const problemText = useProblemText();
  const typeLabel = useTypeLabel();
  const [attempt, setAttempt] = useState(initial);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const [step, setStep] = useState(0);
  const smallBar = useWideLayout(undefined, undefined, SMALL_BAR_QUERY);
  const lowWindow = useWideLayout(undefined, undefined, LOW_QUERY);
  /** The step on screen, for the handlers outside render (the automatic submission leaves it too). */
  const stepRef = useRef(0);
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
  /**
   * Answers of another window are shown (#716). 'gaveWay': a change not sent from here is gone with them; 'held' and
   * 'replaced' (the same two, after a press): the quiz waits to be handed in.
   */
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
            : saveAttemptAnswer(initial.attemptId, questionId, body),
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
      void getQuizAttempt(initial.attemptId).then(
        (fresh) => (fresh.state === 'in-progress' ? undefined : finish(fresh)),
        // eslint-disable-next-line mish/no-dropped-rejection -- a local record, if this browser keeps one, stays for the next visit
        () => undefined,
      );
    },
    [saver, queue, numbersOf, initial.attemptId, isOpen],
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
      void getQuizAttempt(initial.attemptId).then(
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
      join(Submission.create(initial.attemptId, auto));
    },
    [initial.attemptId, join],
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
      getQuizAttempt(initial.attemptId, { signal: wait.signal }).catch((error: unknown) => {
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
      void getQuizAttempt(initial.attemptId).then(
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
  }, [initial.attemptId, countdown, closeWith, saver, noteRead]);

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
      if (!finishedRef.current && saver.pending) event.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [saver]);

  // Signing out asks about an attempt that is not submitted (NAV-006). Answers the server does not have go with it,
  // also once the student has left the page: the saver goes on sending them, so the listener stays while it has some,
  // until the server would take them no more or the attempt is opened again.
  const onPageRef = useRef(false);
  const timed = countdown.hasLimit;
  /** serverNow − Date.now() as the attempt was read: the deadline is the server's. */
  const [skewMs] = useState(() => Date.parse(initial.serverNow) - Date.now());
  useEffect(() => {
    onPageRef.current = true;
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
  }, [saver, timed, skewMs, initial]);

  const questions = attempt.questions;
  const total = questions.length;
  // An answer the server refused is not sent with the submission (saves.ts), so the result will say "Nezodpovězeno":
  // the progress, the numbers and the summary say so already (DEVCR-M3-9 R2-2).
  const counts = (questionId: string) => saver.isAnswered(questionId) && !saver.isRefused(questionId);
  const answered = questions.filter((q) => counts(q.questionId)).length;
  const missing = questions.filter((q) => !counts(q.questionId));
  const onSummary = step >= total;
  const current = onSummary ? null : questions[step]!;

  const stateTag = (q: AttemptQuestion) => {
    if (!saver.isAnswered(q.questionId)) return { text: t('player.state.unanswered'), tone: 'none' as const };
    if (saver.isRefused(q.questionId)) return { text: t('player.state.refused'), tone: 'todo' as const };
    const p = partial(q, saver.answer(q.questionId));
    return p
      ? { text: t('player.state.partial', p), tone: 'todo' as const }
      : { text: t('player.state.answered'), tone: 'done' as const };
  };
  const saveText = (status: SaveStatus | null) => {
    switch (status) {
      case 'saving':
        return t('player.save.saving');
      case 'saved':
        return t('player.save.saved');
      case 'draft':
        return t('player.save.draft');
      case 'retrying':
        return t('player.save.retrying');
      case 'failed':
        return t('player.save.failed');
      default:
        return '';
    }
  };

  const warningUp = warned !== null && !(sending && putOff);
  const timeWarning = countdown.hasLimit ? { up: warningUp, speak: warned === 'full', onFullscreen } : null;

  const goTo = (index: number) => {
    stepRef.current = index;
    focusStepRef.current = true;
    setStep(index);
  };

  // #999: the save state, by the time in the small bar of a phone, else under the question. One copy, so it is said once.
  const saveState = current ? (
    <p key={current.questionId} className={styles.saveState} aria-live="polite">
      {saveText(saver.status(current.questionId))}
    </p>
  ) : null;

  return (
    <Page
      title={attempt.quizName}
      sceneContent={(heading) => (
        <TimeWarningContext value={timeWarning}>
          <AttemptColumns
            bar={
              <>
                <div className={`${styles.barName} ${styles.attemptName}`} data-attempt="">
                  {heading}
                  <span className={styles.progressText}>{t('player.progress', { answered, total })}</span>
                </div>
                <nav aria-label={t('player.nav.label')} className={`${styles.barNumbers} ${styles.attemptNumbers}`}>
                  <div ref={numbersRef} className={styles.numbersScroll}>
                    <ol className={styles.steps}>
                      {questions.map((q, index) => {
                        const done = counts(q.questionId);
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
                              onClick={() => goTo(index)}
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
                    aria-current={onSummary ? 'step' : undefined}
                    aria-label={t('player.nav.summary')}
                    onClick={() => goTo(total)}
                  >
                    {t('player.nav.summaryShort')}
                  </button>
                </nav>

                <div className={`${styles.barActions} ${styles.attemptActions}`}>
                  {lowWindow ? null : <QuizTimer countdown={countdown} />}
                  {smallBar && !lowWindow ? saveState : null}
                </div>
                <div
                  className={styles.barTrack}
                  role="progressbar"
                  aria-label={t('player.progressLabel')}
                  aria-valuemin={0}
                  aria-valuemax={total}
                  aria-valuenow={answered}
                  aria-valuetext={t('player.progress', { answered, total })}
                >
                  <div className={styles.fill} style={{ inlineSize: `${Math.round((answered / total) * 100)}%` }} />
                </div>
              </>
            }
            model={current?.type === 'TEXTURE_CLICK' ? current.questionId : null}
            quizModel={questions.some((q) => q.type === 'TEXTURE_CLICK')}
            foot={
              <div className={lowWindow ? `${styles.stepButtons} ${styles.lowSteps}` : styles.stepButtons}>
                {/* #999: in a low window arrows with their names, so the time fits between them in one row. */}
                <Button
                  variant="secondary"
                  isDisabled={step === 0}
                  onPress={() => goTo(step - 1)}
                  {...(lowWindow ? { 'aria-label': t('player.nav.previous'), className: styles.stepArrow } : {})}
                >
                  {lowWindow ? '‹' : t('player.nav.previous')}
                </Button>
                {lowWindow ? (
                  <div className={styles.footState}>
                    <QuizTimer countdown={countdown} />
                    {saveState}
                  </div>
                ) : (
                  <span className={styles.muted}>
                    {onSummary ? t('player.nav.summaryShort') : t('player.nav.position', { n: step + 1, total })}
                  </span>
                )}
                {/* A key: React Aria keeps the id a button was mounted with, and this place held "Next". */}
                {onSummary ? (
                  <Button
                    key="submit"
                    id="quiz-submit"
                    variant="accent"
                    isDisabled={sending || !!ending}
                    onPress={() => void handIn()}
                  >
                    {sending
                      ? t('player.submit.sending')
                      : submitError
                        ? t('player.submit.again')
                        : missing.length > 0
                          ? t('player.submit.confirm')
                          : t('player.submit.button')}
                  </Button>
                ) : (
                  <Button
                    onPress={() => goTo(step + 1)}
                    {...(lowWindow && step < total - 1
                      ? { 'aria-label': t('player.nav.next'), className: styles.stepArrow }
                      : {})}
                  >
                    {step === total - 1 ? t('player.nav.summaryShort') : lowWindow ? '›' : t('player.nav.next')}
                  </Button>
                )}
              </div>
            }
            messages={
              <>
                {warningUp ? (
                  // Said here only when it came up outside full screen (#876).
                  <Notification
                    tone="warning"
                    title={t('player.timer.warningTitle')}
                    {...(warned === 'page' ? null : { live: 'off' as const })}
                  >
                    {t('player.timer.warningText')}
                  </Notification>
                ) : null}
                {/* While the hand-in waits for the sign-in, its own notice says it. */}
                {saver.offline && !(sending && putOff && submitError) ? (
                  // polite, not an alert: the banner comes back with every retry and must not interrupt reading (DEVCR-M3-9 NIT-5)
                  <Notification
                    tone="warning"
                    live="polite"
                    title={putOff ? t('player.signedOut.title') : t('player.offline.title')}
                  >
                    {putOff
                      ? queue?.healthy
                        ? t('player.signedOut.kept')
                        : t('player.signedOut.text')
                      : queue?.healthy
                        ? t('player.offline.kept')
                        : t('player.offline.text')}{' '}
                    {putOff && countdown.hasLimit && !sending ? `${t('player.signedOut.late')} ` : null}
                    {t('player.offline.pending', { count: saver.pendingCount })}
                  </Notification>
                ) : null}
                {/* There before its text, so it is read out: a notice drawn anew is not. */}
                <p role="status" className={styles.visuallyHidden}>
                  {spoken && stale === 'replaced' ? t('player.stale.replaced') : ''}
                </p>
                {stale ? (
                  // A held press takes the focus to the notice, which is then not announced too. A key: a new one is a new notice.
                  <div key={stale} id="quiz-stale" tabIndex={-1}>
                    <Notification
                      tone="info"
                      title={t('player.stale.title')}
                      {...(stale === 'held' || stale === 'replaced' ? FOCUSED : null)}
                    >
                      {stale === 'loaded'
                        ? t('player.stale.text')
                        : stale === 'gaveWay'
                          ? t('player.stale.gaveWay')
                          : stale === 'held'
                            ? t('player.stale.held')
                            : t('player.stale.replaced')}
                    </Notification>
                  </div>
                ) : null}
                {refused ? (
                  <Notification tone="warning" title={t('player.save.failed')}>
                    {refused.writeLimit ? t('player.writeLimit') : t('player.refused', { n: refused.number })}
                  </Notification>
                ) : null}

                {submitError ? (
                  <Notification
                    tone="danger"
                    title={
                      unsure
                        ? t('player.left.submitUnknown')
                        : sending && putOff
                          ? t('player.signedOut.title')
                          : !sending && isSignedOut(submitError)
                            ? t('player.submit.signedOutTitle')
                            : t('player.submit.failedTitle')
                    }
                    action={
                      sending ? undefined : (
                        <Button id="quiz-submit-again" variant="secondary" onPress={() => void handIn()}>
                          {t('player.submit.again')}
                        </Button>
                      )
                    }
                  >
                    {sending
                      ? putOff
                        ? `${t('player.signedOut.submit')}${countdown.hasLimit ? ` ${t('player.signedOut.late')}` : ''}`
                        : t('player.submit.retrying')
                      : !unsure && isSignedOut(submitError)
                        ? signedIn
                          ? t('player.submit.signedInAgainText')
                          : t('player.submit.signedOutText')
                        : `${unsure ? t('player.submit.unknownText') : t('player.submit.failedText')}${
                            // Signed in again, the session did not end any more.
                            signedIn && isSignedOut(submitError) ? '' : ` ${problemText(submitError)}`
                          }`}
                  </Notification>
                ) : null}
              </>
            }
          >
            {current ? (
              // By the model for a question on one: its scene stays for the next question on the same model.
              <fieldset
                data-question=""
                className={styles.card}
                disabled={sending || !!ending}
                key={current.type === 'TEXTURE_CLICK' ? `model ${current.model.fileId}` : current.questionId}
              >
                <legend data-head="" id="quiz-step" tabIndex={-1} className={styles.legend}>
                  <span className={styles.meta}>
                    <span>{t('player.heading', { n: current.number, total })}</span>
                    <span>{typeLabel(current.type)}</span>
                    <span>{t('points', { count: current.points })}</span>
                    <span className={styles.spacer} />
                    <span className={styles.tag} data-tone={stateTag(current).tone}>
                      {stateTag(current).text}
                    </span>
                  </span>
                  <span key={current.questionId} ref={reachScrolled} className={styles.prompt} data-prompt="">
                    {current.questionText}
                  </span>
                </legend>
                {current.type === 'SINGLE_CHOICE' ? <p className={styles.hint}>{t('player.single.hint')}</p> : null}
                {current.type === 'MULTIPLE_CHOICE' ? <p className={styles.hint}>{t('player.multiple.hint')}</p> : null}
                {current.type === 'MATCHING' ? <p className={styles.hint}>{t('player.matching.hint')}</p> : null}
                {current.type === 'ORDERING' ? <p className={styles.hint}>{t('player.ordering.hint')}</p> : null}
                <QuestionInput
                  question={current}
                  answer={saver.answer(current.questionId)}
                  onChange={(answer) => saver.set(current.questionId, answer)}
                  onDraft={(answer) => saver.draft(current.questionId, answer)}
                  onFlush={() => saver.flush(current.questionId)}
                  disabled={sending || !!ending}
                />
                {smallBar || lowWindow ? null : saveState}
              </fieldset>
            ) : (
              <section
                className={styles.card}
                data-tone={missing.length > 0 ? 'warning' : 'success'}
                aria-labelledby="quiz-step"
              >
                <h2 id="quiz-step" tabIndex={-1} className={styles.h2}>
                  {missing.length > 0
                    ? t('player.summary.missingTitle', { count: missing.length })
                    : t('player.summary.doneTitle', { count: total })}
                </h2>
                <p className={styles.text}>
                  {missing.length > 0 ? t('player.summary.missingText') : t('player.summary.doneText')}
                </p>
                {missing.length > 0 ? (
                  <ul className={styles.missing}>
                    {missing.map((q) => (
                      <li key={q.questionId} className={styles.missingRow}>
                        <Button variant="secondary" onPress={() => goTo(questions.indexOf(q))}>
                          {t('player.summary.goTo', { n: q.number })}
                        </Button>
                        <span className={styles.missingText}>{q.questionText}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </section>
            )}
          </AttemptColumns>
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
