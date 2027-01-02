// Day filters (I18N-006, SRC-015): the user picks local calendar days, the API filters instants in UTC. "From" starts
// at the first instant of the local day, "to" ends at the last millisecond of the local day (both inclusive).
import { browserTimeZone } from './format';

const isoDay = /^(\d{4})-(\d{2})-(\d{2})$/;
const partsFormatters = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(timeZone: string) {
  let formatter = partsFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    partsFormatters.set(timeZone, formatter);
  }
  return formatter;
}

/** Wall-clock time of an instant in a zone, as if it were UTC (ms). */
function wallClock(instant: number, timeZone: string): number {
  const parts = Object.fromEntries(
    partsFormatter(timeZone)
      .formatToParts(instant)
      .map((p) => [p.type, p.value]),
  );
  return Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!);
}

const offsetAt = (instant: number, timeZone: string) =>
  wallClock(instant, timeZone) - Math.floor(instant / 1000) * 1000;
const localDayOf = (instant: number, timeZone: string) =>
  new Date(wallClock(instant, timeZone)).toISOString().slice(0, 10);

function parseDay(day: string): [number, number, number] {
  const match = isoDay.exec(day);
  const [y, m, d] = match ? [+match[1]!, +match[2]!, +match[3]!] : [NaN, NaN, NaN];
  if (!match || new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10) !== day) {
    throw new RangeError(`"${day}" is not a calendar day (YYYY-MM-DD)`);
  }
  return [y, m, d];
}

/** First instant of a local calendar day (midnight, or the end of a DST gap when midnight does not exist). */
export function startOfLocalDay(day: string, timeZone: string = browserTimeZone()): Date {
  const [y, m, d] = parseDay(day);
  const midnightAsUtc = Date.UTC(y, m - 1, d);
  const first = midnightAsUtc - offsetAt(midnightAsUtc, timeZone);
  const second = midnightAsUtc - offsetAt(first, timeZone);
  const candidates = [first, second].filter((t) => localDayOf(t, timeZone) === day).sort((a, b) => a - b);
  const start = candidates[0];
  if (start === undefined) throw new RangeError(`cannot find the start of ${day} in ${timeZone}`);
  return new Date(start);
}

/** Last millisecond of a local calendar day. */
export function endOfLocalDay(day: string, timeZone: string = browserTimeZone()): Date {
  const [y, m, d] = parseDay(day);
  const next = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  return new Date(startOfLocalDay(next, timeZone).getTime() - 1);
}

export interface DayRange {
  /** First local day (YYYY-MM-DD), inclusive; absent = open from below. */
  from?: string;
  /** Last local day (YYYY-MM-DD), inclusive; absent = open from above. */
  to?: string;
}

/**
 * Local day range → UTC instants for the API (`createdFrom` / `createdTo`, both inclusive). Europe/Prague,
 * `{ from: '2026-03-02' }` → `{ from: '2026-03-01T23:00:00.000Z' }`.
 */
export function dayRangeToUtc({ from, to }: DayRange, timeZone: string = browserTimeZone()): DayRange {
  return {
    ...(from === undefined ? {} : { from: startOfLocalDay(from, timeZone).toISOString() }),
    ...(to === undefined ? {} : { to: endOfLocalDay(to, timeZone).toISOString() }),
  };
}

const isoTime = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * A local day and time of day → the instant (a quiz's date, #1058). In the hour a zone repeats the earlier instant; a
 * time the zone skips is moved on by the gap. Throws for anything that is not a day and a time.
 */
export function localToInstant(day: string, time: string, timeZone: string = browserTimeZone()): Date {
  const [y, m, d] = parseDay(day);
  const match = isoTime.exec(time);
  if (!match) throw new RangeError(`"${time}" is not a time of day (HH:MM)`);
  const asUtc = Date.UTC(y, m - 1, d, +match[1]!, +match[2]!);
  // The offsets on both sides of a change of the clocks near that time.
  const candidates = [-86_400_000, 86_400_000].map((step) => asUtc - offsetAt(asUtc + step, timeZone));
  const exact = candidates.filter((t) => wallClock(t, timeZone) === asUtc);
  return new Date(exact.length > 0 ? Math.min(...exact) : Math.max(...candidates));
}

/** The local day and time of day of an instant, to the minute: what the fields of `localToInstant` are filled with. */
export function instantToLocal(
  instant: Date | string,
  timeZone: string = browserTimeZone(),
): { day: string; time: string } {
  const wall = new Date(wallClock(new Date(instant).getTime(), timeZone)).toISOString();
  return { day: wall.slice(0, 10), time: wall.slice(11, 16) };
}
