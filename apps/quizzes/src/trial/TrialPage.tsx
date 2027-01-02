// `/:quizId/trial` (QZ-080…, ASM-090…): a teacher or an admin goes through the quiz as a student sees it and gets it
// scored. The student's player and result, over an attempt that is held in the page and nowhere else.
import { useEffect, useRef, useState, type ComponentType } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError, isApiError } from '@mish/api-client';
import { startQuizTrial, type Attempt, type QuizTrial, type QuizTrialResult } from '@mish/api-client/assessment';
import { useTranslation } from '@mish/i18n';
import type { RemotePageProps } from '@mish/mf-config/contract';
import { failureKind, StatePage } from '@mish/remote-kit/state-page';
import { UnavailablePage } from '@mish/remote-kit/unavailable-page';
import { Button, linkButtonClass } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { AttemptView } from '../player/AttemptView';
import { useProblemText } from '../player/problem';
import type { AttemptSource } from '../player/source';
import { ResultScreen } from '../result/ResultScreen';
import { NotStartable } from './NotStartable';
import { createTrial, type TrialEnd } from './trialSource';
import styles from '../player/Player.module.css';

type Phase =
  | { kind: 'loading' }
  | { kind: 'error'; error: unknown }
  | { kind: 'empty'; trial: QuizTrial }
  | { kind: 'playing'; trial: QuizTrial; attempt: Attempt; source: AttemptSource }
  | { kind: 'result'; trial: QuizTrial; result: QuizTrialResult }
  | { kind: TrialEnd; trial: QuizTrial };

export function TrialPage({ Page }: { Page: ComponentType<RemotePageProps> }) {
  const { quizId = '' } = useParams();
  const [round, setRound] = useState(0);
  return <Trial key={`${quizId}:${round}`} Page={Page} quizId={quizId} onAgain={() => setRound((n) => n + 1)} />;
}

function Trial({
  Page,
  quizId,
  onAgain,
}: {
  Page: ComponentType<RemotePageProps>;
  quizId: string;
  onAgain: () => void;
}) {
  const { t } = useTranslation('quiz-player');
  const problemText = useProblemText();
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const scoredRef = useRef<QuizTrialResult>(null);
  useEffect(() => {
    let cancelled = false;
    startQuizTrial({ quizId }).then(
      (trial) => {
        if (cancelled) return;
        if (trial.questions.length === 0) return setPhase({ kind: 'empty', trial });
        const said = {
          mark: <TrialMark />,
          notice: (
            <>
              {trial.startable ? null : <NotStartable />}
              {trial.scored ? null : <Unscored />}
              {trial.leftOut.length > 0 ? <LeftOut numbers={trial.leftOut} /> : null}
            </>
          ),
        };
        const { attempt, source } = createTrial(trial, said, {
          onScored: (result) => (scoredRef.current = result),
          onEnded: (kind) => setPhase({ kind, trial }),
        });
        setPhase({ kind: 'playing', trial, attempt, source });
      },
      (error: unknown) => {
        if (!cancelled) setPhase({ kind: 'error', error });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [quizId]);

  // What comes at the hand-in takes the place of the button that was pressed: the keyboard goes to its first heading.
  useEffect(() => {
    if (phase.kind !== 'playing') document.getElementById('quiz-step')?.focus();
  }, [phase]);

  const back = (
    <Link className={linkButtonClass('secondary')} to=".." relative="path">
      {t('common.backToQuiz')}
    </Link>
  );
  const again = <Button onPress={onAgain}>{t('trial.again')}</Button>;
  const title = t('trial.title');

  switch (phase.kind) {
    case 'loading':
      return (
        <Page title={title}>
          <Skeleton label={t('player.loading')} rows={4} />
        </Page>
      );
    case 'error': {
      if (isApiError(phase.error) && [400, 403, 404, 410].includes(phase.error.status))
        return (
          <UnavailablePage
            Page={Page}
            error={phase.error}
            focusHeading
            classes={{ primary: linkButtonClass('primary'), secondary: linkButtonClass('secondary') }}
            back={[{ to: '/quizzes', label: t('common.toList') }]}
          />
        );
      return (
        <StatePage
          Page={Page}
          kind={failureKind(phase.error)}
          title={title}
          text={problemText(phase.error)}
          alert
          actions={
            <>
              <Button onPress={onAgain}>{t('common.retry')}</Button>
              {back}
            </>
          }
          error={phase.error}
        />
      );
    }
    case 'empty':
    case 'changed':
    case 'unscored':
    case 'gone':
    case 'broken': {
      const said = {
        empty: t('trial.empty'),
        changed: t('trial.changed'),
        unscored: t('trial.unscored'),
        gone: t('trial.gone'),
        // The words a real start answers with.
        broken: problemText(new ApiError({ type: 'about:blank', title: '', status: 422, code: 'QUIZ_NEEDS_REPAIR' })),
      };
      return (
        <Page title={t('trial.named', { name: phase.trial.quizName })}>
          <section className={styles.card} data-tone="warning">
            <TrialMark />
            <h2 id="quiz-step" tabIndex={-1} className={styles.prompt}>
              {said[phase.kind]}
            </h2>
            <div className={styles.actionsRow}>
              {phase.kind === 'gone' ? (
                <Link className={linkButtonClass('primary')} to="/quizzes">
                  {t('common.toList')}
                </Link>
              ) : (
                back
              )}
              {phase.kind === 'empty' || phase.kind === 'gone' ? null : again}
            </div>
          </section>
        </Page>
      );
    }
    case 'playing':
      return (
        <AttemptView
          Page={Page}
          attempt={phase.attempt}
          title={t('trial.named', { name: phase.trial.quizName })}
          source={phase.source}
          onResult={() => {
            const result = scoredRef.current;
            if (result) setPhase({ kind: 'result', trial: phase.trial, result });
          }}
          onLeft={() => undefined}
        />
      );
    case 'result': {
      const { trial, result } = phase;
      return (
        <ResultScreen
          Page={Page}
          title={t('trial.named', { name: trial.quizName })}
          resultKey="trial"
          result={{ ...result, showsCorrectAnswers: true, chapterId: trial.chapterId, chapterName: trial.chapterName }}
          note={<TrialMark />}
          notes={
            <>
              {trial.startable ? null : <NotStartable />}
              {trial.leftOut.length > 0 ? <LeftOut numbers={trial.leftOut} /> : null}
              {!result.studentsSeeAnswers ? <p className={styles.hint}>{t('trial.hiddenFromStudents')}</p> : null}
            </>
          }
          actions={
            <>
              {back}
              {again}
            </>
          }
        />
      );
    }
  }
}

function TrialMark() {
  const { t } = useTranslation('quiz-player');
  return <p className={styles.trialMark}>{t('trial.mark')}</p>;
}

/** ASM-091: said above the questions from the start. */
function Unscored() {
  const { t } = useTranslation('quiz-player');
  return <Notification tone="info" live="off" title={t('trial.unscored')} />;
}

/** QZ-081: the questions of the quiz the trial does not ask. */
function LeftOut({ numbers }: { numbers: readonly number[] }) {
  const { t } = useTranslation('quiz-player');
  return (
    <Notification tone="info" live="off" title={t('trial.leftOutTitle')}>
      {t('trial.leftOut', { count: numbers.length, numbers: numbers.join(', ') })}
    </Notification>
  );
}
