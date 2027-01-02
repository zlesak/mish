// The attempt page opened without a press on "Spustit kvíz" and with no running attempt (#714): what a start means, in
// the words of the detail, a button to start and the way to the detail. Nothing is started by showing it.
import type { ComponentType } from 'react';
import { Link } from 'react-router';
import { useFormat, useTranslation } from '@mish/i18n';
import { Button, linkButtonClass } from '@mish/ui/button';
import { StatusBadge } from '@mish/ui/status-badge';
import type { RemotePageProps } from '@mish/mf-config/contract';
import type { ProblemFieldError, QuickQuiz } from '@mish/api-client/quizzes';
import { passPercentOf } from '@mish/quiz-core';
import type { QuizAttemptState } from '@mish/api-client/assessment';
import { closedByDate, DueNote } from '../common/DueNote';
import styles from './Player.module.css';

export function StartView({
  Page,
  quiz,
  attempts,
  busy,
  onStart,
}: {
  Page: ComponentType<RemotePageProps>;
  /** Staff get it with its findings (`issues`). */
  quiz: QuickQuiz & { issues?: readonly ProblemFieldError[] };
  /** The reader's attempts at the quiz so far, and her own time where she has one (QZ-095). */
  attempts: Pick<QuizAttemptState, 'attemptsUsed' | 'ownTimeLimit'>;
  busy: boolean;
  onStart: () => void;
}) {
  const { t } = useTranslation('quizzes');
  const format = useFormat();
  const max = quiz.maxAttempts ?? null;
  const used = attempts.attemptsUsed;
  const minutes = attempts.ownTimeLimit ?? quiz.timeLimit;
  const limitReached = max !== null && used >= max;
  const published = quiz.state === 'published';
  // R43: the server refuses a start of a quiz with findings.
  const needsRepair = published && (quiz.issues?.length ?? 0) > 0;
  const startable = published && !needsRepair && !limitReached && !closedByDate(quiz);
  return (
    <Page title={quiz.name?.trim() || t('common.unnamed')}>
      <section className={styles.card} aria-labelledby="start-title">
        <h2 id="start-title" className={styles.h2}>
          {t('detail.about')}
        </h2>
        <dl className={styles.params}>
          {published ? null : (
            <div>
              <dt>{t('detail.params.state')}</dt>
              <dd>
                <StatusBadge tone="neutral" label={t('detail.teacher.state.draft')} />
              </dd>
            </div>
          )}
          <TimeParam minutes={minutes} own={minutes !== quiz.timeLimit} />
          <div>
            <dt>{t('detail.params.pass')}</dt>
            <dd>{t('detail.params.passValue', { percent: format.percentage(passPercentOf(quiz.passPercent)) })}</dd>
          </div>
          <div>
            <dt>{t('detail.params.attempts')}</dt>
            <dd>
              {max === null
                ? `${t('detail.params.attemptsUnlimited')} · ${t('detail.params.attemptsUsedOnly', { used })}`
                : `${t('detail.params.attemptsMax', { max })} · ${t('detail.params.attemptsUsed', { used, max })}`}
            </dd>
          </div>
        </dl>
        <DueNote quiz={quiz} className={styles.text} />
        {limitReached ? <p className={styles.text}>{t('detail.start.limitReached')}</p> : null}
        {needsRepair ? <p className={styles.text}>{t('detail.teacher.repair.titlePublished')}</p> : null}
        {startable && minutes > 0 ? <p className={styles.text}>{t('detail.start.hint', { minutes })}</p> : null}
        <div className={styles.actionsRow}>
          {startable ? (
            <Button isDisabled={busy} onPress={onStart}>
              {t('detail.start.button')}
            </Button>
          ) : null}
          <Link className={linkButtonClass('secondary')} to=".." relative="path">
            {t('quiz-player:common.backToQuiz')}
          </Link>
        </div>
      </section>
    </Page>
  );
}

/** The limit of a new attempt; the reader's own (QZ-095) is said as her time, without a reason. */
function TimeParam({ minutes, own }: { minutes: number; own: boolean }) {
  const { t } = useTranslation('quizzes');
  return (
    <div>
      <dt>{own ? t('detail.params.ownTimeLimit') : t('detail.params.timeLimit')}</dt>
      <dd>{minutes > 0 ? t('detail.params.timeLimitValue', { minutes }) : t('detail.params.noLimit')}</dd>
    </div>
  );
}
