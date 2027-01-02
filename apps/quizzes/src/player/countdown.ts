// The attempt's countdown (R44, ASM-009…ASM-015): the server says how much is left (`remainingSeconds`), the page counts
// down from that on a monotonic clock (`performance.now`, never the wall clock the student can move), and every server
// response with a timing re-anchors it. Pure: the clock is a parameter, so the rules are tested without timers.

/** Server timing as the API returns it (`AttemptTiming`). `null` remaining = the quiz has no time limit (ASM-012). */
export interface ServerTiming {
  remainingSeconds: number | null;
}

/** The page's monotonic clock in ms (`performance.now`); an object so a test can drive the time of the attempt alone. */
export const playerClock = { now: (): number => performance.now() };

/** When to warn: one minute before the end, once (ASM-011). */
export const WARN_AT_SECONDS = 60;
/** ASM-098: the earlier notice, for a limit longer than this. */
export const EARLY_WARN_AT_SECONDS = 300;
/** The client submits with a margin: when 1 s or less is left by its own count (ASM-015). */
export const AUTO_SUBMIT_AT_SECONDS = 1;

/**
 * The seconds the timer shows: a started second counts as a whole one, so "0:00" only when nothing is left, and the
 * full time shows as it is at the start ("5:00", not "4:59"). ASM-010.
 */
export function shownSeconds(left: number): number {
  return Math.max(0, Math.ceil(left));
}

export interface ClockParts {
  hours: number;
  minutes: number;
  seconds: number;
}

export function clockParts(seconds: number): ClockParts {
  const whole = Math.max(0, Math.floor(seconds));
  return { hours: Math.floor(whole / 3600), minutes: Math.floor((whole % 3600) / 60), seconds: whole % 60 };
}

const two = (n: number) => String(n).padStart(2, '0');

/** "m:ss" below an hour ("4:07", "0:05"), "h:mm:ss" from an hour ("1:00:00"). ASM-010. */
export function formatClock(seconds: number): string {
  const { hours, minutes, seconds: s } = clockParts(seconds);
  return hours > 0 ? `${hours}:${two(minutes)}:${two(s)}` : `${minutes}:${two(s)}`;
}

/**
 * Ms until the shown second changes: when `left` drops to the next whole second. Timers never fire early, so each tick
 * lands in a new second whatever the phase – none skipped (0:59 → 0:57), none shown late. A tick that comes a hair too
 * early by the clock's rounding finds the same second and plans the next one a fraction of a ms later.
 */
export function nextTickDelay(left: number): number {
  return (left - (Math.ceil(left) - 1)) * 1000;
}

/**
 * Counts down from what the server says is left. `sync` re-anchors on every response that carries a timing (start,
 * read, each save); `left(now)` is never negative. Without a limit there is nothing to count (`left` = null).
 */
export class Countdown {
  private anchor: { seconds: number; at: number } | null;
  private warned = false;
  private warnedEarly = false;
  private expired = false;

  constructor(timing: ServerTiming, now: number) {
    this.anchor = timing.remainingSeconds === null ? null : { seconds: timing.remainingSeconds, at: now };
  }

  /**
   * A newer server timing. The time left can only shrink: a response that arrives late (slow network, a retried save)
   * says more than is left by now, so the count keeps the smaller of the two – the client may submit a
   * little early, never after the server's deadline. Never brings a passed expiry back (ASM-013).
   */
  sync(timing: ServerTiming, now: number): void {
    if (timing.remainingSeconds === null) {
      this.anchor = null;
      return;
    }
    const local = this.left(now);
    this.anchor = {
      seconds: local === null ? timing.remainingSeconds : Math.min(local, timing.remainingSeconds),
      at: now,
    };
  }

  get hasLimit(): boolean {
    return this.anchor !== null;
  }

  left(now: number): number | null {
    if (!this.anchor) return null;
    return Math.max(0, this.anchor.seconds - (now - this.anchor.at) / 1000);
  }

  /**
   * True exactly once: the first time the count is at five minutes or less and more than the last minute (ASM-098).
   * `limitMinutes` = the attempt's limit: one of five minutes or less has no earlier notice.
   */
  takeEarlyWarning(now: number, limitMinutes: number): boolean {
    const left = this.left(now);
    if (left === null || this.warnedEarly || limitMinutes * 60 <= EARLY_WARN_AT_SECONDS) return false;
    if (left > EARLY_WARN_AT_SECONDS || left <= WARN_AT_SECONDS) return false;
    this.warnedEarly = true;
    return true;
  }

  /** True exactly once: the first time the count is at a minute or less (ASM-011). */
  takeWarning(now: number): boolean {
    const left = this.left(now);
    if (left === null || this.warned || left > WARN_AT_SECONDS) return false;
    this.warned = true;
    return true;
  }

  /** True exactly once: the first time the count reaches the submit margin (ASM-013, ASM-015). */
  takeExpiry(now: number): boolean {
    const left = this.left(now);
    if (left === null || this.expired || left > AUTO_SUBMIT_AT_SECONDS) return false;
    this.expired = true;
    return true;
  }
}
