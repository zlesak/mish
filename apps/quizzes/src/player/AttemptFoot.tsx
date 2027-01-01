// The foot of the question: Previous / Next, and on the summary the hand-in. The numbers of the questions in the bar are
// in AttemptView.tsx.
import type { ReactNode } from 'react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import type { Countdown } from './countdown';
import { QuizTimer } from './TimeLeft';
import styles from './Player.module.css';

interface SubmitProps {
  sending: boolean;
  /** The attempt is over. */
  ended: boolean;
  /** A try to hand in failed. */
  failed: boolean;
  /** Questions without an answer. */
  missing: number;
  onSubmit: () => void;
}

export function StepButtons({
  step,
  total,
  lowWindow,
  countdown,
  saveState,
  onGo,
  ...submit
}: SubmitProps & {
  step: number;
  total: number;
  /** #999: arrows with their names, so the time fits between them in one row. */
  lowWindow: boolean;
  countdown: Countdown;
  /** Stands here in a low window only. */
  saveState: ReactNode;
  onGo: (index: number) => void;
}) {
  const { t } = useTranslation('quiz-player');
  const onSummary = step >= total;
  return (
    <div className={lowWindow ? `${styles.stepButtons} ${styles.lowSteps}` : styles.stepButtons}>
      {/* #999: in a low window arrows with their names, so the time fits between them in one row. */}
      <Button
        variant="secondary"
        isDisabled={step === 0}
        onPress={() => onGo(step - 1)}
        {...(lowWindow ? { 'aria-label': t('player.nav.previous'), className: styles.stepArrow } : {})}
      >
        {lowWindow ? '‹' : t('player.nav.previous')}
      </Button>
      {lowWindow ? (
        <div className={styles.footState}>
          <QuizTimer countdown={countdown} />
          {saveState}
        </div>
      ) : (
        <span className={styles.muted}>
          {onSummary ? t('player.nav.summaryShort') : t('player.nav.position', { n: step + 1, total })}
        </span>
      )}
      {/* A key: React Aria keeps the id a button was mounted with, and this place held "Next". */}
      {onSummary ? (
        <SubmitButton key="submit" {...submit} />
      ) : (
        <Button
          onPress={() => onGo(step + 1)}
          {...(lowWindow && step < total - 1
            ? { 'aria-label': t('player.nav.next'), className: styles.stepArrow }
            : {})}
        >
          {step === total - 1 ? t('player.nav.summaryShort') : lowWindow ? '›' : t('player.nav.next')}
        </Button>
      )}
    </div>
  );
}

function SubmitButton({ sending, ended, failed, missing, onSubmit }: SubmitProps) {
  const { t } = useTranslation('quiz-player');
  const label = () => {
    if (sending) return t('player.submit.sending');
    if (failed) return t('player.submit.again');
    return missing > 0 ? t('player.submit.confirm') : t('player.submit.button');
  };
  return (
    <Button id="quiz-submit" variant="accent" isDisabled={sending || ended} onPress={onSubmit}>
      {label()}
    </Button>
  );
}
