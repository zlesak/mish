// #1058: the time left of a running attempt on the quiz's page, in the words of the player's "Pokračovat v kvízu?".
// Its own chunk: the player's timer, its styles and its texts load only when an attempt with a limit is running.
import { useEffect, useState } from 'react';
import { useTranslation } from '@mish/i18n';
import { Countdown, playerClock } from '../player/countdown';
import { TimeLeftText, useSecondsLeft } from '../player/TimeLeft';
import styles from './Detail.module.css';

export default function RunningTime({ remainingSeconds }: { remainingSeconds: number }) {
  const { t } = useTranslation('quiz-player');
  const [countdown] = useState(() => new Countdown({ remainingSeconds }, playerClock.now()));
  // A later read of the attempts re-anchors the count; it only ever shortens it.
  useEffect(() => countdown.sync({ remainingSeconds }, playerClock.now()), [countdown, remainingSeconds]);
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
