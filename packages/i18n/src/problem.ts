// User text of an API error comes from the catalog by `code` + `params` (KD-02, FE-06); `detail` is for developers and
// logs only and is never shown.
import type { i18n } from 'i18next';
import { problemCodes, type ProblemCode } from './generated/problem-codes';

export { problemCodes, type ProblemCode };

/** The part of `Problem` (docs/api/common.yaml) the UI text is built from. */
export interface ProblemLike {
  code: string;
  status?: number;
  params?: Readonly<Record<string, unknown>>;
}

export const isProblemCode = (value: unknown): value is ProblemCode =>
  typeof value === 'string' && (problemCodes as readonly string[]).includes(value);

/** Catalog key of a code's text (namespace `errors`); check:i18n guarantees one cs text per ProblemCode. */
export const problemKey = (code: ProblemCode) => `errors:${code}` as const;

/**
 * ICU values from `params`: the params themselves, `<name>Count` for every list (`chapters` → `chaptersCount`) and
 * `hasParams` (`yes` / `no`). A problem can arrive without params (nginx's 413, a gateway, an older server), so every
 * text that uses params selects on `hasParams` and has a complete generic sentence for `no` instead of showing
 * `{fileName}` to the user (DEVCR-M2-1 MINOR 2).
 */
export function problemValues(params: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  const values: Record<string, unknown> = { ...params, hasParams: Object.keys(params).length > 0 ? 'yes' : 'no' };
  for (const [name, value] of Object.entries(params)) {
    if (Array.isArray(value)) values[`${name}Count`] = value.length;
  }
  return values;
}

/** A text value (or a list of them) with its braces as private-use characters. */
const hideBraces = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(hideBraces);
  return typeof value === 'string' ? value.replaceAll('{', '\uE000').replaceAll('}', '\uE001') : value;
};

/**
 * The user's text for a problem; an unknown code (contract newer than the UI) gets the INTERNAL_ERROR text. With only
 * some of the params a text uses (`FILE_TOO_LARGE` with `fileName` but no `maxMegabytes`), ICU cannot format the
 * message and i18next-icu hands back the raw template; then the generic sentence (`hasParams: no`) is used instead, so
 * no `{placeholder}` ever reaches the user (M2-1 re-review NIT C). No catalog text contains a brace (check in the test);
 * braces of the params' own values (an area name) are set aside while looking for a template's.
 */
export function problemMessage(instance: Pick<i18n, 't'>, problem: ProblemLike): string {
  // The gateway's rate limit answers without a code of its own. TOO_MANY_ATTEMPTS is the API's refusal, with its wait.
  if (problem.status === 429 && problem.code !== 'TOO_MANY_ATTEMPTS') return instance.t('common:serverBusy');
  const code: ProblemCode = isProblemCode(problem.code) ? problem.code : 'INTERNAL_ERROR';
  const params = Object.entries(problem.params ?? {}).map(([name, value]) => [name, hideBraces(value)] as const);
  const text = instance.t(problemKey(code), problemValues(Object.fromEntries(params)));
  if (/[{}]/.test(text)) return instance.t(problemKey(code), problemValues());
  return text.replaceAll('\uE000', '{').replaceAll('\uE001', '}');
}

const isProblemLike = (error: unknown): error is ProblemLike =>
  typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string';

/**
 * The user's text of any failure (#716): an API problem as {@link problemMessage} says it; a request without an answer
 * (fetch threw a TypeError: offline, a dropped connection) is the connection, not a fault of the server; anything else
 * gets the INTERNAL_ERROR text. It says nothing about whether a write arrived.
 */
export function failureMessage(instance: Pick<i18n, 't'>, error: unknown): string {
  if (isProblemLike(error)) return problemMessage(instance, error);
  if (error instanceof TypeError && 'network' in error) return instance.t('common:noConnection');
  // The client gave up waiting (answerWithin of @mish/api-client).
  if (error instanceof Error && error.name === 'NoAnswerError') return instance.t('common:noAnswer');
  return problemMessage(instance, { code: 'INTERNAL_ERROR' });
}
