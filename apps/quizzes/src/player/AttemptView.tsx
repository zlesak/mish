// The running attempt (#89): one question at a time in a fieldset, numbers with their state (ASM-023), progress and the
// server-timed countdown (R44), saving after each change (R48), the summary before sending (ASM-024/025 in the new UI)
// and the automatic submission at the end of the time, once and without the summary (ASM-013, ASM-014). The page never
// grades and never holds the key: it sends answers and shows what the server returns.
// R65 (#137): answers not confirmed yet are also kept in the local queue (IndexedDB, localQueue.ts) and come back after
// a reload; `online` sends them (and a waiting submission) at once. The server's time rules are unchanged: what it
// did not take before `deadline + 15 s` is named in the end dialog as not counted (ASM-063).
import { useEffect, useRef, useState, type ComponentType, type Ref } from 'react';
import { useTranslation } from '@mish/i18n';
import { useAuth } from '@mish/auth';
import { useWideLayout } from '@mish/remote-kit/scene-layout';
import { LazySection, lazyRetry } from '@mish/ui/notification';
import type { RemotePageProps } from '@mish/mf-config/contract';
import type { Attempt } from '@mish/api-client/assessment';
import { apiSource, TrialContext, type AttemptSource } from './source';
import type { AttemptQuestion as Question } from '@mish/api-client/assessment';
import { isSending, problemOf, type LeftSubmission } from './AttemptSession';
import { useAttemptSession } from './useAttemptSession';
import type { AttemptQueue, QueuedAnswers } from './localQueue';
import { TimeWarningContext, useTimeWarning } from './timeWarning';
import { AttemptColumns, LOW_QUERY, SMALL_BAR_QUERY } from './AttemptColumns';
import { AttemptBar } from './AttemptBar';
import { AttemptNotices } from './AttemptNotices';
import { AttemptQuestion } from './AttemptQuestion';
import { StepButtons } from './AttemptFoot';
import { AttemptSummary } from './AttemptSummary';
import { saveText } from './noticeTexts';
import styles from './Player.module.css';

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

/** The keyboard is on the notice about the other window. */
const noticeFocused = () => !!document.getElementById('quiz-stale')?.contains(document.activeElement);

export function AttemptView({
  Page,
  attempt: initial,
  onResult,
  onLeft,
  queue = null,
  queued,
  focusStep = false,
  source: given,
  title,
}: AttemptViewProps) {
  const { t } = useTranslation('quiz-player');
  const [source] = useState(() => given ?? apiSource(initial.attemptId));
  const { trial } = source;
  const auth = useAuth().state;
  const signedIn = auth.status === 'signed-in';
  const putOff = auth.status === 'expired' && auth.dismissed === true;
  const { came: warned, early, raise: onWarning, onFullscreen } = useTimeWarning();
  const { session, snapshot } = useAttemptSession({
    attempt: initial,
    source,
    queue,
    queued,
    signedIn,
    noticeFocused,
    onResult,
    onLeft,
    onWarning,
  });
  const { saver, countdown } = session;
  const { phase, attempt, step, stale, spoken, refused, toNotice, toSubmit } = snapshot;
  const sending = isSending(phase);
  const problem = problemOf(phase);
  const ending = phase.kind === 'ended' ? phase.ending : null;
  const smallBar = useWideLayout(undefined, undefined, SMALL_BAR_QUERY);
  const lowWindow = useWideLayout(undefined, undefined, LOW_QUERY);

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
  // The notice about the other window, or (the pressed button was gone or disabled) a button to try again.
  useEffect(() => {
    if (toNotice) document.getElementById('quiz-stale')?.focus();
  }, [toNotice]);
  useEffect(() => {
    if (!toSubmit || (document.activeElement && document.activeElement !== document.body)) return;
    (document.getElementById('quiz-submit') ?? document.getElementById('quiz-submit-again'))?.focus();
  }, [toSubmit]);

  const questions = attempt.questions;
  const total = questions.length;
  // An answer the server refused is not sent with the submission (saves.ts), so the result will say "Nezodpovězeno":
  // the progress, the numbers and the summary say so already.
  const counts = (questionId: string) => saver.isAnswered(questionId) && !saver.isRefused(questionId);
  const answered = questions.filter((q) => counts(q.questionId)).length;
  const missing = questions.filter((q) => !counts(q.questionId));
  const current = step >= total ? null : questions[step]!;

  const warningUp = warned !== null && !(sending && putOff);
  const timeWarning = countdown.hasLimit ? { up: warningUp, early, speak: warned === 'full', onFullscreen } : null;

  const goTo = (index: number) => {
    focusStepRef.current = true;
    session.goTo(index);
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
                  failed={!!problem}
                  missing={missing.length}
                  onSubmit={() => void session.handIn()}
                />
              }
              messages={
                <>
                  {trial?.notice}
                  <AttemptNotices
                    warning={{ up: warningUp, early, speak: warned === 'page' }}
                    offline={saver.offline ? { kept: !!queue?.healthy, pending: saver.pendingCount } : null}
                    stale={stale}
                    spoken={spoken}
                    refused={refused}
                    error={problem?.error}
                    unsure={problem?.unsure ?? false}
                    sending={sending}
                    putOff={putOff}
                    signedIn={signedIn}
                    timed={countdown.hasLimit}
                    onSubmitAgain={() => void session.handIn()}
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
