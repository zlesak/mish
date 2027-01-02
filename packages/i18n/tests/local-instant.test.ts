// A quiz's date (#1058): a local day and time ↔ the instant, across the changes of summer time.
import { describe, expect, it } from 'vitest';
import { instantToLocal, localToInstant } from '../src';

const PRAGUE = 'Europe/Prague';
const at = (day: string, time: string) => localToInstant(day, time, PRAGUE).toISOString();

describe('localToInstant', () => {
  it('reads the time by the offset of that day', () => {
    expect(at('2027-01-15', '23:59')).toBe('2027-01-15T22:59:00.000Z');
    expect(at('2027-07-15', '23:59')).toBe('2027-07-15T21:59:00.000Z');
  });

  it('takes the earlier instant of a repeated hour and moves a skipped one on', () => {
    expect(at('2027-10-31', '02:30')).toBe('2027-10-31T00:30:00.000Z');
    expect(at('2027-03-28', '02:30')).toBe('2027-03-28T01:30:00.000Z');
    expect(at('2027-03-28', '01:59')).toBe('2027-03-28T00:59:00.000Z');
  });

  it('refuses what is not a day and a time', () => {
    expect(() => localToInstant('', '10:00', PRAGUE)).toThrow(RangeError);
    expect(() => localToInstant('2027-01-15', '', PRAGUE)).toThrow(RangeError);
  });

  it('is undone by instantToLocal', () => {
    expect(instantToLocal('2027-01-15T22:59:00.000Z', PRAGUE)).toEqual({ day: '2027-01-15', time: '23:59' });
  });
});
