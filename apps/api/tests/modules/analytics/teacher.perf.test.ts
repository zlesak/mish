import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { LearningStatement } from '@mish/service-kit';
import { ciMs } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { runMigrations } from '../../../src/migrations/run-migrations';
import { modelProblemAreas } from '../../../src/modules/analytics/areas';
import { chapterReach } from '../../../src/modules/analytics/reach';
import { STATEMENTS_COLLECTION } from '../../../src/modules/analytics/statements';
import { quizStudyImpact } from '../../../src/modules/analytics/study-impact';

// AN-5 performance (PLAN-AN §5, DETAIL: "výkon BE nad seedem 1 M záznamů p95 < 300 ms"): the three aggregates over a
// collection of one million statements, with the real indexes of the migrations. The one chapter (or quiz, or model)
// asked about holds ~1 % of them: the cost must follow what is asked about, not the size of the collection.

const TOTAL = 1_000_000;
const CHAPTERS = 50;
const SUBS = 10;
const LEARNERS = 400; // per chapter: opened + SUBS x (completed + dwell) = 21 statements per learner -> ~8 400 per chapter
const RUNS = 30;

let t: TestDatabase;
const outline = Array.from({ length: SUBS }, (_, i) => ({ id: `s${i}`, title: `Podkapitola ${i}` }));
const p95 = (ms: number[]) => [...ms].sort((a, b) => a - b)[Math.ceil(ms.length * 0.95) - 1]!;
const now = Date.now() + 3_600_000;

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
  const ctx = { src: 'server' as const, rel: 'perf' };
  for (let c = 0; c < CHAPTERS && n + batch.length < TOTAL; c++) {
    for (let l = 0; l < LEARNERS; l++) {
      const k = `k${String(c).padStart(3, '0')}${String(l).padStart(5, '0')}`.padEnd(22, 'x');
      push({
        k,
        v: 'experienced',
        o: { t: 'chapter', id: `ch${c}` },
        c: { ...ctx, chapterId: `ch${c}` },
        ts: new Date(now),
      });
      for (let s = 0; s < SUBS; s++) {
        push({
          k,
          v: 'completed',
          o: { t: 'subchapter', id: `s${s}`, p: `ch${c}` },
          c: { ...ctx, chapterId: `ch${c}` },
          ts: new Date(now + s),
        });
        push({
          k,
          v: 'experienced',
          o: { t: 'subchapter', id: `s${s}`, p: `ch${c}` },
          r: { durationMs: 1000 + s * l },
          c: { ...ctx, chapterId: `ch${c}` },
          ts: new Date(now + s),
        });
      }
      if (batch.length >= 20_000) await flush();
    }
  }
  // Quiz attempts of the chapter 0 (study and result): 400 students, and quiz completions with 20 texture answers.
  for (let q = 0; q < 3; q++) {
    for (let l = 0; l < LEARNERS; l++) {
      const k = `k${String(0).padStart(3, '0')}${String(l).padStart(5, '0')}`.padEnd(22, 'x');
      push({
        k,
        v: 'attempted',
        o: { t: 'quiz', id: `qz${q}` },
        c: { ...ctx, quizId: `qz${q}`, chapterId: 'ch0', attempt: 1 },
        ts: new Date(now + 100),
      });
      push({
        k,
        v: 'completed',
        o: { t: 'quiz', id: `qz${q}` },
        r: {
          completion: 'submitted',
          score: (l % 10) / 10,
          q: Array.from({ length: 20 }, (_, i) => ({
            id: `qq${q}-${i}`,
            o: (i + l) % 3 === 0 ? 'incorrect' : 'correct',
            key: [`area-${i % 10}`],
            resp: ['area-x'],
          })),
        },
        c: { ...ctx, quizId: `qz${q}`, chapterId: 'ch0', attempt: 1 },
        ts: new Date(now + 200),
      });
    }
  }
  await flush();
  // Filler up to a million: other learners' records of other chapters, so the collection really is that big.
  for (let c = CHAPTERS; n + batch.length < TOTAL; c++) {
    push({
      k: `filler${n}`.padEnd(22, 'x'),
      v: 'experienced',
      o: { t: 'subchapter', id: `s${n % SUBS}`, p: `fill${c % 1000}` },
      r: { durationMs: 1000 },
      c: { src: 'client', rel: 'perf' },
      ts: new Date(now),
    });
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

describe('AN-5 performance over one million statements', () => {
  it(`reach, areas and study impact: p95 under ${ciMs(300)} ms`, { timeout: 600_000 }, async () => {
    const size = await seed();
    expect(size).toBeGreaterThanOrEqual(TOTAL);
    const measure = async (run: () => Promise<unknown>): Promise<number> => {
      await run(); // warm
      const times: number[] = [];
      for (let i = 0; i < RUNS; i++) {
        const start = performance.now();
        await run();
        times.push(performance.now() - start);
      }
      return p95(times);
    };
    const questions = Array.from({ length: 20 }, (_, i) => ({
      quizId: 'qz0',
      questionId: `qq0-${i}`,
      textureId: 't1',
    }));
    const reach = await measure(() => chapterReach(t.db, 'ch0', outline, []));
    const areas = await measure(() => modelProblemAreas(t.db, 'm1', questions, async () => null, []));
    const study = await measure(() =>
      quizStudyImpact(
        t.db,
        'qz0',
        'ch0',
        outline.map((s) => s.id),
        [],
      ),
    );
    console.log(
      `AN-5 perf (1 M statements): reach p95 ${reach.toFixed(1)} ms, areas p95 ${areas.toFixed(1)} ms, study p95 ${study.toFixed(1)} ms`,
    );
    // Sanity of the numbers behind the timing: the work was real.
    expect((await chapterReach(t.db, 'ch0', outline, [])).learnerCount).toBe(LEARNERS);
    // The reading query of the study impact must walk the chapter's records, not every chapter's (it once picked the
    // `{o.id, v}` index: 200 000 keys examined here).
    const keys = Array.from({ length: LEARNERS }, (_, l) => `k000${String(l).padStart(5, '0')}`.padEnd(22, 'x'));
    const explained = (await t.db
      .collection(STATEMENTS_COLLECTION)
      .aggregate([
        { $match: { 'o.t': 'subchapter', 'o.p': 'ch0', v: 'completed', k: { $in: keys } } },
        { $group: { _id: { k: '$k', s: '$o.id' }, ts: { $min: '$ts' } } },
      ])
      .explain('executionStats')) as {
      stages?: { $cursor?: { executionStats?: { totalDocsExamined: number } } }[];
      executionStats?: { totalDocsExamined: number };
    };
    const stats = explained.stages?.[0]?.$cursor?.executionStats ?? explained.executionStats;
    expect(stats?.totalDocsExamined).toBeLessThan(20_000);
    for (const ms of [reach, areas, study]) expect(ms).toBeLessThan(ciMs(300));
  });
});
