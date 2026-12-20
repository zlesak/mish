import { describe, expect, it } from 'vitest';
import { dayRangeToUtc, endOfLocalDay, startOfLocalDay } from '../src/day-range';

const prague = 'Europe/Prague';

describe('local day filter → UTC (I18N-006, SRC-015)', () => {
  it('"from 2. 3. 2026" in Prague → createdFrom 2026-03-01T23:00:00Z', () => {
    expect(dayRangeToUtc({ from: '2026-03-02' }, prague)).toEqual({ from: '2026-03-01T23:00:00.000Z' });
  });

  it('a whole local day: 2026-03-02 00:00 – 23:59:59.999 Prague', () => {
    expect(dayRangeToUtc({ from: '2026-03-02', to: '2026-03-02' }, prague)).toEqual({
      from: '2026-03-01T23:00:00.000Z',
      to: '2026-03-02T22:59:59.999Z',
    });
  });

  it('SRC-015: 1. 3. – 31. 3. 2026 in Prague (end in summer time)', () => {
    expect(dayRangeToUtc({ from: '2026-03-01', to: '2026-03-31' }, prague)).toEqual({
      from: '2026-02-28T23:00:00.000Z',
      to: '2026-03-31T21:59:59.999Z',
    });
  });

  it('only "to" limits only from above', () => {
    expect(dayRangeToUtc({ to: '2026-03-31' }, prague)).toEqual({ to: '2026-03-31T21:59:59.999Z' });
    expect(dayRangeToUtc({}, prague)).toEqual({});
  });

  it('DST days have 23 and 25 hours in Prague', () => {
    const hours = (day: string) =>
      (endOfLocalDay(day, prague).getTime() + 1 - startOfLocalDay(day, prague).getTime()) / 36e5;
    expect(hours('2026-03-29')).toBe(23);
    expect(hours('2026-10-25')).toBe(25);
  });

  it('a day whose midnight does not exist starts at the end of the gap (America/Santiago, 2026-09-06)', () => {
    expect(startOfLocalDay('2026-09-06', 'America/Santiago').toISOString()).toBe('2026-09-06T04:00:00.000Z');
  });

  it('a fall-back day starts at its real midnight (America/Santiago, 2026-04-05)', () => {
    // At 03:00Z (would-be 00:00 -03) clocks go back to 23:00 of 4 April (-04), so the first offset guess (03:00Z) is
    // still the 4th; only the candidate check picks 04:00Z, the first instant whose local day is the 5th.
    const start = startOfLocalDay('2026-04-05', 'America/Santiago');
    expect(start.toISOString()).toBe('2026-04-05T04:00:00.000Z');
    expect(endOfLocalDay('2026-04-04', 'America/Santiago').toISOString()).toBe('2026-04-05T03:59:59.999Z');
  });

  it('zones east of UTC: Tokyo and Kiritimati (+14)', () => {
    expect(startOfLocalDay('2026-03-02', 'Asia/Tokyo').toISOString()).toBe('2026-03-01T15:00:00.000Z');
    expect(startOfLocalDay('2026-03-02', 'Pacific/Kiritimati').toISOString()).toBe('2026-03-01T10:00:00.000Z');
  });

  it('rejects something that is not a calendar day', () => {
    expect(() => startOfLocalDay('2026-02-30', prague)).toThrow(/calendar day/);
    expect(() => startOfLocalDay('2. 3. 2026', prague)).toThrow(/calendar day/);
  });
});
