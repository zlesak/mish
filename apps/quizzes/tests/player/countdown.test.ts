import { describe, expect, it } from 'vitest';
import { clockParts, Countdown, formatClock, nextTickDelay, shownSeconds } from '../../src/player/countdown';

const at = (seconds: number) => seconds * 1000; // monotonic ms

describe('countdown (R44)', () => {
  it('ASM-009: counts down what the server says is left, not the whole limit', () => {
    const c = new Countdown({ remainingSeconds: 300 }, at(0));
    expect(c.left(at(0))).toBe(300);
    expect(c.left(at(10))).toBe(290);
  });

  it('ASM-010: the time left shows with seconds, m:ss below an hour and h:mm:ss from an hour', () => {
    expect(formatClock(3600)).toBe('1:00:00');
    expect(formatClock(3599)).toBe('59:59');
    expect(formatClock(61)).toBe('1:01');
    expect(formatClock(60)).toBe('1:00');
    expect(formatClock(59)).toBe('0:59');
    expect(formatClock(1)).toBe('0:01');
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(36_247)).toBe('10:04:07');
    expect(clockParts(3725)).toEqual({ hours: 1, minutes: 2, seconds: 5 });
    expect(clockParts(247)).toEqual({ hours: 0, minutes: 4, seconds: 7 });
  });

  it('ASM-010: a part of a second left counts as a whole second (0:00 only when nothing is left)', () => {
    expect(shownSeconds(246.2)).toBe(247);
    expect(shownSeconds(247)).toBe(247);
    expect(shownSeconds(0.01)).toBe(1);
    expect(shownSeconds(0)).toBe(0);
  });

  it('ASM-010: the next tick comes when the shown second changes, so no second is skipped (0:59 → 0:57)', () => {
    // 59.3 s left shows 1:00 → the change to 0:59 comes in 0.3 s.
    expect(nextTickDelay(59.3)).toBeCloseTo(300, 6);
    // A whole number of seconds shows as it is until a full second has passed.
    expect(nextTickDelay(59)).toBe(1000);
    // Ticking with those delays from any phase shows every second, down to 0.
    let left = 61.73;
    const shown: number[] = [shownSeconds(left)];
    while (left > 0) {
      left = Math.max(0, left - nextTickDelay(left) / 1000);
      if (shownSeconds(left) !== shown.at(-1)) shown.push(shownSeconds(left));
    }
    expect(shown).toEqual(Array.from({ length: 63 }, (_, i) => 62 - i));
  });

  it('ASM-011: one warning a minute before the end, never a second one', () => {
    const c = new Countdown({ remainingSeconds: 90 }, at(0));
    expect(c.takeWarning(at(20))).toBe(false); // 70 s left
    expect(c.takeWarning(at(30))).toBe(true); // 60 s left
    expect(c.takeWarning(at(60))).toBe(false); // 30 s left
    c.sync({ remainingSeconds: 50 }, at(61));
    expect(c.takeWarning(at(61))).toBe(false);
  });

  it('ASM-012: a quiz without a limit has nothing to count, warn or submit', () => {
    const c = new Countdown({ remainingSeconds: null }, at(0));
    expect(c.hasLimit).toBe(false);
    expect(c.left(at(5000))).toBeNull();
    expect(c.takeWarning(at(5000))).toBe(false);
    expect(c.takeExpiry(at(5000))).toBe(false);
  });

  it('ASM-013: the expiry fires once, even when a later server timing says 0 again', () => {
    const c = new Countdown({ remainingSeconds: 5 }, at(0));
    expect(c.takeExpiry(at(2))).toBe(false);
    expect(c.takeExpiry(at(4))).toBe(true);
    expect(c.takeExpiry(at(5))).toBe(false);
    c.sync({ remainingSeconds: 0 }, at(6));
    expect(c.takeExpiry(at(6))).toBe(false);
  });

  it('ASM-015: submits with a margin, when 1 s or less is left by its own count', () => {
    const c = new Countdown({ remainingSeconds: 300 }, at(0));
    expect(c.takeExpiry(at(298.9))).toBe(false); // 1.1 s left
    expect(c.takeExpiry(at(299))).toBe(true); // 1 s left
  });

  it('R44: every server timing re-anchors the count (the client clock never decides)', () => {
    const c = new Countdown({ remainingSeconds: 600 }, at(0));
    // The page's timers were throttled in a background tab; the server says less is left than the page counted.
    c.sync({ remainingSeconds: 100 }, at(60));
    expect(c.left(at(60))).toBe(100);
    expect(c.left(at(70))).toBe(90);
  });

  it('R44: a late response never extends the count (the time left only shrinks)', () => {
    const c = new Countdown({ remainingSeconds: 100 }, at(0));
    // A save sent at 0 s, answered at 20 s: the server said 100 s when it handled it, 80 s are left by now.
    c.sync({ remainingSeconds: 99 }, at(20));
    expect(c.left(at(20))).toBe(80);
    expect(c.takeExpiry(at(99))).toBe(true); // the expiry is not pushed past the server's deadline
  });

  it('ASM-098: the five minute notice once, only for a limit over five minutes and before the last minute', () => {
    const c = new Countdown({ remainingSeconds: 400 }, at(0));
    expect(c.takeEarlyWarning(at(99), 10)).toBe(false); // 301 s left
    expect(c.takeEarlyWarning(at(100), 10)).toBe(true);
    expect(c.takeEarlyWarning(at(101), 10)).toBe(false);
    expect(new Countdown({ remainingSeconds: 300 }, at(0)).takeEarlyWarning(at(0), 5)).toBe(false);
    // Resumed in the last minute: only that warning.
    expect(new Countdown({ remainingSeconds: 60 }, at(0)).takeEarlyWarning(at(0), 10)).toBe(false);
    expect(new Countdown({ remainingSeconds: null }, at(0)).takeEarlyWarning(at(0), 0)).toBe(false);
  });

  it('never negative', () => {
    expect(new Countdown({ remainingSeconds: 3 }, at(0)).left(at(100))).toBe(0);
  });
});
