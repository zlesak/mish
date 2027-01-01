// `seed:pv1` (PV-15): data the exit of "Po v1" (features/exit-pv1.feature, docs/history/pv1-exit.md) cannot get from
// the two real students of the test realm. Like `seed:analytics` (lib/seed-analytics.ts) it uses the synthetic students
// `k6-student-*` (perf/k6/create-users.sh) through the real API of the deployed release; nothing is written into the
// database except the one move of `backdateAreaPicks` (the heatmap shows only picks before today's midnight).
//
// What it builds, as alice (names end with "(exit Po v1)"; idempotent: a complete seed is found by name and reused):
// - the published model "Heatmapa výběrů (exit Po v1)" (fixtures/models): 5 synthetic students (031–035) picked the
//   areas texture at UV 0,3 × 0,7 ("Severní pól", cell 9,22), 4 others (036–039) at 0,5 × 0,5 – so the heatmap has
//   exactly one cell of ≥ 5 different pseudonyms (AN-067, S4) and the one of 4 stays hidden; 9 students = band 5–9;
// - the published chapter "Dosah čtyř čtenářů (exit Po v1)": 4 synthetic students (041–044) opened it (reading progress,
//   T1 through the outbox), so its reach is below the threshold and `learnerCount` must be `null` (R91, S10).
// The other students of the exits keep their own numbers: seed:analytics 001–014, heatmapa.feature 021–029.
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { APIRequestContext } from '@playwright/test';
import { apiAs, createModelViaApi } from './api';
import { apiAsSynthetic, seedAreaSelections, synthetic, withSeedLock } from './seed-analytics';
import { readSeed, writeSeed } from './seed';
import { backdateAreaPicks, mongoEval } from './stack-db';

export const PV1_SEED = {
  heatmapModel: 'Heatmapa výběrů (exit Po v1)',
  reachChapter: 'Dosah čtyř čtenářů (exit Po v1)',
  subchapters: ['Mozeček', 'Mozkový kmen', 'Koncový mozek'] as const,
  subchapterIds: ['pv1a', 'pv1b', 'pv1c'] as const,
  /** The one cell of ≥ 5 (0-based column, row of the 32 × 32 grid) and its band; the texture's band of 9 students. */
  cell: { x: 9, y: 22, band: '5-9' },
  readers: 4,
} as const;

/** Synthetic students of the seed (0-based indexes of `synthetic`). */
const PICKS = [
  { uv: [0.3, 0.7] as const, students: 5, from: 30 },
  { uv: [0.5, 0.5] as const, students: 4, from: 35 },
];
const READER_FROM = 40;

export interface Pv1Seed {
  heatmap: { modelId: string; textureId: string };
  reach: { chapterId: string; name: string };
}

interface Heatmap {
  learnerCount: string | null;
  cells: { x: number; y: number; learners: string }[];
}

async function ok<T>(response: Awaited<ReturnType<APIRequestContext['get']>>, what: string): Promise<T> {
  if (!response.ok()) throw new Error(`${what}: ${response.status()} ${await response.text()}`);
  return (response.status() === 204 || response.status() === 202 ? undefined : await response.json()) as T;
}

async function findByExactName(api: APIRequestContext, listing: string, name: string): Promise<string | null> {
  const page = await ok<{ elements: { id: string; name: string }[] }>(
    await api.get(`/api/${listing}?name=${encodeURIComponent(name)}&size=100`),
    `find ${name}`,
  );
  return page.elements.find((e) => e.name === name)?.id ?? null;
}

export const heatmapPath = (seed: Pv1Seed['heatmap']) =>
  `/api/analytics/models/${seed.modelId}/selection-heatmap?textureId=${seed.textureId}`;

/** The seeded cell is there (whether the cell of 4 stays hidden is the exit's assertion, not the seed's). */
const complete = (heatmap: Heatmap) =>
  heatmap.learnerCount === PV1_SEED.cell.band &&
  heatmap.cells.some((c) => c.x === PV1_SEED.cell.x && c.y === PV1_SEED.cell.y);

async function heatmapSeed(alice: APIRequestContext): Promise<Pv1Seed['heatmap']> {
  const modelId =
    (await findByExactName(alice, 'models', PV1_SEED.heatmapModel)) ??
    (await createModelViaApi(alice, { name: PV1_SEED.heatmapModel, publish: true }));
  const model = await ok<{ otherTextures?: { id?: string; name?: string }[] }>(
    await alice.get(`/api/models/${modelId}`),
    'heatmap model',
  );
  const textureId = model.otherTextures?.find((t) => t.name === 'Oblasti')?.id;
  if (!textureId) throw new Error('seed:pv1: the heatmap model has no areas texture "Oblasti"');
  const seed = { modelId, textureId };
  if (complete(await ok<Heatmap>(await alice.get(heatmapPath(seed)), 'heatmap'))) return seed;
  // A student who picks again stays one learner of the cell, so a broken earlier run is simply topped up.
  await seedAreaSelections(seed, PICKS);
  // The daily cut-off (midnight Europe/Prague, PV-9 round 3): the picks are moved two days back, as in heatmapa.feature.
  backdateAreaPicks(modelId);
  const heatmap = await ok<Heatmap>(await alice.get(heatmapPath(seed)), 'heatmap');
  if (!complete(heatmap)) throw new Error(`seed:pv1: unexpected heatmap ${JSON.stringify(heatmap)}`);
  return seed;
}

/** Distinct pseudonyms with a record of the chapter (the branches of analytics/reach.ts `reachMatch`). */
export function chapterLearners(chapterId: string): number {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(chapterId)) throw new Error(`bad chapter id ${chapterId}`);
  return mongoEval<number>(
    `return db.analytics_statements.distinct('k', { $or: [` +
      `{ 'o.t': 'chapter', 'o.id': '${chapterId}', v: 'experienced' }, { 'o.t': 'subchapter', 'o.p': '${chapterId}' }` +
      `] }).length;`,
  );
}

async function reachSeed(alice: APIRequestContext): Promise<Pv1Seed['reach']> {
  const name = PV1_SEED.reachChapter;
  let chapterId = await findByExactName(alice, 'chapters', name);
  if (!chapterId) {
    const blocks = PV1_SEED.subchapters.flatMap((title, i) => [
      { id: PV1_SEED.subchapterIds[i], type: 'header', data: { text: title, level: 1 } },
      { id: `pv1-odstavec${i + 1}`, type: 'paragraph', data: { text: `Text podkapitoly ${i + 1} pro exit Po v1.` } },
    ]);
    const created = await ok<{ id: string; version: number }>(
      await alice.post('/api/chapters', {
        headers: { 'Idempotency-Key': randomUUID() },
        data: { name, content: { blocks }, mainModelId: readSeed().model },
      }),
      'create reach chapter',
    );
    await ok(
      await alice.post(`/api/chapters/${created.id}/publish`, {
        data: { version: created.version, access: { audience: 'all-authenticated' } },
      }),
      'publish reach chapter',
    );
    chapterId = created.id;
  }
  if (chapterLearners(chapterId) !== PV1_SEED.readers) {
    for (let i = 0; i < PV1_SEED.readers; i++) {
      const student = await apiAsSynthetic(synthetic(READER_FROM + i));
      try {
        // Opening the chapter (AN-010): the first progress write of each reader.
        await ok(
          await student.put(`/api/chapters/${chapterId}/reading-progress`, {
            data: { subchapterId: PV1_SEED.subchapterIds[0], read: true },
          }),
          'reading progress',
        );
      } finally {
        await student.dispose();
      }
    }
    // T1 records arrive through the outbox (eventual).
    const until = Date.now() + 60_000;
    while (chapterLearners(chapterId) !== PV1_SEED.readers) {
      if (Date.now() > until)
        throw new Error(
          `seed:pv1: ${chapterLearners(chapterId)} readers of the reach chapter, not ${PV1_SEED.readers}`,
        );
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
  return { chapterId, name };
}

/** Ensures `seed:pv1` (see the file header) and returns its ids; parallel workers wait for one another. */
export async function ensurePv1Seed(): Promise<Pv1Seed> {
  return withSeedLock(
    async () => {
      const alice = await apiAs('alice');
      try {
        const seed = { heatmap: await heatmapSeed(alice), reach: await reachSeed(alice) };
        writeSeed('pv1', seed.heatmap.modelId);
        return seed;
      } finally {
        await alice.dispose();
      }
    },
    path.resolve(import.meta.dirname, '../.auth/seed-pv1.lock'),
  );
}
