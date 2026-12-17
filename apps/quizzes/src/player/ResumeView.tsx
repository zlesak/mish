// The question "Pokračovat v kvízu?" of a running attempt (#89, ASM-058), and what it does on its own (#384):
// - R65, ASM-062: answers of this attempt still waiting in the local queue (localQueue.ts) go to the server as soon as
//   the screen opens, and again on `online` – not only after "Pokračovat", which may come after the deadline. A replay
//   carries the answer's own clientSeq (ASM-054, idempotent); the records stay as they are: "Pokračovat" reads them again
//   and sends only what the server still lacks. The screen says how many answers wait and when they are on the server.
// - ASM-009, ASM-010: the time left counts down from the server's value (and every response re-anchors it); past the
//   deadline the screen says the time is up instead of "Čas běží dál".
// A save refused as closed (409), or a read finding the attempt closed, hands the closed attempt to the page
// (`onAttempt`), which names the answers that were not counted (ASM-063).
import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react';
import { Link } from 'react-router';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import type { RemotePageProps } from '@mish/mf-config/contract';
import { isApiError } from '@mish/api-client';
import {
  getQuizAttempt,
  getQuizAttemptState,
  saveAttemptAnswer,
  type Attempt,
  type AttemptSummary,
} from '@mish/api-client/assessment';
import { Countdown, playerClock, remainingText } from './countdown';
import { loadForQuiz, mergeEntries, toReplay, type QueueStore } from './localQueue';
import { isTransient } from './saves';
import styles from './Player.module.css';

/** How often the time line is checked (the text changes per minute; the end must show within a second). */
const TICK_MS = 1000;
/** At most one time check with the server per this interval when the page comes back (focus, visible again). */
const RESYNC_MIN_MS = 5000;

export interface ResumeViewProps {
  Page: ComponentType<RemotePageProps>;
  title: string;
  running: AttemptSummary;
  /** R65: the local queue (none without IndexedDB or a user: nothing to send). */
  store: QueueStore | null;
  userId: string | undefined;
  busy: boolean;
  /** "Pokračovat v kvízu". */
  onContinue: () => void;
  /** The attempt was found closed while this screen was shown (409 on a save, or a read). */
  onAttempt: (attempt: Attempt) => void;
}

type Delivery = { waiting: number; sent: number };

export function ResumeView({
  Page,
  title,
  running: initial,
  store,
  userId,
  busy,
  onContinue,
  onAttempt,
}: ResumeViewProps) {
  const { t } = useTranslation('quiz-player');
  const [running, setRunning] = useState(initial);
  const [countdown] = useState(() => new Countdown(initial, playerClock.now()));
  const [now, setNow] = useState(() => playerClock.now());
  const [delivery, setDelivery] = useState<Delivery>({ waiting: 0, sent: 0 });
  const onAttemptRef = useRef(onAttempt);
  useLayoutEffect(() => {
    onAttemptRef.current = onAttempt;
  });
  const { attemptId, quizId } = initial;

  // The end dialog's chunk (QuizPlayerPage, lazy) is fetched now, while there is a connection (DEVCR MINOR-3).
  useEffect(() => {
    void import('./EndingDialog').catch(() => undefined);
  }, []);

  // The time line follows the time (ASM-010): a re-render per tick, until the end is shown.
  useEffect(() => {
    if (!countdown.hasLimit) return;
    const id = setInterval(() => {
      const at = playerClock.now();
      setNow(at);
      if (countdown.left(at) === 0) clearInterval(id);
    }, TICK_MS);
    return () => clearInterval(id);
  }, [countdown]);

  useEffect(() => {
    let cancelled = false;
    let lastCheck = Number.NEGATIVE_INFINITY;
    /** The server has said what it holds at least once: from then on the status shows only what it said (MAJOR-1). */
    let compared = false;
    /** The attempt is closed: the page takes over (lost answers, the end dialog or the result). */
    const closed = (attempt: Attempt) => {
      if (!cancelled) onAttemptRef.current(attempt);
    };
    /** The server's count of answered questions and its time (after a delivery, or back in the tab). */
    const refresh = async () => {
      lastCheck = playerClock.now();
      const state = await getQuizAttemptState({ quizId });
      if (cancelled) return;
      if (state.running?.attemptId === attemptId) {
        countdown.sync(state.running, playerClock.now());
        setRunning(state.running);
        setNow(playerClock.now());
        return;
      }
      const attempt = await getQuizAttempt(attemptId);
      if (attempt.state !== 'in-progress') closed(attempt);
    };
    /** One pass over the local records of this attempt: send what the server lacks. */
    const deliver = async () => {
      if (!store || !userId) return;
      const records = (await loadForQuiz(store, userId, quizId, Date.now())).filter((r) => r.attemptId === attemptId);
      if (cancelled || records.length === 0) return;
      const entries = mergeEntries(records);
      // Until the server first says what it holds, every local answer counts as waiting. Later passes keep the last
      // known state (the records stay until "Pokračovat", so they still hold answers that are on the server).
      if (!compared) setDelivery((d) => ({ ...d, waiting: Object.keys(entries).length }));
      const attempt = await getQuizAttempt(attemptId);
      if (cancelled) return;
      if (attempt.state !== 'in-progress') return closed(attempt);
      countdown.sync(attempt, playerClock.now());
      const pending = Object.entries(toReplay(entries, attempt.savedAnswers));
      compared = true;
      setDelivery((d) => ({ ...d, waiting: pending.length }));
      let delivered = 0;
      for (const [questionId, q] of pending) {
        try {
          const saved = await saveAttemptAnswer(attemptId, questionId, { clientSeq: q.seq, answer: q.answer });
          if (cancelled) return;
          countdown.sync(saved, playerClock.now());
          // The server keeps only a higher clientSeq (ASM-054): a lower one back means it still lacks this answer, a
          // higher one that another tab's newer answer is there (not waiting, but not this one sent – MINOR-1).
          if (saved.savedSeq < q.seq) continue;
          delivered += 1;
          const sent = saved.savedSeq === q.seq ? 1 : 0;
          setDelivery((d) => ({ waiting: Math.max(0, d.waiting - 1), sent: d.sent + sent }));
        } catch (error) {
          if (cancelled) return;
          if (isApiError(error) && error.status === 409) return closed(await getQuizAttempt(attemptId));
          // No connection or the service briefly down: the next `online` (or "Pokračovat") tries again. A refused
          // answer (422) stays waiting: the player shows the refusal when the student continues.
          if (isTransient(error)) break;
        }
      }
      if (delivered > 0) await refresh();
    };
    /** Passes never overlap: an `online` during one runs another right after it. */
    let active: Promise<void> | null = null;
    let again = false;
    const run = () => {
      if (active) {
        again = true;
        return;
      }
      active = (async () => {
        do {
          again = false;
          // A failed read or store is not an error of the screen: the answers stay where they are.
          await deliver().catch(() => undefined);
        } while (again && !cancelled);
        active = null;
      })();
    };
    const onVisible = () => {
      if (cancelled || document.visibilityState !== 'visible') return;
      if (playerClock.now() - lastCheck < RESYNC_MIN_MS) return;
      // Timers were throttled while hidden or asleep: ask the server how much is left.
      void refresh().catch(() => undefined);
    };
    run();
    window.addEventListener('online', run);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      cancelled = true;
      window.removeEventListener('online', run);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [store, userId, quizId, attemptId, countdown]);

  const left = countdown.left(now);
  const timeUp = left !== null && left <= 0;
  const leftText = left === null || timeUp ? null : remainingText(left);
  return (
    <Page title={title}>
      <section className={styles.card} aria-labelledby="resume-title">
        <h2 id="resume-title" className={styles.h2}>
          {t('player.resume.title')}
        </h2>
        <p className={styles.text}>
          {t('player.resume.text', { answered: running.answeredCount, total: running.questionCount })}
        </p>
        {leftText ? (
          <p className={styles.text}>
            {leftText.kind === 'minutes'
              ? t('player.resume.time', { minutes: leftText.minutes })
              : t('player.resume.timeUnderMinute')}
          </p>
        ) : null}
        {/* One polite region, present from the start: the end of the time and the delivery are announced. */}
        <div role="status">
          {timeUp ? <p className={styles.text}>{t('player.resume.timeUp')}</p> : null}
          {delivery.waiting > 0 ? (
            <p className={styles.text}>{t('player.resume.waiting', { count: delivery.waiting })}</p>
          ) : delivery.sent > 0 ? (
            <p className={styles.text}>{t('player.resume.sent', { count: delivery.sent })}</p>
          ) : null}
        </div>
        <div className={styles.actionsRow}>
          <Button variant="accent" isDisabled={busy} onPress={onContinue}>
            {t('player.resume.continue')}
          </Button>
          <Link className={styles.linkButtonSecondary} to=".." relative="path">
            {t('common.backToQuiz')}
          </Link>
        </div>
      </section>
    </Page>
  );
}
