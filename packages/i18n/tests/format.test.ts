import { describe, expect, it } from 'vitest';
import { formatDate, formatDateTime, formatNumber, formatPercentage, formattersFor, toInstant } from '../src/format';

const prague = 'Europe/Prague';
const nbsp = ' ';

describe('numbers and percentages via Intl (I18N-007)', () => {
  it('33.333… % → "33,33 %" in cs and "33.33%" in en', () => {
    expect(formatPercentage(100 / 3, { locale: 'cs' })).toBe(`33,33${nbsp}%`);
    expect(formatPercentage(100 / 3, { locale: 'en' })).toBe('33.33%');
  });

  it('rounds to the requested digits and keeps whole numbers short', () => {
    expect(formatPercentage(50, { locale: 'cs' })).toBe(`50${nbsp}%`);
    expect(formatPercentage(66.6666, { locale: 'cs' }, { maximumFractionDigits: 0 })).toBe(`67${nbsp}%`);
  });

  it('decimal separator follows the UI language, not the process', () => {
    expect(formatNumber(1234.5, { locale: 'cs' })).toBe(`1${nbsp}234,5`);
    expect(formatNumber(1234.5, { locale: 'en' })).toBe('1,234.5');
  });
});

describe('dates in the user zone (I18N-006)', () => {
  it('2026-03-01T23:30:00Z in Europe/Prague is 2. 3. 2026 0:30', () => {
    expect(formatDate('2026-03-01T23:30:00Z', { locale: 'cs', timeZone: prague })).toBe('2. 3. 2026');
    expect(formatDateTime('2026-03-01T23:30:00Z', { locale: 'cs', timeZone: prague })).toBe('2. 3. 2026 0:30');
  });

  it('the same instant is still 1 March in UTC (zone matters, not the server)', () => {
    expect(formatDate('2026-03-01T23:30:00Z', { locale: 'cs', timeZone: 'UTC' })).toBe('1. 3. 2026');
  });

  it('summer time: 2026-07-01T22:30:00Z in Prague is 2 July 0:30', () => {
    expect(formatDateTime('2026-07-01T22:30:00Z', { locale: 'cs', timeZone: prague })).toBe('2. 7. 2026 0:30');
  });

  it('rejects an instant without a zone instead of guessing one', () => {
    expect(() => toInstant('2026-03-01T23:30:00')).toThrow(/no zone/);
    expect(() => toInstant('not a dateZ')).toThrow(/ISO 8601/);
  });

  it('score: a whole percent rounded as people expect (2 of 3 is 67), float noise aside', () => {
    const f = formattersFor({ locale: 'en', timeZone: prague });
    expect(f.percentage((2 / 3) * 100, { score: {} })).toBe('67%');
    expect(f.percentage((1 / 3) * 100, { score: {} })).toBe('33%');
    expect(f.percentage(0.29 * 100, { score: {} })).toBe('29%');
    expect(f.percentage((57 / 200) * 100, { score: {} })).toBe('29%');
  });

  it('score: never rounded up to the limit, to a band or to 100 % it did not reach (ASM-045)', () => {
    const f = formattersFor({ locale: 'en', timeZone: prague });
    const shown = (percentage: number, passPercent?: number) => f.percentage(percentage, { score: { passPercent } });
    expect(shown(59.6, 60)).toBe('59%');
    expect(shown(59.6, 70)).toBe('60%');
    expect(shown(66.6, 67)).toBe('66%');
    expect(shown(74.6)).toBe('74%');
    expect(shown(89.5)).toBe('89%');
    expect(shown(99.9, 100)).toBe('99%');
    // On the threshold exactly, also where the float is a hair below it (29 of 50 is 57.99999999999999).
    expect(shown((29 / 50) * 100, 58)).toBe('58%');
    expect(shown(60, 60)).toBe('60%');
  });

  it('formattersFor binds locale and zone', () => {
    const f = formattersFor({ locale: 'en', timeZone: prague });
    expect(f.percentage(100 / 3)).toBe('33.33%');
    expect(f.date('2026-03-01T23:30:00Z')).toBe('3/2/2026');
  });
});
