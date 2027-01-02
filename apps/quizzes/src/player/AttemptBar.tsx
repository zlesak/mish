// The bar of a running attempt: the quiz name with the progress, the steps, the time and the progress track.
import type { ReactNode } from 'react';
import { useTranslation } from '@mish/i18n';
import type { Countdown } from './countdown';
import { QuizTimer } from './TimeLeft';
import styles from './Player.module.css';

export function AttemptBar({
  heading,
  answered,
  total,
  countdown,
  lowWindow,
  saveState,
  mark,
  children,
}: {
  /** The page's h1. */
  heading: ReactNode;
  answered: number;
  total: number;
  countdown: Countdown;
  /** #999: the time stands in the foot instead. */
  lowWindow: boolean;
  /** A trial says under the name that nothing is kept; not a span, which a narrow window hides. */
  mark?: ReactNode;
  /** #999: the state of saving, when it stands by the time. */
  saveState: ReactNode;
  /** The steps (AttemptSteps.tsx). */
  children: ReactNode;
}) {
  const { t } = useTranslation('quiz-player');
  return (
    <>
      <div className={`${styles.barName} ${styles.attemptName}`} data-attempt="">
        {heading}
        <span className={styles.progressText}>{t('player.progress', { answered, total })}</span>
        {mark}
      </div>
      {children}
      <div className={`${styles.barActions} ${styles.attemptActions}`}>
        {lowWindow ? null : <QuizTimer countdown={countdown} />}
        {saveState}
      </div>
      <div
        className={styles.barTrack}
        role="progressbar"
        aria-label={t('player.progressLabel')}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={answered}
        aria-valuetext={t('player.progress', { answered, total })}
      >
        <div className={styles.fill} style={{ inlineSize: `${Math.round((answered / total) * 100)}%` }} />
      </div>
    </>
  );
}
