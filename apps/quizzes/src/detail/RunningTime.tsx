// #1058: the time left of a running attempt on the quiz's page, in the words of the player's "Pokračovat v kvízu?".
// Its own chunk: the player's timer, its styles and its texts load only when an attempt with a limit is running.
import { useMemo } from 'react';
import { useTranslation } from '@mish/i18n';
import { Countdown } from '../player/countdown';
import { TimeLeftText, useSecondsLeft } from '../player/TimeLeft';
import styles from './Detail.module.css';

export default function RunningTime({
  remainingSeconds,
  answeredAt,
}: {
  remainingSeconds: number;
  /** `playerClock.now()` when the answer with that time arrived: this chunk may load much later. */
  answeredAt: number;
}) {
  const { t } = useTranslation('quiz-player');
  // A newer answer starts the count again from what the server says then.
  const countdown = useMemo(() => new Countdown({ remainingSeconds }, answeredAt), [remainingSeconds, answeredAt]);
  const seconds = useSecondsLeft(countdown) ?? 0;
  return (
    <span className={styles.hint}>
      {seconds > 0 ? (
        <TimeLeftText seconds={seconds} text={(time) => t('player.resume.time', { time })} />
      ) : (
        t('player.resume.timeUp')
      )}
    </span>
  );
}
