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

  it('wholeDown: a whole percent rounded down (a quiz score next to its grade), float noise kept whole', () => {
    const f = formattersFor({ locale: 'en', timeZone: prague });
    expect(f.percentage(89.6, { wholeDown: true })).toBe('89%');
    expect(f.percentage(90, { wholeDown: true })).toBe('90%');
    expect(f.percentage(0.29 * 100, { wholeDown: true })).toBe('29%');
    expect(f.percentage(89.6, { maximumFractionDigits: 0 })).toBe('90%');
  });

  it('formattersFor binds locale and zone', () => {
    const f = formattersFor({ locale: 'en', timeZone: prague });
    expect(f.percentage(100 / 3)).toBe('33.33%');
    expect(f.date('2026-03-01T23:30:00Z')).toBe('3/2/2026');
  });
});
