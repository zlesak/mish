// Filter state of a listing lives in the URL (#91): a shared link opens the same listing and Back restores the
// previous filter. The schema says which query parameters a listing owns; everything else in the URL (unknown or
// foreign parameters) is ignored when reading and left untouched when writing.
import { dayRangeToUtc, type DayRange } from '@mish/i18n';

/**
 * Most values one multi-value field keeps (SRC-021): the API refuses more than this per filter, so a longer list from
 * an edited URL is cut here instead of turning the listing into an error.
 */
export const MAX_FILTER_VALUES = 20;

/** One query parameter of a listing. Values are strings ('' = not set), a multi-value field a list ([] = not set). */
export type FilterFieldSpec =
  /** Free text typed by the user (search). Typing replaces the history entry instead of adding one per key. */
  | { kind: 'text' }
  /** An id or other free value picked from a list (author, model). */
  | { kind: 'value' }
  /** One of fixed values; the default is not written to the URL. */
  | { kind: 'enum'; values: readonly string[]; defaultValue: string }
  /** A local calendar day, YYYY-MM-DD (date filters, R11). Anything else in the URL is ignored. */
  | { kind: 'day' }
  /**
   * Several ids picked from a list (authors, models, chapters, students; #253, SRC-021): a repeated parameter
   * (`author=a&author=b`), one chip per value, an OR within the filter. Blank and repeated values are dropped.
   */
  | { kind: 'values' };

export type FilterSchema = Readonly<Record<string, FilterFieldSpec>>;

export type FilterValues<S extends FilterSchema> = {
  [K in keyof S]: S[K] extends { kind: 'enum'; values: readonly (infer V)[] }
    ? V
    : S[K] extends { kind: 'values' }
      ? readonly string[]
      : string;
};

/** The value of one field: a string, or the list of a multi-value field. */
export type FilterValue = string | readonly string[];

const isoDay = /^\d{4}-\d{2}-\d{2}$/;

function isCalendarDay(value: string): boolean {
  if (!isoDay.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const NO_VALUES: readonly string[] = Object.freeze([]);

/** The value a field has when its parameter is absent. */
export function emptyValue(spec: FilterFieldSpec): FilterValue {
  return spec.kind === 'enum' ? spec.defaultValue : spec.kind === 'values' ? NO_VALUES : '';
}

/** Whether `value` is the field's "not set" value (nothing written to the URL, nothing counted). */
export function isEmptyValue(spec: FilterFieldSpec, value: FilterValue | undefined): boolean {
  if (value === undefined) return true;
  if (spec.kind === 'values') return typeof value === 'string' ? value === '' : value.length === 0;
  return value === '' || value === emptyValue(spec);
}

function readValues(raw: readonly string[]): readonly string[] {
  const values = [...new Set(raw.filter((v) => v.trim() !== ''))].slice(0, MAX_FILTER_VALUES);
  return values.length === 0 ? NO_VALUES : values;
}

function readField(spec: FilterFieldSpec, raw: string | null): string {
  if (raw === null) return emptyValue(spec) as string;
  switch (spec.kind) {
    case 'enum':
      return spec.values.includes(raw) ? raw : spec.defaultValue;
    case 'day':
      return isCalendarDay(raw) ? raw : '';
    default:
      return raw;
  }
}

/** URL → filter values. Parameters outside the schema and invalid values are ignored. */
export function parseFilters<S extends FilterSchema>(schema: S, params: URLSearchParams): FilterValues<S> {
  const values: Record<string, FilterValue> = {};
  for (const [key, spec] of Object.entries(schema))
    values[key] = spec.kind === 'values' ? readValues(params.getAll(key)) : readField(spec, params.get(key));
  return values as FilterValues<S>;
}

/**
 * Filter values → URL. Starts from the current parameters, so parameters the schema does not own stay as they are;
 * empty and default values are removed (the plain listing has a clean URL).
 */
export function writeFilters<S extends FilterSchema>(
  schema: S,
  values: Partial<FilterValues<S>>,
  current: URLSearchParams,
): URLSearchParams {
  const next = new URLSearchParams(current);
  for (const [key, value] of Object.entries(values) as [string, FilterValue | undefined][]) {
    const spec = schema[key];
    if (!spec || value === undefined) continue;
    if (isEmptyValue(spec, value)) next.delete(key);
    else if (spec.kind !== 'values') next.set(key, value as string);
    else {
      next.delete(key);
      for (const v of readValues(typeof value === 'string' ? [value] : value)) next.append(key, v);
    }
  }
  return next;
}

/** Number of fields among `keys` that differ from their empty value (the count on the "Filters" button). */
export function countActive<S extends FilterSchema>(
  schema: S,
  values: FilterValues<S>,
  keys: readonly (keyof S & string)[],
): number {
  return keys.filter((key) => {
    const spec = schema[key];
    return spec !== undefined && !isEmptyValue(spec, values[key] as FilterValue);
  }).length;
}

/**
 * A from–to filter of local calendar days → inclusive UTC instants for the API (I18N-006, R11), by the shared
 * @mish/i18n function. Europe/Prague, from 2026-03-01 → 2026-02-28T23:00:00.000Z. Empty days are left out.
 */
export function toUtcDayRange(from: string, to: string, timeZone?: string): DayRange {
  return dayRangeToUtc({ ...(from ? { from } : {}), ...(to ? { to } : {}) }, timeZone);
}
