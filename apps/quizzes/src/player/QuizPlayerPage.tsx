// The attempt page `/:quizId/pokus` (#89, R44, R48): finds the student's running attempt first – after a closed window
// it asks "Pokračovat v kvízu? 4 z 8 otázek" and reads the attempt (getQuizAttempt), never a repeated start, because a
// quiz whose publishing was cancelled or that was deleted answers the start with 404 while its running attempt goes on
// (ASM-058) – and otherwise starts one (POST /attempts, idempotent on the server, ASM-004). Then the player.
import { useCallback, useEffect, useState, type ComponentType } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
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
import { AttemptView } from './AttemptView';
import { remainingText } from './countdown';
import { useProblemText } from './problem';
import styles from './Player.module.css';

type Phase =
  | { kind: 'loading' }
  | { kind: 'resume'; running: AttemptSummary }
  | { kind: 'playing'; attempt: Attempt }
  | { kind: 'error'; error: unknown };

/** From `/:quizId/pokus` to a result of the remote (`vysledky/:resultId`), relative to the current URL. */
export const resultPath = (resultId: string) => `../../vysledky/${encodeURIComponent(resultId)}`;

export function QuizPlayerPage({ Page }: { Page: ComponentType<RemotePageProps> }) {
  const { quizId = '' } = useParams();
  const { t } = useTranslation('quiz-player');
  const problemText = useProblemText();
  const navigate = useNavigate();
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);

  const play = useCallback(
    (attempt: Attempt) => {
      // A closed attempt (submitted, or closed by the server on this read) has its result (ASM-048).
      if (attempt.state !== 'in-progress' && attempt.resultId) {
        void navigate(resultPath(attempt.resultId), { relative: 'path', replace: true });
        return;
      }
      setPhase({ kind: 'playing', attempt });
    },
    [navigate],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const state = await getQuizAttemptState({ quizId });
        if (cancelled) return;
        if (state.running) {
          setPhase({ kind: 'resume', running: state.running });
          return;
        }
        const attempt = await startQuizAttempt({ quizId });
        if (!cancelled) play(attempt);
      } catch (error) {
        if (!cancelled) setPhase({ kind: 'error', error });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [quizId, play]);

  const resume = async (attemptId: string) => {
    setBusy(true);
    try {
      play(await getQuizAttempt(attemptId));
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
    case 'playing':
      return (
        <AttemptView
          key={phase.attempt.attemptId}
          Page={Page}
          attempt={phase.attempt}
          onResult={(resultId) => void navigate(resultPath(resultId), { relative: 'path' })}
        />
      );
  }
}
