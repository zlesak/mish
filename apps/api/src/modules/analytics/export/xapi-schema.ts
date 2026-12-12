import { z } from 'zod';

/**
 * The part of the xAPI 1.0.3 statement schema the export uses (IEEE 9274.1.1, Statement, Agent account, Verb, Activity,
 * Result, Context, StatementRef), as our own zod schema – no xAPI library (PLAN-AN-DETAIL AN-9). Strict objects: an
 * export that slipped in a field (an `mbox`, a `name` of the agent, `stored`, …) fails here, so the tests that parse
 * every exported line with it also guard "no names" (R80, AN-061).
 */

const IRI = z.url({ protocol: /^https?$/ });
const UUID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
/** ISO 8601 duration in whole seconds (R80: the export carries no finer timing). */
const DURATION = z.string().regex(/^PT\d+S$/);
const LANGUAGE_MAP = z.record(z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/), z.string().min(1));
const EXTENSIONS = z.record(IRI, z.union([z.string(), z.number(), z.boolean(), z.array(z.number())]));

const activity = z.strictObject({
  objectType: z.literal('Activity'),
  id: IRI,
  // Only the type: no correctResponsesPattern (the answer key stays in the system, DEVCR-AN-9 MAJOR-2).
  definition: z.strictObject({ type: IRI }).optional(),
});

export const xapiStatementSchema = z.strictObject({
  id: UUID,
  // Only an account with an opaque name: no mbox, no mbox_sha1sum, no openid, no display name (R80).
  actor: z.strictObject({
    objectType: z.literal('Agent'),
    account: z.strictObject({ homePage: IRI, name: z.string().regex(/^[A-Za-z0-9_-]{22}$/) }),
  }),
  verb: z.strictObject({ id: IRI, display: LANGUAGE_MAP }),
  object: activity,
  result: z
    .strictObject({
      score: z.strictObject({ scaled: z.number().min(-1).max(1) }).optional(),
      success: z.boolean().optional(),
      completion: z.boolean().optional(),
      response: z.string().optional(),
      duration: DURATION.optional(),
      extensions: EXTENSIONS.optional(),
    })
    .optional(),
  context: z
    .strictObject({
      platform: z.string().min(1).optional(),
      statement: z.strictObject({ objectType: z.literal('StatementRef'), id: UUID }).optional(),
      contextActivities: z
        .strictObject({
          parent: z.array(activity).min(1).optional(),
          grouping: z.array(activity).min(1).optional(),
        })
        .optional(),
      extensions: EXTENSIONS.optional(),
    })
    .optional(),
  // The UTC hour only (R80, DEVCR-AN-9 MAJOR-1).
  timestamp: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:00:00\.000Z$/),
  version: z.literal('1.0.3'),
});

export type XapiStatement = z.infer<typeof xapiStatementSchema>;
