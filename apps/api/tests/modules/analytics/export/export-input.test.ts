import { describe, expect, it } from 'vitest';
import { validateExportInput } from '../../../../src/modules/analytics/export/export-input';

// R80: the period of a research export is at most 13 calendar months (analytics.yaml LearningExportInput). The months
// are counted on the wall clock each bound names in its own offset (DEVCR-AN-9 MINOR-1).

const code = (from: string, to: string) => {
  const r = validateExportInput({ from, to });
  return r.ok ? 'ok' : r.error.errors?.[0]?.code;
};

describe('export period (13 calendar months)', () => {
  it('exactly 13 months in local time is allowed across a summer/winter time change, both ways', () => {
    expect(code('2026-10-01T00:00:00+02:00', '2027-11-01T00:00:00+01:00')).toBe('ok');
    expect(code('2026-03-01T00:00:00+01:00', '2027-04-01T00:00:00+02:00')).toBe('ok');
    expect(code('2026-01-01T00:00:00Z', '2027-02-01T00:00:00Z')).toBe('ok');
  });

  it('one second or two days over 13 months is refused, also in local time', () => {
    expect(code('2026-01-01T00:00:00Z', '2027-02-01T00:00:01Z')).toBe('PERIOD_TOO_LONG');
    expect(code('2026-10-01T00:00:00+02:00', '2027-11-01T00:00:01+01:00')).toBe('PERIOD_TOO_LONG');
    expect(code('2026-10-01T00:00:00+02:00', '2027-11-03T00:00:00+01:00')).toBe('PERIOD_TOO_LONG');
  });

  it('a day the end month lacks is clamped to its last day (31 Jan + 13 months = 28 Feb, not 3 Mar)', () => {
    expect(code('2026-01-31T00:00:00Z', '2027-02-28T00:00:00Z')).toBe('ok');
    expect(code('2026-01-31T00:00:00Z', '2027-03-01T00:00:00Z')).toBe('PERIOD_TOO_LONG');
    expect(code('2026-01-31T00:00:00Z', '2027-03-03T00:00:00Z')).toBe('PERIOD_TOO_LONG');
  });

  it('an empty or reversed period is refused (PERIOD_EMPTY), on instants', () => {
    expect(code('2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')).toBe('PERIOD_EMPTY');
    expect(code('2026-10-01T02:00:00+02:00', '2026-10-01T00:00:00Z')).toBe('PERIOD_EMPTY');
  });
});
