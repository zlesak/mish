// The running attempt (#89): one question at a time in a fieldset, numbers with their state (ASM-023), progress and the
// server-timed countdown (R44), saving after each change (R48), the summary before sending (ASM-024/025 in the new UI)
// and the automatic submission at the end of the time, once and without the summary (ASM-013, ASM-014). The page never
// grades and never holds the key: it sends answers and shows what the server returns.
import { lazy, Suspense, useCallback, useEffect, useReducer, useRef, useState, type ComponentType } from 'react';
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
import { QuestionInput } from './questions';
import { AnswerSaver, isTransient, retryDelay, type SaveStatus } from './saves';
import { useTypeLabel } from './labels';
import type { Ending } from './EndingDialog';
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
}

// The end-of-attempt dialog (time up, closed elsewhere) is rare: its own chunk, so the dialog stack of @mish/ui is not
// part of the attempt route's first load (nfr.md shared 270 kB).
const EndingDialog = lazy(() => import('./EndingDialog'));

/** Matching answered in part ("Rozpracováno 2 ze 3"): pairs chosen of left items. */
function partial(question: AttemptQuestion, answer: StudentAnswer | undefined): { done: number; total: number } | null {
  if (question.type !== 'MATCHING' || answer?.type !== 'MATCHING') return null;
  const done = Object.keys(answer.matches).length;
  const total = question.leftItems.length;
  return done > 0 && done < total ? { done, total } : null;
}

export function AttemptView({ Page, attempt: initial, onResult }: AttemptViewProps) {
  const { t } = useTranslation('quiz-player');
  const problemText = useProblemText();
  const typeLabel = useTypeLabel();
  const [attempt, setAttempt] = useState(initial);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const [step, setStep] = useState(0);
  // After a move to another step the new question's legend takes the focus: reading continues there, not at the top.
  const focusStepRef = useRef(false);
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
  /** Cancels a scheduled retry of the automatic submission (unmount). */
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onResultRef = useRef(onResult);
  const reloadRef = useRef<() => void>(() => undefined);

  // The countdown and the saver live as long as the page shows this attempt; both are plain objects (tested alone).
  const [countdown] = useState(() => new Countdown(initial, playerClock.now()));
  const [now, setNow] = useState(() => playerClock.now());
  const [saver] = useState(
    () =>
      new AnswerSaver(initial.savedAnswers, {
        send: (questionId, body) => saveAttemptAnswer(initial.attemptId, questionId, body),
        schedule: (fn, ms) => {
          const id = setTimeout(fn, ms);
          return () => clearTimeout(id);
        },
      }),
  );

  useEffect(() => {
    onResultRef.current = onResult;
    saver.setEvents({
      onTiming: (timing) => countdown.sync(timing, playerClock.now()),
      onClosed: (resultId) => {
        finishedRef.current = true;
        doneRef.current = true;
        setEnding({ kind: 'closed', resultId });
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
            saver.stop();
            setEnding({ kind: 'closed', resultId: fresh.resultId ?? undefined });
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

  const submit = useCallback(
    async (auto: boolean) => {
      if (finishedRef.current) return;
      finishedRef.current = true;
      setSending(true);
      setSubmitError(null);
      // One logical submission, one key, also across the automatic retries (the server is idempotent per attempt).
      const key = crypto.randomUUID();
      const send = async (tries: number): Promise<void> => {
        try {
          const result: QuizResult = await submitQuizAttempt(
            initial.attemptId,
            { answers: saver.unsaved() },
            { headers: { 'Idempotency-Key': key } },
          );
          saver.stop();
          doneRef.current = true;
          setSending(false);
          if (auto || result.completion === 'expired') setEnding({ kind: 'expired', resultId: result.id });
          else if (result.id) onResultRef.current(result.id);
        } catch (error) {
          if (isApiError(error) && error.status === 409) {
            // Closed in the meantime: its result exists (the server answers with it, or the attempt names it).
            saver.stop();
            doneRef.current = true;
            setSending(false);
            const resultId = error.params?.['resultId'];
            setEnding({ kind: 'closed', resultId: typeof resultId === 'string' ? resultId : undefined });
            return;
          }
          setSubmitError(error);
          // The time is up (automatic, or a manual one that the expiry was waiting for): keep trying, in memory, until
          // the server answers – otherwise it closes the attempt from the saved answers only (DEVCR NIT-3).
          const timeUp =
            auto || (countdown.hasLimit && (countdown.left(playerClock.now()) ?? 0) <= AUTO_SUBMIT_AT_SECONDS);
          if (timeUp && isTransient(error)) {
            retryTimerRef.current = setTimeout(() => {
              retryTimerRef.current = null;
              void send(tries + 1);
            }, retryDelay(tries));
            return;
          }
          // ASM-022: nothing is lost, the player is enabled again and the student sends again.
          finishedRef.current = false;
          setSending(false);
        }
      };
      await send(0);
    },
    [initial.attemptId, saver, countdown],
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
    let last = 0;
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
            saver.stop();
            setEnding({ kind: 'closed', resultId: fresh.resultId ?? undefined });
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
  }, [initial.attemptId, saver, countdown]);

  // Unsaved answers are only in this page (R48: nothing in localStorage): the browser asks before leaving.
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
          {t('player.offline.text')}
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
