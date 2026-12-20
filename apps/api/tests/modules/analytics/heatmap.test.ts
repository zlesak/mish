import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { parse } from 'yaml';
import { cellCases, loadMatrix, ServiceKitModule, type CellCase, type LearningStatement } from '@mish/service-kit';
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { defaultFlagValues } from '@mish/flags';
import { configureApp, createExpress } from '../../../src/configure-app';
import { runMigrations } from '../../../src/migrations/run-migrations';
import { FlagsModule } from '../../../src/modules/flags';
import {
  HEATMAP_GRID,
  HEATMAP_MIN_LEARNERS,
  heatmapBand,
  heatmapCutoff,
  heatmapMatch,
  selectionHeatmap,
} from '../../../src/modules/analytics/heatmap';
import {
  SelectionHeatmapController,
  SelectionHeatmapLoader,
  SelectionHeatmapSources,
} from '../../../src/modules/analytics/heatmap.controller';
import { PREFERENCES_COLLECTION, STATEMENTS_COLLECTION } from '../../../src/modules/analytics/statements';

// PV-9 (#326, ADR 0009 R90; AN-066…AN-069): the heatmap of area selections over one texture of a model, from seeded
// `area-select` statements (`interacted` `model-area`, T2). Real guard, real matrix, real Mongo with the real migrations;
// the model facts and the clock are a fake of the port the heatmap owns. Privacy first: a cell only with >= 5 different
// learners without an objection, the texture's learner count null below 5, nothing of one learner in the answer; only
// picks stored before midnight (Europe/Prague) of today, and counts only in bands (round 3, DEVCR-PV-9 MAJOR-1: polling
// before and after one student's session gave that student's cells); the quiz context is not offered (planned).

const repoRoot = path.resolve(__dirname, '../../../../..');
const matrix = loadMatrix();

const MODEL = 'm1';
const TEXTURE = 'tx-oblasti';
const OTHER_TEXTURE = 'tx-jine';

/** "Now" of the tests: 14. 12. 2026 10:00 in Prague (CET); the cut-off is 14. 12. 00:00 Prague = 13. 12. 23:00 UTC. */
const NOW = new Date('2026-12-14T09:00:00Z');
const CUTOFF = new Date('2026-12-13T23:00:00Z');
const YESTERDAY = new Date('2026-12-13T12:00:00Z');
const TODAY = new Date('2026-12-14T08:00:00Z');
const DAY = 86_400_000;

class FakeSources extends SelectionHeatmapSources {
  models = new Map<string, { ownerId: string | null; version: number; textureIds: string[] }>();
  clock = NOW;
  async model(id: string) {
    return this.models.get(id) ?? null;
  }
  now() {
    return this.clock;
  }
}

let t: TestDatabase;
let app: INestApplication;
let issuer: Awaited<ReturnType<typeof createTestIssuer>>;
const sources = new FakeSources();

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  await runMigrations({ url: t.url });
  issuer = await createTestIssuer();
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({ MONGO_URL: t.url, WORKERS_ENABLED: 'false' }),
        matrix,
        keys: issuer.keys,
        logger: captureLogger().logger,
      }),
      FlagsModule.forRoot(defaultFlagValues()),
    ],
    controllers: [SelectionHeatmapController],
    providers: [SelectionHeatmapLoader, { provide: SelectionHeatmapSources, useValue: sources }],
  }).compile();
  app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.init();
});
afterAll(async () => {
  await app?.close();
  await t?.close();
});

beforeEach(async () => {
  await t.db.collection(STATEMENTS_COLLECTION).deleteMany({});
  await t.db.collection(PREFERENCES_COLLECTION).deleteMany({});
  sources.models = new Map([[MODEL, { ownerId: 'alice', version: 3, textureIds: [TEXTURE, OTHER_TEXTURE] }]]);
  sources.clock = NOW;
});

const http = () => request(app.getHttpServer());
const as = async (sub: string, roles: string[]) => ({ Authorization: `Bearer ${await issuer.token({ sub, roles })}` });
const alice = () => as('alice', ['student', 'teacher']);
const dana = () => as('dana', ['student', 'teacher']);
const admin = () => as('carol', ['student', 'admin']);
const bart = () => as('bart', ['student']);

const heatmap = async (who = alice(), query: Record<string, string> = { textureId: TEXTURE }, id = MODEL) =>
  http()
    .get(`/api/analytics/models/${id}/selection-heatmap`)
    .query(query)
    .set(await who);

// -------------------------------------------------------------------------------------------------- seeding
const key = (n: number) => `learner-${String(n).padStart(2, '0')}-aaaaaaaa`.slice(0, 22).padEnd(22, 'x');
const learners = (n: number, from = 1) => Array.from({ length: n }, (_, i) => key(from + i));
let seq = 0;
interface Pick {
  k: string;
  uv: [number, number];
  texture?: string;
  model?: string;
  version?: number;
  quizId?: string;
  /** When the server stored the pick; default yesterday (before the cut-off, so it counts). */
  stored?: Date;
}
async function seed(picks: Pick[]): Promise<void> {
  if (picks.length === 0) return;
  await t.db.collection<LearningStatement>(STATEMENTS_COLLECTION).insertMany(
    picks.map((p) => ({
      _id: `st-${++seq}`,
      stored: p.stored ?? YESTERDAY,
      k: p.k,
      v: 'interacted' as const,
      o: { t: 'model-area' as const, id: p.texture ?? TEXTURE, p: p.model ?? MODEL },
      r: { uv: p.uv },
      c: {
        src: 'client' as const,
        rel: 'test',
        modelId: p.model ?? MODEL,
        modelVersion: p.version ?? 3,
        ...(p.quizId === undefined ? {} : { quizId: p.quizId }),
      },
      ts: p.stored ?? YESTERDAY,
    })),
    { ordered: false },
  );
}
/** One pick of each learner at `uv` (cell floor(u·32), floor(v·32)). */
const picksAt = (ks: readonly string[], uv: [number, number], extra: Partial<Pick> = {}): Pick[] =>
  ks.map((k) => ({ k, uv, ...extra }));
const objection = (k: string) =>
  t.db.collection(PREFERENCES_COLLECTION).insertOne({ _id: k as never, objection: true, updated: new Date() });

// ------------------------------------------------------------------------------------------------ contract
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
ajv.addFormat('int32', true).addFormat('int64', true);
for (const file of ['common.yaml', 'analytics.yaml']) {
  ajv.addSchema({
    $id: `https://mish.test/api/${file}`,
    ...parse(fs.readFileSync(path.join(repoRoot, 'docs/api', file), 'utf8')),
  });
}
function expectShape(body: unknown): void {
  const validate = ajv.getSchema('https://mish.test/api/analytics.yaml#/components/schemas/ModelSelectionHeatmap');
  if (validate === undefined) throw new Error('no schema ModelSelectionHeatmap');
  expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
}
const EMPTY = {
  modelId: MODEL,
  textureId: TEXTURE,
  modelVersion: 3,
  grid: 32,
  lastDay: '2026-12-13',
  learnerCount: null,
  cells: [],
};
const cell = (x: number, y: number, learners: string) => ({ x, y, learners, areaId: null });

// ------------------------------------------------------------------------------------------------ AN-067
describe('getModelSelectionHeatmap: k >= 5 per cell (AN-067)', () => {
  it('the grid is 32 and the threshold 5 (R90)', () => {
    expect(HEATMAP_GRID).toBe(32);
    expect(HEATMAP_MIN_LEARNERS).toBe(5);
  });

  it('0 and 4 learners are `learnerCount: null` with no cell; 5 in one cell are that cell in the band 5-9', async () => {
    let res = await heatmap();
    expect(res.status).toBe(200);
    expect(res.body).toEqual(EMPTY);
    expectShape(res.body);
    const ks = learners(5);
    await seed(picksAt(ks.slice(0, 4), [0.3, 0.7]));
    res = await heatmap();
    expect(res.body).toEqual(EMPTY);
    expectShape(res.body);
    await seed(picksAt([ks[4]!], [0.3, 0.7]));
    res = await heatmap();
    expect(res.body).toEqual({ ...EMPTY, learnerCount: '5-9', cells: [cell(9, 22, '5-9')] });
    expectShape(res.body);
  });

  it('a cell counts different learners: one learner clicking a cell 10 times is one, 4 such learners are no cell', async () => {
    const ks = learners(4);
    await seed(
      ks.flatMap((k) =>
        picksAt(
          Array.from({ length: 10 }, () => k),
          [0.5, 0.5],
        ),
      ),
    );
    // A fifth learner elsewhere: the texture has 5 learners, the busy cell still only 4.
    await seed(picksAt([key(9)], [0.9, 0.1]));
    const res = await heatmap();
    expect(res.body).toEqual({ ...EMPTY, learnerCount: '5-9', cells: [] });
    expectShape(res.body);
  });

  it('a cell under 5 is left out next to bigger ones; cells by band (higher first), then row and column', async () => {
    await seed([
      ...picksAt(learners(6, 1), [0.01, 0.01]), // cell 0,0: 6 → 5-9
      ...picksAt(learners(5, 10), [0.99, 0.99]), // cell 31,31: 5 → 5-9
      ...picksAt(learners(4, 20), [0.5, 0.5]), // cell 16,16: 4 → left out
      ...picksAt(learners(10, 30), [0.99, 0.01]), // cell 31,0: 10 → 10-19, first
    ]);
    const res = await heatmap();
    expect(res.body).toEqual({
      ...EMPTY,
      learnerCount: '20-49',
      cells: [cell(31, 0, '10-19'), cell(0, 0, '5-9'), cell(31, 31, '5-9')],
    });
    expectShape(res.body);
  });

  it('within a band the order is row, then column – never the exact count (it would leak through the order)', async () => {
    await seed([
      ...picksAt(learners(9, 1), [0.01, 1.5 / 32]), // cell 0,1: 9 learners
      ...picksAt(learners(5, 20), [5.5 / 32, 0.01]), // cell 5,0: 5 learners
    ]);
    const res = await heatmap();
    expect((res.body as { cells: unknown[] }).cells).toEqual([cell(5, 0, '5-9'), cell(0, 1, '5-9')]);
  });

  it('the cell is floor(u·32), floor(v·32); u or v = 1 is the last cell (31), 0 the first', async () => {
    await seed([
      ...picksAt(learners(5, 1), [1, 0]),
      ...picksAt(learners(5, 10), [0, 1]),
      ...picksAt(learners(5, 20), [0.5, 31 / 32]),
    ]);
    const res = await heatmap();
    const cells = (res.body as { cells: { x: number; y: number }[] }).cells.map((c) => `${c.x},${c.y}`).sort();
    expect(cells).toEqual(['0,31', '16,31', '31,0']);
  });

  it('nothing of one learner leaves the server: no pseudonym, no time but the last day, no raw UV, no exact count', async () => {
    await seed(picksAt(learners(7), [0.25, 0.75]));
    const res = await heatmap();
    const text = JSON.stringify(res.body);
    for (const k of learners(7)) expect(text).not.toContain(k);
    expect(text).not.toContain('0.25');
    expect(text).not.toMatch(/T\d\d:/);
    expect(text).not.toContain('7');
    expect(Object.keys(res.body as object).sort()).toEqual([
      'cells',
      'grid',
      'lastDay',
      'learnerCount',
      'modelId',
      'modelVersion',
      'textureId',
    ]);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['last-modified']).toBeUndefined();
  });
});

// ------------------------------------------------------------------------------------------------ AN-068
describe('getModelSelectionHeatmap: objections (AN-068)', () => {
  it('5 learners in a cell, one with an objection: the cell and the count are gone', async () => {
    const ks = learners(5);
    await seed(picksAt(ks, [0.3, 0.3]));
    await objection(ks[2]!);
    const res = await heatmap();
    expect(res.body).toEqual(EMPTY);
  });

  it('6 learners, one with an objection: 5 are counted, in the cell and in the texture', async () => {
    const ks = learners(6);
    await seed(picksAt(ks, [0.3, 0.3]));
    await objection(ks[0]!);
    const res = await heatmap();
    expect(res.body).toMatchObject({ learnerCount: '5-9', cells: [cell(9, 9, '5-9')] });
  });
});

// ------------------------------------------------------------------------------------------------ AN-069
describe('getModelSelectionHeatmap: only the current version of the texture (AN-069)', () => {
  it('5 picks in v1 with the model in v3 are an empty heatmap; the same picks in v3 count', async () => {
    await seed(picksAt(learners(5), [0.3, 0.3], { version: 1 }));
    expect((await heatmap()).body).toEqual(EMPTY);
    await seed(picksAt(learners(5), [0.3, 0.3], { version: 3 }));
    expect((await heatmap()).body).toMatchObject({ learnerCount: '5-9', modelVersion: 3 });
  });

  it('picks of another texture or another model do not count', async () => {
    await seed([
      ...picksAt(learners(5), [0.3, 0.3], { texture: OTHER_TEXTURE }),
      ...picksAt(learners(5), [0.3, 0.3], { model: 'm2' }),
    ]);
    expect((await heatmap()).body).toEqual(EMPTY);
    expect((await heatmap(alice(), { textureId: OTHER_TEXTURE })).body).toMatchObject({
      textureId: OTHER_TEXTURE,
      learnerCount: '5-9',
    });
  });

  it('other records of the model (a view, an answered quiz) are not picks', async () => {
    await t.db.collection<LearningStatement>(STATEMENTS_COLLECTION).insertMany(
      learners(5).map((k, i) => ({
        _id: `view-${i}`,
        stored: YESTERDAY,
        k,
        v: 'interacted' as const,
        o: { t: 'model' as const, id: MODEL },
        r: { durationMs: 1000 },
        c: { src: 'client' as const, rel: 'test', modelId: MODEL, modelVersion: 3 },
        ts: YESTERDAY,
      })),
    );
    expect((await heatmap()).body).toEqual(EMPTY);
  });
});

// ------------------------------------------------------------------------------------------------ context
describe('getModelSelectionHeatmap: only the model context; the quiz context is planned (round 3)', () => {
  it('picks made in a quiz player never count in the model context', async () => {
    await seed([
      ...picksAt(learners(5, 1), [0.1, 0.1]),
      ...picksAt(learners(5, 10), [0.9, 0.9], { quizId: 'qz-alice' }),
    ]);
    expect((await heatmap()).body).toMatchObject({ learnerCount: '5-9', cells: [cell(3, 3, '5-9')] });
    expect((await heatmap(alice(), { textureId: TEXTURE, context: 'model' })).body).toMatchObject({
      cells: [cell(3, 3, '5-9')],
    });
  });

  it('`context=quiz` or a `quizId` is refused: 400 REQUEST_INVALID, code PLANNED, for the owner and the administrator', async () => {
    // Deferred (DEVCR-PV-9 MAJOR-1, option b): the quiz owner sees each attempt with its time (R49), so polling the
    // quiz context after an attempt would show that student's exploratory clicks.
    await seed(picksAt(learners(5), [0.5, 0.5], { quizId: 'qz-alice' }));
    for (const who of [alice, admin])
      for (const query of <Record<string, string>[]>[
        { textureId: TEXTURE, context: 'quiz', quizId: 'qz-alice' },
        { textureId: TEXTURE, context: 'quiz' },
        { textureId: TEXTURE, quizId: 'qz-alice' },
      ]) {
        const res = await heatmap(who(), query);
        expect(res.status, JSON.stringify(query)).toBe(400);
        expect(res.body.code).toBe('REQUEST_INVALID');
        expect(res.body.errors).toContainEqual(expect.objectContaining({ code: 'PLANNED' }));
        expect(JSON.stringify(res.body)).not.toContain('learnerCount');
      }
  });
});

// ------------------------------------------------------------------------------------- daily cut-off, bands
describe('getModelSelectionHeatmap: daily cut-off and bands (round 3, DEVCR-PV-9 MAJOR-1)', () => {
  it('bands: under 5 none; 5-9, 10-19, 20-49, 50+ with their edges', () => {
    const cases: [number, string | null][] = [
      [0, null],
      [4, null],
      [5, '5-9'],
      [9, '5-9'],
      [10, '10-19'],
      [19, '10-19'],
      [20, '20-49'],
      [49, '20-49'],
      [50, '50+'],
      [5000, '50+'],
    ];
    for (const [n, band] of cases) expect(heatmapBand(n), String(n)).toBe(band);
  });

  it('the cut-off is midnight Europe/Prague of today, across both DST changes', () => {
    const at = (now: string) => heatmapCutoff(new Date(now));
    expect(at('2026-12-14T09:00:00Z')).toEqual({ before: CUTOFF, lastDay: '2026-12-13' });
    // 00:30 in Prague is already the 14th; 23:59 Prague still the 13th.
    expect(at('2026-12-13T23:30:00Z').before).toEqual(CUTOFF);
    expect(at('2026-12-13T22:59:00Z').before).toEqual(new Date('2026-12-12T23:00:00Z'));
    // Summer time: midnight is 22:00 UTC.
    expect(at('2026-07-01T10:00:00Z')).toEqual({ before: new Date('2026-06-30T22:00:00Z'), lastDay: '2026-06-30' });
    // The DST days: the midnight before the change keeps the old offset.
    expect(at('2026-03-29T10:00:00Z').before).toEqual(new Date('2026-03-28T23:00:00Z'));
    expect(at('2026-10-25T10:00:00Z').before).toEqual(new Date('2026-10-24T22:00:00Z'));
    // 1 January: the last day is in the previous year.
    expect(at('2027-01-01T08:00:00Z')).toEqual({ before: new Date('2026-12-31T23:00:00Z'), lastDay: '2026-12-31' });
  });

  it('a pick stored at the cut-off belongs to today (left out); one a millisecond before counts', async () => {
    const ks = learners(5);
    await seed(picksAt(ks.slice(0, 4), [0.5, 0.5]));
    await seed(picksAt([ks[4]!], [0.5, 0.5], { stored: CUTOFF }));
    expect((await heatmap()).body).toEqual(EMPTY);
    await seed(picksAt([ks[4]!], [0.5, 0.5], { stored: new Date(CUTOFF.getTime() - 1) }));
    expect((await heatmap()).body).toMatchObject({ learnerCount: '5-9', cells: [cell(16, 16, '5-9')] });
  });

  // DEVCR-PV-9 probe P1: 11 learners; "jana" then clicks cell A (6 learners), cell C (4, hidden) and a lonely cell.
  // Before round 3 the diff of two answers was exactly her cells and "+1 learner".
  async function probeP1(): Promise<string> {
    await seed([
      ...picksAt(learners(6, 1), [0.1, 0.1]), // A = 3,3
      ...picksAt(learners(4, 10), [0.9, 0.9]), // C = 28,28
      ...picksAt([key(20)], [0.6, 0.2]), // lonely
    ]);
    const jana = key(30);
    return jana;
  }

  it('P1, same day: a student’s picks today change neither the answer nor its ETag', async () => {
    const jana = await probeP1();
    const before = await heatmap();
    expect(before.body).toEqual({ ...EMPTY, learnerCount: '10-19', cells: [cell(3, 3, '5-9')] });
    await seed([
      ...picksAt([jana], [0.1, 0.1], { stored: TODAY }),
      ...picksAt([jana], [0.9, 0.9], { stored: TODAY }),
      ...picksAt([jana], [0.4, 0.4], { stored: TODAY }),
    ]);
    const after = await heatmap();
    expect(after.body).toEqual(before.body);
    expect(after.headers['etag']).toBe(before.headers['etag']);
  });

  it('P1, next day: her picks show only as band steps (a hidden cell reaching 5), never as +1', async () => {
    const jana = await probeP1();
    const before = await heatmap();
    await seed([
      ...picksAt([jana], [0.1, 0.1], { stored: TODAY }),
      ...picksAt([jana], [0.9, 0.9], { stored: TODAY }),
      ...picksAt([jana], [0.4, 0.4], { stored: TODAY }),
    ]);
    sources.clock = new Date(NOW.getTime() + DAY);
    const next = await heatmap();
    // 11 → 12 learners and A 6 → 7: same bands; C 4 → 5: the cell appears in the lowest band (the threshold step).
    expect(next.body).toEqual({
      ...EMPTY,
      lastDay: '2026-12-14',
      learnerCount: '10-19',
      cells: [cell(3, 3, '5-9'), cell(28, 28, '5-9')],
    });
    expect((next.body as { learnerCount: unknown }).learnerCount).toBe(
      (before.body as { learnerCount: unknown }).learnerCount,
    );
    for (const c of (next.body as { cells: { learners: unknown }[] }).cells) expect(typeof c.learners).toBe('string');
  });

  it('P2: a returning learner changes nothing, today or the next day', async () => {
    const ks = learners(5);
    await seed(picksAt(ks, [0.5, 0.5]));
    const before = await heatmap();
    await seed(picksAt([ks[0]!], [0.5, 0.5], { stored: TODAY }));
    expect((await heatmap()).body).toEqual(before.body);
    sources.clock = new Date(NOW.getTime() + DAY);
    expect((await heatmap()).body).toEqual({ ...(before.body as object), lastDay: '2026-12-14' });
  });

  it('a band step over HTTP: 9 learners in a cell are 5-9, 10 are 10-19', async () => {
    await seed(picksAt(learners(9), [0.5, 0.5]));
    expect((await heatmap()).body).toMatchObject({ learnerCount: '5-9', cells: [cell(16, 16, '5-9')] });
    await seed(picksAt([key(40)], [0.5, 0.5]));
    expect((await heatmap()).body).toMatchObject({ learnerCount: '10-19', cells: [cell(16, 16, '10-19')] });
  });
});

// ------------------------------------------------------------------------------------------------ AN-066
describe('getModelSelectionHeatmap: who sees it (AN-066)', () => {
  it('owner and administrator 200; another teacher 403; a student 403 ROLE_REQUIRED; nobody signed in 401', async () => {
    await seed(picksAt(learners(5), [0.5, 0.5]));
    expect((await heatmap()).status).toBe(200);
    expect((await heatmap(admin())).status).toBe(200);
    const foreign = await heatmap(dana());
    expect(foreign.status).toBe(403);
    expect(foreign.body.code).toBe('NOT_PERMITTED');
    expect(JSON.stringify(foreign.body)).not.toContain('learnerCount');
    const student = await heatmap(bart());
    expect(student.status).toBe(403);
    expect(student.body.code).toBe('ROLE_REQUIRED');
    expect((await http().get(`/api/analytics/models/${MODEL}/selection-heatmap?textureId=${TEXTURE}`)).status).toBe(
      401,
    );
  });

  it('another teacher is 403 before the query is checked (AUTH-021): no 400 for a bad or missing textureId', async () => {
    expect((await heatmap(dana(), {})).status).toBe(403);
    expect((await heatmap(dana(), { textureId: '../x' })).status).toBe(403);
    expect((await heatmap(dana(), { textureId: TEXTURE, context: 'quiz', quizId: 'qz-alice' })).status).toBe(403);
  });

  it('an unknown model is 404; an unknown texture of the owner’s model 404; a malformed textureId 400', async () => {
    expect((await heatmap(alice(), { textureId: TEXTURE }, 'm-none')).status).toBe(404);
    expect((await heatmap(alice(), { textureId: 'tx-none' })).status).toBe(404);
    const bad = await heatmap(alice(), { textureId: '../x' });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('REQUEST_INVALID');
    expect((await heatmap(alice(), {})).status).toBe(400);
    expect((await heatmap(alice(), { textureId: TEXTURE, context: 'chapter' })).status).toBe(400);
  });

  it('a model without an owner: only the administrator', async () => {
    sources.models.set(MODEL, { ownerId: null, version: 3, textureIds: [TEXTURE] });
    expect((await heatmap()).status).toBe(403);
    expect((await heatmap(admin())).status).toBe(200);
  });
});

// -------------------------------------------------------------------------------------- matrix (generated)
const cases = cellCases(matrix, 'getModelSelectionHeatmap');

describe('getModelSelectionHeatmap: matrix cells (generated, model.read-selection-heatmap)', () => {
  it('has cases for every role', () => {
    expect(new Set(cases.map((c) => c.role))).toEqual(new Set(['student', 'teacher', 'admin']));
  });
  it.each(cases.map((c) => [c.name, c] as const))('%s', async (_, c: CellCase) => {
    const sub = `${c.role}-sub`;
    const facts = c.resource(sub);
    sources.models.set('m-case', { ownerId: facts.ownerId ?? null, version: 1, textureIds: [TEXTURE] });
    const res = await heatmap(as(sub, [c.role]), { textureId: TEXTURE }, 'm-case');
    if (c.expected.allowed || c.shadowedBy !== undefined) expect(res.status, JSON.stringify(res.body)).toBe(200);
    else expect(res.status, JSON.stringify(res.body)).toBe(c.expected.status);
  });
});

// -------------------------------------------------------------------------------------------- the index
describe('the heatmap query uses its index (migration 20261219000000)', () => {
  it('explain: an IXSCAN of `model_area_heatmap`, not a collection scan', async () => {
    await seed(picksAt(learners(5), [0.5, 0.5]));
    const plan = JSON.stringify(
      await t.db
        .collection(STATEMENTS_COLLECTION)
        .find(heatmapMatch({ modelId: MODEL, textureId: TEXTURE, modelVersion: 3, before: CUTOFF }, [key(99)]))
        .explain('queryPlanner'),
    );
    expect(plan).toContain('model_area_heatmap');
    expect(plan).not.toContain('COLLSCAN');
  });

  it('the aggregation is a function of the database, usable without HTTP (perf test)', async () => {
    await seed(picksAt(learners(5), [0.5, 0.5]));
    const res = await selectionHeatmap(
      t.db,
      { modelId: MODEL, textureId: TEXTURE, modelVersion: 3, before: CUTOFF, lastDay: '2026-12-13' },
      [],
    );
    expect(res.learnerCount).toBe('5-9');
  });
});
