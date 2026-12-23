// The attempt page opened without a press on "Spustit kvíz" and with no running attempt (#714): what a start means, in
// the words of the detail, a button to start and the way to the detail. Nothing is started by showing it.
import type { ComponentType } from 'react';
import { Link } from 'react-router';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import type { RemotePageProps } from '@mish/mf-config/contract';
import type { QuickQuiz } from '@mish/api-client/quizzes';
import styles from './Player.module.css';

export function StartView({
  Page,
  quiz,
  used,
  busy,
  onStart,
}: {
  Page: ComponentType<RemotePageProps>;
  quiz: QuickQuiz;
  /** The reader's attempts at the quiz so far. */
  used: number;
  busy: boolean;
  onStart: () => void;
}) {
  const { t } = useTranslation('quizzes');
  const max = quiz.maxAttempts ?? null;
  const limitReached = max !== null && used >= max;
  return (
    <Page title={quiz.name?.trim() || t('common.unnamed')}>
      <section className={styles.card} aria-labelledby="start-title">
        <h2 id="start-title" className={styles.h2}>
          {t('detail.about')}
        </h2>
        <dl className={styles.params}>
          <div>
            <dt>{t('detail.params.timeLimit')}</dt>
            <dd>
              {quiz.timeLimit > 0
                ? t('detail.params.timeLimitValue', { minutes: quiz.timeLimit })
                : t('detail.params.noLimit')}
            </dd>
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
        {limitReached ? (
          <p className={styles.text}>{t('detail.start.limitReached')}</p>
        ) : quiz.state === 'published' && quiz.timeLimit > 0 ? (
          <p className={styles.text}>{t('detail.start.hint', { minutes: quiz.timeLimit })}</p>
        ) : null}
        <div className={styles.actionsRow}>
          {!limitReached && quiz.state === 'published' ? (
            <Button variant="accent" isDisabled={busy} onPress={onStart}>
              {t('detail.start.button')}
            </Button>
          ) : null}
          <Link className={styles.linkButtonSecondary} to=".." relative="path">
            {t('quiz-player:common.backToQuiz')}
          </Link>
        </div>
      </section>
    </Page>
  );
}
