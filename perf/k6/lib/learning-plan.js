// Pure helpers of the learning-events load test (AN-10, perf/k6/learning.js) and of its volume seed
// (perf/k6/learning-volume.ts): the timeline of one student, the batch the browser collector would send (@mish/learning,
// ADR 0008 R78) and synthetic stored statements for a realistic history per learner. No k6 imports and no I/O, so Vitest
// (e2e project) checks them against the server's own schemas and k6 runs the same file. Deterministic: the same index
// gives the same offsets and batches, so two runs are comparable.

/** The load model of PLAN-AN §5 / docs/nfr.md: 300 students, one batch per 30 s each, for 10 minutes, behind one NAT. */
/** @type {Readonly<{ users: number, batchPeriodS: number, runS: number, pageEveryBatches: number }>} */
export const LEARNING_MODEL = Object.freeze({
  users: 300,
  /** The collector sends at most one batch per 30 s (R78); a reading student fills one every period. */
  batchPeriodS: 30,
  runS: 600,
  /**
   * A new page every second batch (a minute of reading): each page asks `GET /api/analytics/me/data` once before the
   * collector loads (AN-8, packages/learning/src/index.ts).
   */
  pageEveryBatches: 2,
});

/** When student `index` of `count` sends its first batch, seconds after the run begins: spread over one period. */
export function firstBatchOffsetS(index, count, periodS = LEARNING_MODEL.batchPeriodS) {
  return (index / count) * periodS;
}

/** How many batches one student sends in the run (the first one at its offset, then every period until the end). */
export function batchesPerStudent(index, count, model = LEARNING_MODEL) {
  const first = firstBatchOffsetS(index, count, model.batchPeriodS);
  return Math.floor((model.runS - first) / model.batchPeriodS) + 1;
}

/** Expected batches per second of the whole class: users / period (10/s for 300 and 30 s, PLAN-AN §5). */
export function expectedBatchRate(users = LEARNING_MODEL.users, periodS = LEARNING_MODEL.batchPeriodS) {
  return users / periodS;
}

/**
 * The batch student `index` sends in round `round` (docs/api/analytics.yaml `LearningEventBatch`): the reading time of
 * two subchapters and one view of the chapter's model with a few gestures, as the collector sends after 30 s of reading.
 * Three events, so 300 students stay well below the per-process cap of 6 000 events a minute (300 × 2 × 3 = 1 800).
 * `content` = `{ chapterId, subchapterIds, modelId }` of a published chapter the students may read.
 */
export function learningBatch(release, content, index, round) {
  const subs = content.subchapterIds;
  const a = subs[(index + round) % subs.length];
  const b = subs[(index + round + 1) % subs.length];
  const phase = (index * 7 + round * 3) % 11; // 0..10, so the values are not all equal
  return {
    release,
    events: [
      { kind: 'subchapter-dwell', chapterId: content.chapterId, subchapterId: a, durationMs: 12_000 + phase * 900 },
      { kind: 'subchapter-dwell', chapterId: content.chapterId, subchapterId: b, durationMs: 6_000 + phase * 500 },
      {
        kind: 'model-view',
        modelId: content.modelId,
        durationMs: 8_000 + phase * 700,
        rot: phase,
        zoom: phase % 4,
        tex: 0,
      },
    ],
  };
}

/** The number of `subchapter-dwell` events in a batch of learningBatch (what /me/data must count afterwards). */
export const DWELL_PER_BATCH = 2;

/** A 32-bit deterministic generator (mulberry32): the volume seed is the same for the same arguments. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * `perLearner` stored statements of learner `k` (an already computed learner key, never a subject) spread over the last
 * `days` days before `now`, in the shape of `analytics_statements` (packages/service-kit learningStatementSchema plus
 * `_id`, `stored`): chapter openings, subchapter readings and dwell, model views. The objects are real ids of the stack's
 * content (`content`), so the aggregations treat them as any other record. Dates as `Date`; the caller serialises.
 */
export function volumeStatements(k, content, perLearner, { now, days = 330, seed = 1, release = '0.0.0' }) {
  const next = rng(seed);
  const span = days * 86_400_000;
  const out = [];
  for (let i = 0; i < perLearner; i++) {
    const ts = new Date(now.getTime() - Math.floor(next() * span));
    const sub = content.subchapterIds[Math.floor(next() * content.subchapterIds.length)];
    const pick = next();
    let body;
    if (pick < 0.15)
      body = { v: 'experienced', o: { t: 'chapter', id: content.chapterId }, c: { chapterId: content.chapterId } };
    else if (pick < 0.3)
      body = {
        v: 'completed',
        o: { t: 'subchapter', id: sub, p: content.chapterId },
        c: { chapterId: content.chapterId },
      };
    else if (pick < 0.8)
      body = {
        v: 'experienced',
        o: { t: 'subchapter', id: sub, p: content.chapterId },
        r: { durationMs: 1_000 + Math.floor(next() * 600_000) },
        c: { chapterId: content.chapterId },
      };
    else
      body = {
        v: 'interacted',
        o: { t: 'model', id: content.modelId },
        r: { durationMs: 1_000 + Math.floor(next() * 300_000), rot: Math.floor(next() * 40), zoom: 2, tex: 0 },
        c: { modelId: content.modelId, modelVersion: content.modelVersion },
      };
    const src =
      body.v === 'experienced' && body.o.t === 'subchapter' ? 'client' : body.v === 'interacted' ? 'client' : 'server';
    out.push({
      _id: `vol-${seed}-${i}`,
      k,
      ...body,
      c: { ...body.c, src, rel: release },
      ts,
      stored: ts,
    });
  }
  return out;
}
