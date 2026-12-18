import { endOfLocalDay, startOfLocalDay } from '@mish/i18n';

export type IntervalResult =
  { ok: true; validFrom: string | null; validTo: string | null } | { ok: false; reason: 'order' | 'invalid' };

/**
 * The days of "Od" and "Do" (local, inclusive, empty = open) as the API's instants: from = the first instant of the
 * day, to = the last millisecond of its day. "Do" before "Od" is refused here as well as by the server (422).
 */
export function intervalToUtc(from: string, to: string): IntervalResult {
  try {
    const validFrom = from ? startOfLocalDay(from) : null;
    const validTo = to ? endOfLocalDay(to) : null;
    if (validFrom && validTo && validTo.getTime() <= validFrom.getTime()) return { ok: false, reason: 'order' };
    return { ok: true, validFrom: validFrom?.toISOString() ?? null, validTo: validTo?.toISOString() ?? null };
  } catch {
    return { ok: false, reason: 'invalid' };
  }
}
