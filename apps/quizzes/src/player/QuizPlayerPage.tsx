// The attempt page `/:quizId/pokus` (#89, R44, R48): finds the student's running attempt first – after a closed window
// it asks "Pokračovat v kvízu? 4 z 8 otázek" and reads the attempt (getQuizAttempt), never a repeated start, because a
// quiz whose publishing was cancelled or that was deleted answers the start with 404 while its running attempt goes on
// (ASM-058) – and otherwise starts one (POST /attempts, idempotent on the server, ASM-004). Then the player.
// R65: answers of this quiz still in the local queue (localQueue.ts) go back to the player of a running attempt; for an
// attempt that closed meanwhile the page says which of them were not counted (ASM-063) instead of starting a new one.
import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useAuth } from '@mish/auth';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import type { RemotePageProps } from '@mish/mf-config/contract';
import {
  getQuizAttempt,
  getQuizAttemptState,
  startQuizAttempt,
  type Attempt,
  type AttemptSummary,
} from '@mish/api-client/assessment';
import { AttemptView, reasonOf } from './AttemptView';
import type { LostReason } from './EndingDialog';
import { remainingText } from './countdown';
import { useProblemText } from './problem';
import {
  AttemptQueue,
  entriesList,
  loadForQuiz,
  notCounted,
  queueBackend,
  type QueueRecord,
  type QueueStore,
  type QueuedAnswers,
} from './localQueue';
import styles from './Player.module.css';

type Phase =
  | { kind: 'loading' }
  | { kind: 'resume'; running: AttemptSummary }
  | { kind: 'playing'; attempt: Attempt; queue: AttemptQueue | null; queued: QueuedAnswers | undefined }
  | { kind: 'lost'; numbers: number[]; resultId: string | undefined; reason: LostReason }
  | { kind: 'error'; error: unknown };

/** Question numbers of the given question ids, in the attempt's order. */
export const questionNumbers = (attempt: Pick<Attempt, 'questions'>, questionIds: readonly string[]) =>
  attempt.questions.filter((q) => questionIds.includes(q.questionId)).map((q) => q.number);

/**
 * ASM-063: the local record of an attempt that is closed now – the numbers of its answers the server does not hold.
 * The record is deleted once that is known (read failed: kept, the next visit asks again).
 */
async function lostOf(store: QueueStore, record: QueueRecord, closed?: Attempt): Promise<Phase | null> {
  const attempt = closed ?? (await getQuizAttempt(record.attemptId));
  if (attempt.state === 'in-progress') return null;
  const lost = notCounted(entriesList(record.entries), attempt.savedAnswers);
  await store.delete(record.key).catch(() => undefined);
  return lost.length === 0
    ? null
    : {
        kind: 'lost',
        numbers: questionNumbers(attempt, lost),
        resultId: attempt.resultId ?? undefined,
        reason: reasonOf(attempt.state),
      };
}

/** From `/:quizId/pokus` to a result of the remote (`vysledky/:resultId`), relative to the current URL. */
export const resultPath = (resultId: string) => `../../vysledky/${encodeURIComponent(resultId)}`;

export function QuizPlayerPage({ Page }: { Page: ComponentType<RemotePageProps> }) {
  const { quizId = '' } = useParams();
  const { t } = useTranslation('quiz-player');
  const problemText = useProblemText();
  const navigate = useNavigate();
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const userId = useAuth().user?.id;
  const [store] = useState(() => queueBackend.open());
  /** This user's local records of this quiz (read once at the start). */
  const recordsRef = useRef<QueueRecord[]>([]);

  const play = useCallback(
    async (attempt: Attempt) => {
      const record = recordsRef.current.find((r) => r.attemptId === attempt.attemptId);
      if (attempt.state !== 'in-progress') {
        // Closed while the answers waited in this browser: say which were not counted (ASM-063) before the result.
        const lost = store && record ? await lostOf(store, record, attempt).catch(() => null) : null;
        if (lost) return setPhase(lost);
        // A closed attempt (submitted, or closed by the server on this read) has its result (ASM-048).
        if (attempt.resultId) void navigate(resultPath(attempt.resultId), { relative: 'path', replace: true });
        return;
      }
      let queue: AttemptQueue | null = null;
      if (store && userId) {
        queue = new AttemptQueue(store, {
          userId,
          attemptId: attempt.attemptId,
          quizId: attempt.quizId,
          deadline: attempt.deadline,
          skewMs: 0,
        });
        queue.setTiming(attempt.deadline, attempt.serverNow);
      }
      setPhase({ kind: 'playing', attempt, queue, queued: record?.entries });
    },
    [navigate, store, userId],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const state = await getQuizAttemptState({ quizId });
        if (cancelled) return;
        const records = store && userId ? await loadForQuiz(store, userId, quizId, Date.now()).catch(() => []) : [];
        recordsRef.current = records;
        // Records of attempts that are not the running one closed meanwhile (ASM-063, newest first).
        for (const record of records.filter((r) => r.attemptId !== state.running?.attemptId)) {
          const lost = store ? await lostOf(store, record).catch(() => null) : null;
          if (cancelled) return;
          if (lost) return setPhase(lost);
        }
        if (cancelled) return;
        if (state.running) {
          setPhase({ kind: 'resume', running: state.running });
          return;
        }
        const attempt = await startQuizAttempt({ quizId });
        if (!cancelled) await play(attempt);
      } catch (error) {
        if (!cancelled) setPhase({ kind: 'error', error });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [quizId, play, store, userId]);

  const resume = async (attemptId: string) => {
    setBusy(true);
    try {
      await play(await getQuizAttempt(attemptId));
    } catch (error) {
      setPhase({ kind: 'error', error });
    } finally {
      setBusy(false);
    }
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
    case 'error':
      return (
        <Page title={title}>
          <Notification tone="danger" title={t('player.loadFailed')}>
            {problemText(phase.error)}
          </Notification>
          <div className={styles.actionsRow}>
            <Link className={styles.linkButton} to=".." relative="path">
              {t('common.backToQuiz')}
            </Link>
            <Link className={styles.linkButtonSecondary} to="../.." relative="path">
              {t('common.toList')}
            </Link>
          </div>
        </Page>
      );
    case 'resume': {
      const { running } = phase;
      const left = running.remainingSeconds === null ? null : remainingText(running.remainingSeconds);
      return (
        <Page title={title}>
          <section className={styles.card} aria-labelledby="resume-title">
            <h2 id="resume-title" className={styles.h2}>
              {t('player.resume.title')}
            </h2>
            <p className={styles.text}>
              {t('player.resume.text', { answered: running.answeredCount, total: running.questionCount })}
            </p>
            {left ? (
              <p className={styles.text}>
                {left.kind === 'minutes'
                  ? t('player.resume.time', { minutes: left.minutes })
                  : t('player.resume.timeUnderMinute')}
              </p>
            ) : null}
            <div className={styles.actionsRow}>
              <Button variant="accent" isDisabled={busy} onPress={() => void resume(running.attemptId)}>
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
    case 'lost':
      return (
        <Page title={title}>
          <section className={styles.card} data-tone="warning" aria-labelledby="lost-title">
            <h2 id="lost-title" className={styles.h2}>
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
                <Link className={styles.linkButton} to={resultPath(phase.resultId)} relative="path">
                  {t('player.lost.show')}
                </Link>
              ) : null}
              <Link className={styles.linkButtonSecondary} to=".." relative="path">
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
          onResult={(resultId) => void navigate(resultPath(resultId), { relative: 'path' })}
        />
      );
  }
}
