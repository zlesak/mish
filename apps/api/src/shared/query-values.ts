import { z } from 'zod';

// Multi-value listing filters (SRC-021, #253): the filter bar lets a user pick several authors, models, chapters,
// quizzes or students, and the URL of the API carries them as a repeated parameter (`creatorId=a&creatorId=b`, OpenAPI
// `style: form, explode: true`; Express 5's query parser gives an array). One value stays valid, so the change is
// additive for every existing client. Within one filter the values are an OR (`$in`), filters are combined with AND.

/**
 * Most values one filter takes. Bounds the `$in` list a single request can build (hostile input up front); it matches
 * `ids` of listModelsByIds (MOD-014), and no listing offers more choices in one filter.
 */
export const MAX_FILTER_VALUES = 20;

/**
 * A filter parameter given once or repeated → its distinct values, or `undefined` when there are none. Empty and blank
 * values are no filter (SRC-012); every other value must pass `item`, and more than MAX_FILTER_VALUES of them is a 400
 * naming the parameter (the caller's REQUEST_INVALID mapping), never a silently shortened filter.
 */
export function queryValues(item: z.ZodType<string>) {
  return z.preprocess(
    (raw) =>
      raw === undefined
        ? undefined
        : (Array.isArray(raw) ? raw : [raw]).filter((v) => !(typeof v === 'string' && v.trim() === '')),
    z
      .array(item)
      .max(MAX_FILTER_VALUES)
      .transform((values) => (values.length === 0 ? undefined : [...new Set(values)]))
      .optional(),
  );
}
