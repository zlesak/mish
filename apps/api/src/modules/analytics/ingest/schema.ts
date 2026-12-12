import { z } from 'zod';

/** AN-045: what is stored at most, whatever the client sent within the contract. */
export const MAX_STORED_DURATION_MS = 30 * 60_000;

/**
 * docs/api/analytics.yaml `LearningEventBatch` (AN-040…AN-042), strict: an unknown field anywhere (`learnerKey`, `sub`,
 * `ts`, a T1 verb in `kind`) refuses the whole batch with 400 and nothing is written. The generated zod of
 * @mish/api-client is not strict (DEVCR-AN-1 N5), so the schema is written here like rum.schema.ts. The bounds are
 * the contract's: values above the stored caps (AN-045: 30 min, 10 000 gestures, UV on 1/256) are accepted here and
 * cut by the service, so one long value does not drop a whole batch; anything beyond the contract is 400.
 */
export const LEARNING_MAX_EVENTS = 20;
/** T-B1-06 pattern: the body is small, anything larger is 413 before it is parsed (configure-app). */
export const LEARNING_EVENTS_BODY_LIMIT = '8kb';
export const LEARNING_EVENTS_PATH = '/api/learning-events';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const durationMs = z.number().int().min(0).max(86_400_000);
const gestures = z.number().int().min(0).max(1_000_000);
/** R21, the same pattern as the contract (and RUM): a semantic version or a dated build. */
const RELEASE =
  /^([0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(-(rc|beta|alpha)\.[0-9]{1,4})?|[0-9]{4}\.[0-9]{2}\.[0-9]{2}-[0-9a-f]{7}(-dirty\.[0-9]{6})?)$/;

const dwell = z.strictObject({
  kind: z.literal('subchapter-dwell'),
  chapterId: id,
  subchapterId: id,
  durationMs,
});
const modelView = z.strictObject({
  kind: z.literal('model-view'),
  modelId: id,
  durationMs,
  rot: gestures,
  zoom: gestures,
  tex: gestures,
});
const unit = z.number().min(0).max(1);
const areaSelect = z.strictObject({
  kind: z.literal('area-select'),
  modelId: id,
  textureId: id,
  uv: z.tuple([unit, unit]),
  context: z.enum(['model', 'quiz']),
  quizId: id.optional(),
});

export const learningBatchSchema = z.strictObject({
  release: z.string().regex(RELEASE),
  events: z
    .array(z.discriminatedUnion('kind', [dwell, modelView, areaSelect]))
    .min(1)
    .max(LEARNING_MAX_EVENTS),
});

export type LearningBatch = z.output<typeof learningBatchSchema>;
export type LearningEventIn = LearningBatch['events'][number];
