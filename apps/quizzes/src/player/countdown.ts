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
/** The client submits with a margin: when 1 s or less is left by its own count (ASM-015). */
export const AUTO_SUBMIT_AT_SECONDS = 1;

/** What the time bar shows: whole minutes rounded up, or "less than a minute" at 60 s and below (ASM-010). */
export type RemainingText = { kind: 'minutes'; minutes: number } | { kind: 'underMinute' };

export function remainingText(seconds: number): RemainingText {
  if (seconds <= WARN_AT_SECONDS) return { kind: 'underMinute' };
  return { kind: 'minutes', minutes: Math.ceil(seconds / 60) };
}

/**
 * Counts down from what the server says is left. `sync` re-anchors on every response that carries a timing (start,
 * read, each save); `left(now)` is never negative. Without a limit there is nothing to count (`left` = null).
 */
export class Countdown {
  private anchor: { seconds: number; at: number } | null;
  private warned = false;
  private expired = false;

  constructor(timing: ServerTiming, now: number) {
    this.anchor = timing.remainingSeconds === null ? null : { seconds: timing.remainingSeconds, at: now };
  }

  /**
   * A newer server timing. The time left can only shrink: a response that arrives late (slow network, a retried save)
   * says more than is left by now, so the count keeps the smaller of the two (DEVCR NIT-1) – the client may submit a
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
