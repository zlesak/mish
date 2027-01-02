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
import { closedByDate, DueNote } from '../common/DueNote';
import styles from './Player.module.css';

export function StartView({
  Page,
  quiz,
  used,
  busy,
  onStart,
}: {
  Page: ComponentType<RemotePageProps>;
  /** Staff get it with its findings (`issues`). */
  quiz: QuickQuiz & { issues?: readonly ProblemFieldError[] };
  /** The reader's attempts at the quiz so far. */
  used: number;
  busy: boolean;
  onStart: () => void;
}) {
  const { t } = useTranslation('quizzes');
  const format = useFormat();
  const max = quiz.maxAttempts ?? null;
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
          <div>
            <dt>{t('detail.params.timeLimit')}</dt>
            <dd>
              {quiz.timeLimit > 0
                ? t('detail.params.timeLimitValue', { minutes: quiz.timeLimit })
                : t('detail.params.noLimit')}
            </dd>
          </div>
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
        {startable && quiz.timeLimit > 0 ? (
          <p className={styles.text}>{t('detail.start.hint', { minutes: quiz.timeLimit })}</p>
        ) : null}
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
