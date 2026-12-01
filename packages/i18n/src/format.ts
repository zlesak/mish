// Numbers, percentages and dates only through Intl (ADR 0004 R11, I18N-006, I18N-007): locale = UI language of
// @mish/i18n, time zone = the browser's. The API sends numbers as numbers and instants as UTC ISO 8601.
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

export interface FormatContext {
  /** BCP 47 locale, the UI language (`cs`, `en`, `cs-XA`). */
  locale: string;
  /** IANA time zone, by default {@link browserTimeZone}. */
  timeZone: string;
}

/** The user's time zone (R11): the browser's, e.g. `Europe/Prague`. */
export const browserTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function formatNumber(
  value: number,
  { locale }: Pick<FormatContext, 'locale'>,
  options?: Intl.NumberFormatOptions,
) {
  return new Intl.NumberFormat(locale, options).format(value);
}

/**
 * A percentage as the API sends it (0–100, `percentage: 33.333…`) → `33,33 %` in cs, `33.33%` in en (I18N-007).
 * Rounded to at most `maximumFractionDigits` (default 2). `wholeDown`: whole percent rounded DOWN, for a score next to
 * its verbal grade (ASM-045: 89.6 % is "good", so it must not read "90 %"; DEVCR-M3-9 NIT-8, DEVCR-M3-12 NIT-6) –
 * the one rule for every page that shows a quiz result; a small epsilon keeps float noise (28.999999999999996 = 29
 * points of 100) at the whole number.
 */
export function formatPercentage(
  percentage: number,
  { locale }: Pick<FormatContext, 'locale'>,
  { maximumFractionDigits = 2, wholeDown = false }: { maximumFractionDigits?: number; wholeDown?: boolean } = {},
) {
  const value = wholeDown ? Math.floor(percentage + 1e-9) : percentage;
  return new Intl.NumberFormat(locale, {
    style: 'percent',
    maximumFractionDigits: wholeDown ? 0 : maximumFractionDigits,
  }).format(value / 100);
}

const zoned = /(Z|[+-]\d{2}:\d{2})$/i;

/** An instant from the API: a `Date`, or ISO 8601 with `Z` or an offset (a zone-less string would be guessed). */
export function toInstant(value: Date | string): Date {
  if (value instanceof Date) return value;
  if (!zoned.test(value)) throw new TypeError(`instant "${value}" has no zone; the API sends UTC (I18N-006)`);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError(`instant "${value}" is not ISO 8601`);
  return date;
}

/** Date in the user's zone: `2026-03-01T23:30:00Z` in Europe/Prague, cs → `2. 3. 2026`. */
export function formatDate(instant: Date | string, { locale, timeZone }: FormatContext) {
  return new Intl.DateTimeFormat(locale, { timeZone, day: 'numeric', month: 'numeric', year: 'numeric' }).format(
    toInstant(instant),
  );
}

/** Date and time in the user's zone: `2026-03-01T23:30:00Z` in Europe/Prague, cs → `2. 3. 2026 0:30`. */
export function formatDateTime(instant: Date | string, { locale, timeZone }: FormatContext) {
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    day: 'numeric',
    month: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(toInstant(instant));
}

/** Formatters bound to a context. */
export function formattersFor(context: FormatContext) {
  return {
    ...context,
    number: (value: number, options?: Intl.NumberFormatOptions) => formatNumber(value, context, options),
    percentage: (percentage: number, options?: { maximumFractionDigits?: number; wholeDown?: boolean }) =>
      formatPercentage(percentage, context, options),
    date: (instant: Date | string) => formatDate(instant, context),
    dateTime: (instant: Date | string) => formatDateTime(instant, context),
  };
}

/** Formatters for the current UI language and the browser's zone; re-renders when the language changes. */
export function useFormat() {
  const { i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  return useMemo(() => formattersFor({ locale, timeZone: browserTimeZone() }), [locale]);
}
