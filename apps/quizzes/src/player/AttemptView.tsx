// The running attempt (#89): one question at a time in a fieldset, numbers with their state (ASM-023), progress and the
// server-timed countdown (R44), saving after each change (R48), the summary before sending (ASM-024/025 in the new UI)
// and the automatic submission at the end of the time, once and without the summary (ASM-013, ASM-014). The page never
// grades and never holds the key: it sends answers and shows what the server returns.
// R65 (#137): answers not confirmed yet are also kept in the local queue (IndexedDB, localQueue.ts) and come back after
// a reload; `online` sends them (and a waiting submission) at once. The server's time rules are unchanged: what it
// did not take before `deadline + 15 s` is named in the end dialog as not counted (ASM-063).
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type ComponentType,
} from 'react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import type { RemotePageProps } from '@mish/mf-config/contract';
import { isApiError } from '@mish/api-client';
import {
  getQuizAttempt,
  saveAttemptAnswer,
  submitQuizAttempt,
  type Attempt,
  type AttemptQuestion,
  type QuizResult,
  type StudentAnswer,
} from '@mish/api-client/assessment';
import { AUTO_SUBMIT_AT_SECONDS, Countdown, playerClock, remainingText } from './countdown';
import { useProblemText } from './problem';
import { QuestionInput, shownOrder } from './questions';
import { AnswerSaver, isTransient, retryDelay, type SaveStatus } from './saves';
import { notCounted, type AttemptQueue, type QueuedAnswers } from './localQueue';
import { useTypeLabel } from './labels';
import type { Ending, LostReason } from './EndingDialog';
import styles from './Player.module.css';

/** How often the countdown re-renders; the text changes per minute, the auto-submit check needs ~1 s. */
const TICK_MS = 1000;
/** At most one time check with the server per this interval when the page comes back (focus, visible again). */
const RESYNC_MIN_MS = 5000;
/** The summary's number in the row of questions (a symbol, its accessible name comes from the catalogue). */
const SUMMARY_MARK = '✓';

export interface AttemptViewProps {
  Page: ComponentType<RemotePageProps>;
  attempt: Attempt;
  /** Go to the result of this attempt. */
  onResult: (resultId: string) => void;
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
const EndingDialog = lazy(() => import('./EndingDialog'));

/** A closed attempt's state as the reason its missing answers are missing (EndingDialog). */
export const reasonOf = (state: Attempt['state']): LostReason => (state === 'submitted' ? 'elsewhere' : 'time');

/** Matching answered in part ("Rozpracováno 2 ze 3"): pairs chosen of left items. */
function partial(question: AttemptQuestion, answer: StudentAnswer | undefined): { done: number; total: number } | null {
  if (question.type !== 'MATCHING' || answer?.type !== 'MATCHING') return null;
  const done = Object.keys(answer.matches).length;
  const total = question.leftItems.length;
  return done > 0 && done < total ? { done, total } : null;
}

export function AttemptView({
  Page,
  attempt: initial,
  onResult,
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
  const [warning, setWarning] = useState(false);
  const [stale, setStale] = useState(false);
  const [refused, setRefused] = useState<{ writeLimit: boolean; number: number } | null>(null);
  const [sending, setSending] = useState(false);
  const [submitError, setSubmitError] = useState<unknown>(null);
  const [ending, setEnding] = useState<Ending | null>(null);
  /** A submission is on its way (or done): the one guard against a second one, manual or automatic (ASM-013). */
  const finishedRef = useRef(false);
  /** The attempt is over (result received, or closed): no more ticks, no more resyncs. */
  const doneRef = useRef(false);
  /**
   * A save refused as closed (409) while this page's submission was on its way (#338): the submission decides the end
   * (its result, or its own 409). Kept only for a submission that ends with neither – then the closing is shown.
   * Never cleared: once set, every way that submission ends (result, 409, or a failure read here) ends the attempt
   * (doneRef), so no later submission can find it; the saver stopped on the 409.
   */
  const closedDuringSubmitRef = useRef<{ resultId: string | undefined } | null>(null);
  /** Cancels a scheduled retry of the automatic submission (unmount). */
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Sends the waiting automatic submission now (back online). */
  const retryNowRef = useRef<(() => void) | null>(null);
  const onResultRef = useRef(onResult);
  const reloadRef = useRef<() => void>(() => undefined);

  // The countdown and the saver live as long as the page shows this attempt; both are plain objects (tested alone).
  const [countdown] = useState(() => new Countdown(initial, playerClock.now()));
  const [now, setNow] = useState(() => playerClock.now());
  const [saver] = useState(
    () =>
      new AnswerSaver(initial.savedAnswers, {
        send: (questionId, body) => saveAttemptAnswer(initial.attemptId, questionId, body),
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
      const local = saver.unsaved();
      // #384: the attempt is over – a failure of an earlier try and its "Odeslat znovu" do not stay under the dialog.
      setSubmitError(null);
      setEnding({ kind: 'closed', resultId });
      if (local.length === 0) return void queue?.clear();
      const finish = (closed: Pick<Attempt, 'state' | 'savedAnswers'>) => {
        const lost = numbersOf(notCounted(local, closed.savedAnswers));
        void queue?.clear();
        setEnding({ kind: 'closed', resultId, uncounted: lost, reason: reasonOf(closed.state) });
      };
      if (closed) return finish(closed);
      void getQuizAttempt(initial.attemptId).then(
        (fresh) => (fresh.state === 'in-progress' ? undefined : finish(fresh)),
        () => undefined,
      );
    },
    [saver, queue, numbersOf, initial.attemptId],
  );

  // A layout effect, not a passive one (DEVCR-V11-3 R3-MAJOR-1): the handlers are in place within the commit, before any
  // input or response can reach the saver – a 409 handled with no handlers would stop saving and show no dialog.
  useLayoutEffect(() => {
    onResultRef.current = onResult;
    saver.setEvents({
      onTiming: (timing) => {
        countdown.sync(timing, playerClock.now());
        queue?.setTiming(timing.deadline, timing.serverNow);
      },
      onClosed: (resultId) => {
        // The page's own submission may have closed the attempt itself; a read for the dialog now could land after its
        // result and replace "Čas vypršel" with "closed" (#338, like the resync in DEVCR-M3-9 R2-3).
        if (finishedRef.current && !doneRef.current) {
          closedDuringSubmitRef.current = { resultId };
          return;
        }
        finishedRef.current = true;
        doneRef.current = true;
        closeWith(resultId);
      },
      onStale: () => reloadRef.current(),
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
          saver.reset(fresh.savedAnswers);
          countdown.sync(fresh, playerClock.now());
          setAttempt(fresh);
          setStale(true);
        },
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

  /**
   * ASM-026 (#250): an ordering question is answered when the student has opened it and leaves it (another question,
   * the summary, the submission – automatic too): the order shown is saved as the answer then, unless it is the answer
   * already. A question never opened stays unanswered. Leaving by the submission keeps it as a draft (`send` false):
   * the submission carries it, and a save of its own could reach the server after the submission closed the attempt
   * and show "submitted elsewhere" (DEVCR-quiz-empty NIT-1).
   */
  const leaveStep = useCallback(
    (send = true) => {
      const q = initial.questions[stepRef.current];
      if (q?.type !== 'ORDERING' || finishedRef.current) return;
      const answer = saver.answer(q.questionId);
      const order = shownOrder(q, answer);
      const same =
        answer?.type === 'ORDERING' &&
        answer.order.length === order.length &&
        answer.order.every((id, i) => id === order[i]);
      if (same) return;
      if (send) saver.set(q.questionId, { type: 'ORDERING', order });
      else saver.draft(q.questionId, { type: 'ORDERING', order });
    },
    [initial.questions, saver],
  );

  const submit = useCallback(
    async (auto: boolean) => {
      if (finishedRef.current) return;
      leaveStep(false);
      finishedRef.current = true;
      setSending(true);
      setSubmitError(null);
      // One logical submission, one key, also across the automatic retries (the server is idempotent per attempt).
      const key = crypto.randomUUID();
      const send = async (tries: number): Promise<void> => {
        retryNowRef.current = null;
        const answers = saver.unsaved();
        try {
          const result: QuizResult = await submitQuizAttempt(
            initial.attemptId,
            { answers },
            { headers: { 'Idempotency-Key': key } },
          );
          saver.stop();
          void queue?.clear();
          doneRef.current = true;
          setSending(false);
          setSubmitError(null); // #384: a failed try before this one (offline) is not shown under the end dialog
          if (auto || result.completion === 'expired') {
            // Past deadline + 15 s the server closed the attempt from its saved answers and dropped these (ASM-063):
            // the ones its result does not hold were not counted.
            const uncounted =
              result.completion === 'expired'
                ? numbersOf(
                    notCounted(
                      answers,
                      result.items.map((i) => ({ questionId: i.questionId, answer: i.answer })),
                    ),
                  )
                : [];
            setEnding({ kind: 'expired', resultId: result.id, uncounted });
          } else if (result.id) onResultRef.current(result.id);
        } catch (error) {
          if (isApiError(error) && error.status === 409) {
            // Closed in the meantime: its result exists (the server answers with it, or the attempt names it).
            doneRef.current = true;
            setSending(false);
            const resultId = error.params?.['resultId'];
            closeWith(typeof resultId === 'string' ? resultId : undefined);
            return;
          }
          setSubmitError(error);
          // The time is up (automatic, or a manual one that the expiry was waiting for): keep trying, in memory, until
          // the server answers – otherwise it closes the attempt from the saved answers only (DEVCR NIT-3).
          const timeUp =
            auto || (countdown.hasLimit && (countdown.left(playerClock.now()) ?? 0) <= AUTO_SUBMIT_AT_SECONDS);
          if (timeUp && isTransient(error)) {
            const again = () => {
              if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
              retryTimerRef.current = null;
              retryNowRef.current = null;
              void send(tries + 1);
            };
            retryTimerRef.current = setTimeout(again, retryDelay(tries));
            retryNowRef.current = again;
            return;
          }
          const closed = closedDuringSubmitRef.current;
          if (closed) {
            // A save found the attempt closed meanwhile (#338): that is the end, not a new try.
            doneRef.current = true;
            setSending(false);
            setSubmitError(null);
            closeWith(closed.resultId);
            return;
          }
          // ASM-022: nothing is lost, the player is enabled again and the student sends again; a draft kept for the
          // submission (the ordering step left by it, NIT-1) is saved now.
          finishedRef.current = false;
          const left = initial.questions[stepRef.current];
          if (left) saver.flush(left.questionId);
          setSending(false);
        }
      };
      await send(0);
    },
    [initial.attemptId, initial.questions, saver, countdown, queue, closeWith, numbersOf, leaveStep],
  );
  useEffect(
    () => () => {
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    },
    [],
  );
  const submitRef = useRef(submit);
  useEffect(() => {
    submitRef.current = submit;
  });

  // The countdown: a re-render per tick, the warning a minute before (ASM-011) and the automatic submission (ASM-013).
  useEffect(() => {
    if (!countdown.hasLimit) return;
    const tick = () => {
      if (doneRef.current) return;
      const at = playerClock.now();
      if (countdown.takeWarning(at)) setWarning(true);
      if (countdown.takeExpiry(at)) void submitRef.current(true);
      setNow(at);
    };
    tick();
    const id = setInterval(tick, TICK_MS);
    return () => clearInterval(id);
  }, [countdown]);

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
          setNow(playerClock.now());
        },
        () => undefined,
      );
    };
    document.addEventListener('visibilitychange', resync);
    window.addEventListener('focus', resync);
    return () => {
      document.removeEventListener('visibilitychange', resync);
      window.removeEventListener('focus', resync);
    };
  }, [initial.attemptId, countdown, closeWith]);

  // Back online, waiting saves and a waiting submission go at once (R65).
  useEffect(() => {
    const onOnline = () => {
      if (doneRef.current) return;
      saver.retryNow();
      retryNowRef.current?.();
    };
    window.addEventListener('online', onOnline);
    // No saver.stop() or cancel on unmount (DEVCR-V11-3 R2-MAJOR-1): leaving the player inside the app fires no
    // beforeunload, so the retries in memory keep running and still deliver the answers once the network is back.
    return () => window.removeEventListener('online', onOnline);
  }, [saver]);

  // Unsaved answers may not reach the server (the queue is a backup, R65): the browser asks before leaving.
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!finishedRef.current && saver.pending) event.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [saver]);

  const questions = attempt.questions;
  const total = questions.length;
  // An answer the server refused is not sent with the submission (saves.ts), so the result will say "Nezodpovězeno":
  // the progress, the numbers and the summary say so already (DEVCR-M3-9 R2-2).
  const counts = (questionId: string) => saver.isAnswered(questionId) && !saver.isRefused(questionId);
  const answered = questions.filter((q) => counts(q.questionId)).length;
  const missing = questions.filter((q) => !counts(q.questionId));
  const onSummary = step >= total;
  const current = onSummary ? null : questions[step]!;
  const left = countdown.left(now);
  const leftText = left === null ? null : remainingText(left);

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

  const goTo = (index: number) => {
    if (index !== stepRef.current) leaveStep();
    stepRef.current = index;
    focusStepRef.current = true;
    setStep(index);
  };

  const timer =
    leftText === null ? null : (
      <div
        className={styles.timer}
        data-warn={leftText.kind === 'underMinute' || undefined}
        role="timer"
        aria-live="off"
        aria-label={t('player.timer.label')}
      >
        {leftText.kind === 'minutes'
          ? t('player.timer.minutes', { minutes: leftText.minutes })
          : t('player.timer.underMinute')}
      </div>
    );

  return (
    <Page
      title={attempt.quizName}
      actions={
        <div className={styles.headerActions}>
          {timer}
          {!onSummary ? (
            <Button variant="accent" onPress={() => goTo(total)}>
              {t('player.submit.button')}
            </Button>
          ) : null}
        </div>
      }
    >
      <div className={styles.progress}>
        <span className={styles.progressText}>{t('player.progress', { answered, total })}</span>
        <div
          className={styles.track}
          role="progressbar"
          aria-label={t('player.progressLabel')}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={answered}
          aria-valuetext={t('player.progress', { answered, total })}
        >
          <div className={styles.fill} style={{ inlineSize: `${Math.round((answered / total) * 100)}%` }} />
        </div>
      </div>

      {warning ? (
        <Notification tone="warning" title={t('player.timer.warningTitle')}>
          {t('player.timer.warningText')}
        </Notification>
      ) : null}
      {saver.offline ? (
        // polite, not an alert: the banner comes back with every retry and must not interrupt reading (DEVCR-M3-9 NIT-5)
        <Notification tone="warning" live="polite" title={t('player.offline.title')}>
          {queue?.healthy ? t('player.offline.kept') : t('player.offline.text')}{' '}
          {t('player.offline.pending', { count: saver.pendingCount })}
        </Notification>
      ) : null}
      {stale ? (
        <Notification tone="info" title={t('player.stale.title')}>
          {t('player.stale.text')}
        </Notification>
      ) : null}
      {refused ? (
        <Notification tone="warning" title={t('player.save.failed')}>
          {refused.writeLimit ? t('player.writeLimit') : t('player.refused', { n: refused.number })}
        </Notification>
      ) : null}

      {submitError ? (
        <Notification
          tone="danger"
          title={t('player.submit.failedTitle')}
          action={
            sending ? undefined : (
              <Button variant="secondary" onPress={() => void submit(false)}>
                {t('player.submit.again')}
              </Button>
            )
          }
        >
          {sending ? t('player.submit.retrying') : `${t('player.submit.failedText')} ${problemText(submitError)}`}
        </Notification>
      ) : null}

      <nav aria-label={t('player.nav.label')} className={styles.stepsNav}>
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
          <li>
            <button
              type="button"
              className={styles.step}
              aria-current={onSummary ? 'step' : undefined}
              aria-label={t('player.nav.summary')}
              onClick={() => goTo(total)}
            >
              {SUMMARY_MARK}
            </button>
          </li>
        </ol>
      </nav>

      {current ? (
        <fieldset className={styles.card} disabled={sending || !!ending} key={current.questionId}>
          <legend id="quiz-step" tabIndex={-1} className={styles.legend}>
            <span className={styles.meta}>
              <span>{t('player.heading', { n: current.number, total })}</span>
              <span>{typeLabel(current.type)}</span>
              <span>{t('points', { count: current.points })}</span>
              <span className={styles.spacer} />
              <span className={styles.tag} data-tone={stateTag(current).tone}>
                {stateTag(current).text}
              </span>
            </span>
            <span className={styles.prompt}>{current.questionText}</span>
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
          />
          <p className={styles.saveState} aria-live="polite">
            {saveText(saver.status(current.questionId))}
          </p>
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

      <div className={styles.stepButtons}>
        <Button variant="secondary" isDisabled={step === 0} onPress={() => goTo(step - 1)}>
          {t('player.nav.previous')}
        </Button>
        <span className={styles.muted}>
          {onSummary ? t('player.nav.summaryShort') : t('player.nav.position', { n: step + 1, total })}
        </span>
        {onSummary ? (
          <Button variant="accent" isDisabled={sending || !!ending} onPress={() => void submit(false)}>
            {sending
              ? t('player.submit.sending')
              : submitError
                ? t('player.submit.again')
                : missing.length > 0
                  ? t('player.submit.confirm')
                  : t('player.submit.button')}
          </Button>
        ) : (
          <Button onPress={() => goTo(step + 1)}>
            {step === total - 1 ? t('player.nav.toSummary') : t('player.nav.next')}
          </Button>
        )}
      </div>

      {ending ? (
        <Suspense fallback={null}>
          <EndingDialog ending={ending} onResult={onResult} />
        </Suspense>
      ) : null}
    </Page>
  );
}
