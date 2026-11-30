import { describe, expect, it } from 'vitest';
import { Countdown, remainingText } from './countdown';

const at = (seconds: number) => seconds * 1000; // monotonic ms

describe('countdown (R44)', () => {
  it('ASM-009: counts down what the server says is left, not the whole limit', () => {
    const c = new Countdown({ remainingSeconds: 300 }, at(0));
    expect(c.left(at(0))).toBe(300);
    expect(c.left(at(10))).toBe(290);
  });

  it('ASM-010: whole minutes rounded up; at 60 s and below "less than a minute"', () => {
    expect(remainingText(1198)).toEqual({ kind: 'minutes', minutes: 20 });
    expect(remainingText(1080)).toEqual({ kind: 'minutes', minutes: 18 });
    expect(remainingText(61)).toEqual({ kind: 'minutes', minutes: 2 });
    expect(remainingText(60)).toEqual({ kind: 'underMinute' });
    expect(remainingText(45)).toEqual({ kind: 'underMinute' });
    expect(remainingText(0)).toEqual({ kind: 'underMinute' });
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

  it('R44: a late response never extends the count (the time left only shrinks, DEVCR NIT-1)', () => {
    const c = new Countdown({ remainingSeconds: 100 }, at(0));
    // A save sent at 0 s, answered at 20 s: the server said 100 s when it handled it, 80 s are left by now.
    c.sync({ remainingSeconds: 99 }, at(20));
    expect(c.left(at(20))).toBe(80);
    expect(c.takeExpiry(at(99))).toBe(true); // the expiry is not pushed past the server's deadline
  });

  it('never negative', () => {
    expect(new Countdown({ remainingSeconds: 3 }, at(0)).left(at(100))).toBe(0);
  });
});
