// The time left with seconds (#450, ASM-010): "Zbývá 4:07" to the eye, "Zbývá 4 minuty 7 sekund" to screen readers
// (digits with a colon would be read as a time of day). The second ticks here, in a small component, so the runner
// around it does not re-render every second; the countdown itself (the server's time, ASM-009) is unchanged.
import { useEffect, useReducer, type ReactNode } from 'react';
import { useTranslation } from '@mish/i18n';
import {
  clockParts,
  formatClock,
  nextTickDelay,
  playerClock,
  shownSeconds,
  WARN_AT_SECONDS,
  type Countdown,
} from './countdown';
import styles from './Player.module.css';

/**
 * Whole seconds left by the countdown (`null` without a limit), re-read just after each second changes. Every render
 * reads the clock again and re-plans the next tick, so a re-anchored count (a server timing) shows at once.
 */
export function useSecondsLeft(countdown: Countdown): number | null {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const left = countdown.left(playerClock.now());
  useEffect(() => {
    if (left === null || left <= 0) return;
    const id = setTimeout(tick, nextTickDelay(left));
    return () => clearTimeout(id);
  });
  return left === null ? null : shownSeconds(left);
}

/** The time in words with the language's plural forms, zero parts left out ("1 hodina 5 sekund"; "0 sekund" at 0). */
export function useTimeWords(): (seconds: number) => string {
  const { t } = useTranslation('quiz-player');
  return (total) => {
    const { hours, minutes, seconds } = clockParts(total);
    const parts = [
      hours > 0 ? t('player.timer.hours', { count: hours }) : null,
      minutes > 0 ? t('player.timer.minutes', { count: minutes }) : null,
      seconds > 0 || (hours === 0 && minutes === 0) ? t('player.timer.seconds', { count: seconds }) : null,
    ];
    return parts.filter((p) => p !== null).join(' ');
  };
}

/** The same sentence twice: with the digits for the eye, with words for screen readers. */
export function TimeLeftText({
  seconds,
  text,
  sign = null,
}: {
  seconds: number;
  text: (time: string) => string;
  /** Shown before the digits, hidden from screen readers like them. */
  sign?: ReactNode;
}) {
  const words = useTimeWords();
  return (
    <>
      <span aria-hidden="true">
        {sign}
        {text(formatClock(seconds))}
      </span>
      <span className={styles.visuallyHidden}>{text(words(seconds))}</span>
    </>
  );
}

/**
 * The attempt's timer. `aria-live="off"`: never announced by itself – the one announced event is the warning a minute
 * before the end (ASM-011, in the runner). The last minute is emphasised by a warning sign and a stronger border as
 * well as the colour.
 */
export function QuizTimer({ countdown }: { countdown: Countdown }) {
  const { t } = useTranslation('quiz-player');
  const seconds = useSecondsLeft(countdown);
  if (seconds === null) return null;
  const warn = seconds <= WARN_AT_SECONDS;
  return (
    <div
      className={styles.timer}
      data-warn={warn || undefined}
      role="timer"
      aria-live="off"
      aria-label={t('player.timer.label')}
    >
      <TimeLeftText
        seconds={seconds}
        text={(time) => t('player.timer.text', { time })}
        sign={warn ? <WarningSign /> : null}
      />
    </div>
  );
}

const WarningSign = () => (
  <svg className={styles.timerSign} viewBox="0 0 16 16" focusable="false">
    <path d="M8 1.5 15 14H1z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    <path d="M8 6v3.5M8 11.25v.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);
