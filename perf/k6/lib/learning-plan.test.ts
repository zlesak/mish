// The learning load model (AN-10) against the server's own rules: every batch k6 sends must pass the strict ingest schema
// of apps/api (a load test of the 400 path would measure nothing), stay within the per-user and per-process limits, and
// every synthetic stored statement must pass the kit's closed statement schema with the server's pseudonym.
import { describe, expect, it } from 'vitest';
import { learningBatchSchema, LEARNING_MAX_EVENTS } from '../../../apps/api/src/modules/analytics/ingest/schema.ts';
import { LEARNING_LIMIT_DEFAULTS } from '../../../apps/api/src/modules/analytics/ingest/rate-limit.ts';
import { MAX_STORED_DURATION_MS } from '../../../apps/api/src/modules/analytics/ingest/ingest.service.ts';
import { learnerKey } from '../../../packages/service-kit/src/learning/learner-key.ts';
import { learningStatementSchema } from '../../../packages/service-kit/src/learning/statement.ts';
import { envValue, learnerKeyOf, toEjson } from '../learning-volume.ts';
import {
  DWELL_PER_BATCH,
  LEARNING_MODEL,
  batchesPerStudent,
  expectedBatchRate,
  firstBatchOffsetS,
  learningBatch,
  volumeStatements,
} from './learning-plan.js';

const content = {
  chapterId: 'chapter-1',
  subchapterIds: ['koule', 'valec', 'kuzel'],
  modelId: 'model-1',
  modelVersion: 2,
};
const indexes = Array.from({ length: LEARNING_MODEL.users }, (_, i) => i);

describe('learning load model (PLAN-AN §5)', () => {
  it('is 300 students, one batch per 30 s for 10 min: 10 batches/s', () => {
    expect(LEARNING_MODEL).toMatchObject({ users: 300, batchPeriodS: 30, runS: 600 });
    expect(expectedBatchRate()).toBe(10);
  });

  it('spreads the first batches over one period and sends 20-21 batches per student', () => {
    const offsets = indexes.map((i) => firstBatchOffsetS(i, 300));
    expect(Math.min(...offsets)).toBe(0);
    expect(Math.max(...offsets)).toBeLessThan(30);
    for (const i of indexes) expect([20, 21]).toContain(batchesPerStudent(i, 300));
  });

  it('every batch passes the strict ingest schema and holds the dwell events it says', () => {
    for (const i of [0, 1, 150, 299])
      for (let round = 0; round < 21; round++) {
        const batch = learningBatch('2026.12.11-577e16a', content, i, round);
        expect(learningBatchSchema.safeParse(batch).success).toBe(true);
        expect(batch.events.length).toBeLessThanOrEqual(LEARNING_MAX_EVENTS);
        expect(batch.events.filter((e) => e.kind === 'subchapter-dwell')).toHaveLength(DWELL_PER_BATCH);
        expect(new TextEncoder().encode(JSON.stringify(batch)).length).toBeLessThan(8 * 1024);
      }
  });

  it('stays below the per-user and per-process caps of the ingest (AN-043), so no 429 is the app limit', () => {
    const perBatch = learningBatch('1.0.0', content, 0, 0).events.length;
    const perMinutePerUser = (60 / LEARNING_MODEL.batchPeriodS) * perBatch;
    expect(perMinutePerUser).toBeLessThan(LEARNING_LIMIT_DEFAULTS.perUser);
    expect(perMinutePerUser * LEARNING_MODEL.users).toBeLessThan(LEARNING_LIMIT_DEFAULTS.perProcess);
  });
});

describe('volume seed (perf/k6/learning-volume.ts)', () => {
  const now = new Date('2026-12-11T12:00:00Z');

  it('computes the pseudonym exactly as the server', () => {
    expect(learnerKeyOf('sub-1', 'x'.repeat(40))).toBe(learnerKey('sub-1', 'x'.repeat(40)));
  });

  it('writes statements of the closed schema, inside the retention, deterministic', () => {
    const k = learnerKey('sub-1', 'x'.repeat(40));
    const docs = volumeStatements(k, content, 500, { now, seed: 3, release: '2026.12.11-577e16a' });
    expect(docs).toHaveLength(500);
    for (const { _id, stored, ...statement } of docs) {
      expect(learningStatementSchema.safeParse(statement).success, JSON.stringify(statement)).toBe(true);
      expect(_id).toMatch(/^vol-3-\d+$/);
      expect(stored).toEqual(statement.ts);
      expect(now.getTime() - statement.ts.getTime()).toBeLessThan(395 * 86_400_000);
      // the server stores at most 30 min per record (AN-045); a longer synthetic one would skew the reading sums
      expect(statement.r?.durationMs ?? 0).toBeLessThanOrEqual(MAX_STORED_DURATION_MS);
    }
    expect(volumeStatements(k, content, 500, { now, seed: 3 })).toEqual(
      volumeStatements(k, content, 500, { now, seed: 3 }),
    );
    expect(new Set(docs.map((d) => d.v)).size).toBeGreaterThanOrEqual(3);
  });

  it('serialises dates as Extended JSON and reads the key from a dotenv file', () => {
    const [doc] = volumeStatements('a'.repeat(22), content, 1, { now, seed: 1 });
    const line = JSON.parse(toEjson(doc!)) as { ts: { $date: string }; stored: { $date: string } };
    expect(line.ts.$date).toBe(doc!.ts.toISOString());
    expect(line.stored.$date).toBe(doc!.ts.toISOString());
    expect(envValue('A=1\nANALYTICS_LEARNER_KEY=old\nANALYTICS_LEARNER_KEY=new\n', 'ANALYTICS_LEARNER_KEY')).toBe(
      'new',
    );
  });
});
