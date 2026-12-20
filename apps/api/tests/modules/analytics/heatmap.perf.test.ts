import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { LearningStatement } from '@mish/service-kit';
import { ciMs } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { runMigrations } from '../../../src/migrations/run-migrations';
import { heatmapMatch, selectionHeatmap, type HeatmapScope } from '../../../src/modules/analytics/heatmap';
import { STATEMENTS_COLLECTION } from '../../../src/modules/analytics/statements';

// PV-9 performance (PLAN-PV1-DETAIL "výkon nad seedem 1 M záznamů p95 < 300 ms", explain with the index): the heatmap of
// one texture version over a collection of one million statements, with the real indexes of the migrations. The model
// asked about has picks of 2 textures in 3 versions and 2 contexts; the version asked about holds ~2 % of the collection.

const TOTAL = 1_000_000;
const LEARNERS = 400;
const PICKS_PER_LEARNER = 25; // 10 000 picks in the texture version asked about
const RUNS = 30;

let t: TestDatabase;
const p95 = (ms: number[]) => [...ms].sort((a, b) => a - b)[Math.ceil(ms.length * 0.95) - 1]!;
const now = Date.now() - 2 * 86_400_000; // stored two days ago: before the daily cut-off
const scope: HeatmapScope = {
  modelId: 'm0',
  textureId: 'tx0',
  modelVersion: 3,
  before: new Date(),
  lastDay: new Date().toISOString().slice(0, 10),
};

async function seed(): Promise<number> {
  const coll = t.db.collection<LearningStatement>(STATEMENTS_COLLECTION);
  let n = 0;
  let batch: LearningStatement[] = [];
  const flush = async () => {
    if (batch.length === 0) return;
    await coll.insertMany(batch, { ordered: false });
    n += batch.length;
    batch = [];
  };
  const push = (d: Omit<LearningStatement, '_id' | 'stored'>) => {
    batch.push({ ...d, _id: `p-${n + batch.length}`, stored: new Date(now) });
  };
  const uv = (i: number): [number, number] => [((i * 37) % 257) / 256, ((i * 101) % 257) / 256];
  // The model m0: picks of the asked texture/version/context and of its neighbours (other texture, older versions, a quiz).
  for (const texture of ['tx0', 'tx1'])
    for (const version of [1, 2, 3])
      for (const quizId of [null, 'qz0']) {
        for (let l = 0; l < LEARNERS; l++) {
          const k = `k${String(l).padStart(5, '0')}`.padEnd(22, 'x');
          for (let p = 0; p < PICKS_PER_LEARNER; p++)
            push({
              k,
              v: 'interacted',
              o: { t: 'model-area', id: texture, p: 'm0' },
              r: { uv: uv(l * PICKS_PER_LEARNER + p) },
              c: {
                src: 'client',
                rel: 'perf',
                modelId: 'm0',
                modelVersion: version,
                ...(quizId === null ? {} : { quizId }),
              },
              ts: new Date(now),
            });
          if (batch.length >= 20_000) await flush();
        }
      }
  await flush();
  // Filler up to a million: picks of other models and other records, so the collection really is that big.
  for (let i = 0; n + batch.length < TOTAL; i++) {
    const model = `m${1 + (i % 200)}`;
    push(
      i % 2 === 0
        ? {
            k: `filler${i % 5000}`.padEnd(22, 'x'),
            v: 'interacted',
            o: { t: 'model-area', id: 'tx0', p: model },
            r: { uv: uv(i) },
            c: { src: 'client', rel: 'perf', modelId: model, modelVersion: 3 },
            ts: new Date(now),
          }
        : {
            k: `filler${i % 5000}`.padEnd(22, 'x'),
            v: 'experienced',
            o: { t: 'subchapter', id: `s${i % 10}`, p: `ch${i % 1000}` },
            r: { durationMs: 1000 },
            c: { src: 'client', rel: 'perf' },
            ts: new Date(now),
          },
    );
    if (batch.length >= 20_000) await flush();
  }
  await flush();
  return n;
}

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  await runMigrations({ url: t.url });
}, 600_000);
afterAll(async () => {
  await t?.close();
});

describe('PV-9 heatmap performance over one million statements', () => {
  it(
    `one texture version: p95 under ${ciMs(300)} ms, read through model_area_heatmap`,
    { timeout: 600_000 },
    async () => {
      const size = await seed();
      expect(size).toBeGreaterThanOrEqual(TOTAL);
      const excluded = ['k00001'.padEnd(22, 'x')];
      await selectionHeatmap(t.db, scope, excluded); // warm
      const times: number[] = [];
      for (let i = 0; i < RUNS; i++) {
        const start = performance.now();
        await selectionHeatmap(t.db, scope, excluded);
        times.push(performance.now() - start);
      }
      const ms = p95(times);
      const result = await selectionHeatmap(t.db, scope, excluded);
      const explained = (await t.db
        .collection(STATEMENTS_COLLECTION)
        .find(heatmapMatch(scope, excluded))
        .explain('executionStats')) as {
        queryPlanner: { winningPlan: unknown };
        executionStats: { totalDocsExamined: number; totalKeysExamined: number };
      };
      console.log(
        `PV-9 perf (1 M statements): heatmap p95 ${ms.toFixed(1)} ms; ${result.cells.length} cells, ` +
          `${result.learnerCount} learners; keys ${explained.executionStats.totalKeysExamined}, ` +
          `docs ${explained.executionStats.totalDocsExamined}`,
      );
      // The work was real: every learner but the objector, and the cells of the grid.
      expect(result.learnerCount).toBe('50+'); // LEARNERS - 1, banded
      expect(result.cells.length).toBeGreaterThan(100);
      // Only the asked version's picks are read (10 000), not the model's 120 000 or the collection.
      expect(JSON.stringify(explained.queryPlanner.winningPlan)).toContain('model_area_heatmap');
      expect(explained.executionStats.totalDocsExamined).toBeLessThanOrEqual(LEARNERS * PICKS_PER_LEARNER);
      expect(ms).toBeLessThan(ciMs(300));
    },
  );
});
