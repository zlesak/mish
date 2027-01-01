import 'reflect-metadata';
import type { Readable } from 'node:stream';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { GridFSFile } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { defaultFlagValues } from '@mish/flags';
import {
  JOBS_COLLECTION,
  loadMatrix,
  OUTBOX_COLLECTION,
  QueueWorker,
  ServiceKitModule,
  type ScanVerdict,
  type VirusScanner,
} from '@mish/service-kit';
import { captureLogger, ciMs, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, withDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { configureApp, createExpress } from '../../../../src/configure-app';
import { runMigrations } from '../../../../src/migrations/run-migrations';
import { FlagsModule } from '../../../../src/modules/flags';
import { ModelsPublicApi } from '../../../../src/modules/models';
import {
  OperationsModule,
  OperationsService,
  type OperationResource,
  type OperationState,
} from '../../../../src/modules/operations';
import { CHAPTERS_COLLECTION, type ChapterDocument } from '../../../../src/modules/chapters/chapter';
import { ChaptersModule } from '../../../../src/modules/chapters/index';
import { ChapterTextSearch, OwnerDirectory } from '../../../../src/modules/chapters/ports';
import { CHAPTER_VERSIONS_COLLECTION } from '../../../../src/modules/chapters/versions/version';
import { IMPORT_FILES_BUCKET, IMPORTS_COLLECTION } from '../../../../src/modules/chapters/import/import-store';
import {
  IMPORT_OPTIONS,
  IMPORT_VIRUS_SCANNER,
  importOptionsSchema,
} from '../../../../src/modules/chapters/import/options';
import { failFinalWrite } from '../../../shared/final-write';
import { bookArchive, buildZip, manifest, PNG_1PX, type FixtureEntry } from './zip.fixture';

// PV-12 (#52, ADR 0009 R93, CH-040, CH-041): importChapterFromMoodle into an EXISTING chapter (`targetChapterId`,
// `targetVersion`, `mode`) on a Testcontainers Mongo replica set. The chapter's owner (or an admin, edit-others) in any
// state, over the expected version; permission and version checked when the operation starts AND when its result is
// written (S9); the write is an updateChapter save (rules, history, events, audit).

vi.setConfig({ testTimeout: 30_000 });

interface OperationDocument {
  _id: string;
  kind: string;
  state: OperationState;
  resource: OperationResource | null;
  result?: Record<string, unknown>;
  error: { code: string; params?: Record<string, unknown> } | null;
}

/** Clean scanner with a hook that runs while the job scans (= "during the import"). */
class HookScanner implements VirusScanner {
  during: (() => Promise<void>) | null = null;
  async scan(content: Readable | Buffer): Promise<ScanVerdict> {
    if (!Buffer.isBuffer(content)) for await (const _ of content);
    const hook = this.during;
    this.during = null;
    if (hook) await hook();
    return { verdict: 'clean' };
  }
}

const published = new Set(['m-pub', 'm-2', 'm-3']);
/** Runs once inside the next model lookup: in the job that is the save's validation, after its first permission check. */
const lookup = { during: null as (() => Promise<void>) | null };
const fakeModels: ModelsPublicApi = {
  getModelForQuiz: async () => null,
  getPublishedModels: async (ids) => ids.filter((id) => published.has(id)).map((id) => ({ id, name: id, version: 1 })),
  getAreas: async (id) => {
    const hook = lookup.during;
    lookup.during = null;
    if (hook) await hook();
    return ['m-pub', 'm-2', 'm-3', 'm-draft'].includes(id) ? {} : null;
  },
  findModelIdsByName: async () => [],
  getPictureIds: async () => new Map(),
  getModelNames: async (ids) => new Map(ids.map((id) => [id, `Model ${id}`])),
};

@Global()
@Module({
  providers: [{ provide: ChapterTextSearch, useValue: { matchChapterIds: async () => [] } }],
  exports: [ChapterTextSearch],
})
class FakeTextSearchModule {}

const scanner = new HookScanner();
const log = captureLogger();
let t: TestDatabase;
let app: INestApplication;
let issuer: TestIssuer;

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  await runMigrations({ url: withDatabase(inject('mongoUrl'), t.db.databaseName) });
  issuer = await createTestIssuer();
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({
          MONGO_URL: t.url,
          QUEUE_POLL_MS: '20',
          OUTBOX_POLL_MS: '20',
          QUEUE_MAX_CONCURRENCY: '4',
          CLEANUP_INTERVAL_S: '86400',
        }),
        matrix: loadMatrix(),
        logger: log.logger,
        keys: issuer.keys,
      }),
      FlagsModule.forRoot(defaultFlagValues()),
      OperationsModule,
      FakeTextSearchModule,
      ChaptersModule,
    ],
  })
    .overrideProvider(ModelsPublicApi)
    .useValue(fakeModels)
    .overrideProvider(OwnerDirectory)
    .useValue({ isTeacher: async () => true, displayNames: async () => new Map(), profiles: async () => new Map() })
    .overrideProvider(IMPORT_VIRUS_SCANNER)
    .useValue(scanner)
    .overrideProvider(IMPORT_OPTIONS)
    .useValue(importOptionsSchema.parse({ MOODLE_IMPORT_MAX_BYTES: String(4 * 1024 * 1024) }))
    .compile();
  app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.listen(0, '127.0.0.1');
});
afterAll(async () => {
  await app.close();
  await t.close();
});
beforeEach(async () => {
  scanner.during = null;
  lookup.during = null;
  published.add('m-2');
  for (const c of [
    CHAPTERS_COLLECTION,
    CHAPTER_VERSIONS_COLLECTION,
    IMPORTS_COLLECTION,
    'operations',
    JOBS_COLLECTION,
    OUTBOX_COLLECTION,
    `${IMPORT_FILES_BUCKET}.files`,
    `${IMPORT_FILES_BUCKET}.chunks`,
  ])
    await t.db.collection(c).deleteMany({});
});

const http = () => request(app.getHttpServer());
const auth = async (sub: string, roles: string[] = ['teacher']) => ({
  Authorization: `Bearer ${await issuer.token({ sub, roles })}`,
});
let keyN = 0;
const key = () => `target-key-${++keyN}-abcdef`;
const ops = () => t.db.collection<OperationDocument>('operations');
const chapters = () => t.db.collection<ChapterDocument>(CHAPTERS_COLLECTION);
const archives = () => t.db.collection<GridFSFile>(`${IMPORT_FILES_BUCKET}.files`);

const block = (id: string, type: 'header' | 'paragraph', text: string) =>
  type === 'header' ? { id, type, data: { text, level: 1 } } : { id, type, data: { text } };

/** alice's chapter: "Mozkovna" (model m-2), "Jiné" (model m-3) and a paragraph under each. */
async function aliceChapter(options: { publish?: boolean } = {}): Promise<ChapterDocument> {
  const created = await http()
    .post('/api/chapters')
    .set(await auth('alice'))
    .send({
      name: 'Lebka – moje',
      description: 'popis',
      mainModelId: 'm-pub',
      content: {
        blocks: [
          block('h-moz', 'header', 'Mozkovna'),
          block('p-moz', 'paragraph', 'Původní text mozkovny.'),
          block('h-jin', 'header', 'Jiné'),
          block('p-jin', 'paragraph', 'Původní jiný text.'),
        ],
      },
      subchapterModels: [
        { headingBlockId: 'h-moz', modelId: 'm-2' },
        { headingBlockId: 'h-jin', modelId: 'm-3' },
      ],
    });
  expect(created.status).toBe(201);
  if (options.publish) {
    const pub = await http()
      .post(`/api/chapters/${created.body.id}/publish`)
      .set(await auth('alice'))
      .send({ version: 1 });
    expect(pub.status).toBe(200);
  }
  return (await chapters().findOne({ _id: created.body.id }))!;
}

interface Target {
  targetChapterId?: string;
  targetVersion?: number | string;
  mode?: string;
}

async function importInto(
  target: Target,
  options: { sub?: string; roles?: string[]; idem?: string; zip?: Buffer } = {},
) {
  let req = http()
    .post('/api/chapters/imports/moodle')
    .set(await auth(options.sub ?? 'alice', options.roles))
    .set('Idempotency-Key', options.idem ?? key());
  if (target.targetChapterId !== undefined) req = req.field('targetChapterId', target.targetChapterId);
  if (target.targetVersion !== undefined) req = req.field('targetVersion', String(target.targetVersion));
  if (target.mode !== undefined) req = req.field('mode', target.mode);
  return req.attach('file', options.zip ?? bookArchive(), 'kniha.zip');
}

async function settle(operationId: string): Promise<OperationDocument> {
  await expect
    .poll(async () => (await ops().findOne({ _id: operationId }))?.state, { timeout: ciMs(15_000) })
    .toMatch(/succeeded|failed|cancelled/);
  // The clean-up of an operation runs after its final state: wait for the attempt to end, too.
  await expect
    .poll(
      async () =>
        (await t.db.collection<{ _id: string; state: string }>(JOBS_COLLECTION).findOne({ _id: operationId }))?.state,
    )
    .not.toBe('running');
  return (await ops().findOne({ _id: operationId }))!;
}

/** The actions an import into an existing chapter is decided by (owner/admin, and a co-author, ADR 0010 R106). */
const TARGET_ACTIONS = ['chapter.import-moodle-existing', 'chapter.import-moodle-existing-collaborator'];
/** alice gives `userId` a right on her chapter (ADR 0010 R99; the collaborator API itself: chapter-collaborators.test.ts). */
const grantRight = (chapterId: string, userId: string, right: 'share' | 'edit') =>
  chapters().updateOne({ _id: chapterId }, { $set: { collaborators: [{ userId, right }] } });

const headings = (doc: ChapterDocument) =>
  doc.content.blocks.flatMap((b) =>
    b.type === 'header' && b.data.level === 1 ? [{ id: b.id, text: b.data.text }] : [],
  );

describe('CH-040: append adds the subchapters at the end and keeps what the chapter had', () => {
  it('alice appends to her draft: old blocks first and unchanged, the import after, v2, history holds v1', async () => {
    const before = await aliceChapter();
    const res = await importInto({ targetChapterId: before._id, targetVersion: 1, mode: 'append' });
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ kind: 'chapter-import-moodle', resource: { type: 'chapter', id: before._id } });
    const op = await settle(res.body.id);
    expect(op.error).toBeNull();
    expect(op.state).toBe('succeeded');
    expect(op.resource).toMatchObject({ type: 'chapter', id: before._id, location: `/api/chapters/${before._id}` });
    expect(op.result).toMatchObject({ chapterId: before._id, mode: 'append', subchapters: 2, images: 4 });

    const after = (await chapters().findOne({ _id: before._id }))!;
    // Everything the chapter had stays as it was, in front.
    expect(after.content.blocks.slice(0, 4)).toEqual(before.content.blocks);
    expect(headings(after).map((h) => h.text)).toEqual(['Mozkovna', 'Jiné', 'Mozkovna', 'Obličejová část']);
    // Block ids stay unique (the import's own ids never collide with the chapter's).
    const ids = after.content.blocks.map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(after.subchapterModels).toEqual(before.subchapterModels);
    expect(after).toMatchObject({
      name: 'Lebka – moje',
      description: 'popis',
      mainModelId: 'm-pub',
      state: 'draft',
      ownerId: 'alice',
      version: 2,
      savedBy: 'alice',
    });
    // R92 / CH-042: the previous state is version 1 of the history.
    const versions = await t.db.collection(CHAPTER_VERSIONS_COLLECTION).find({ chapterId: before._id }).toArray();
    expect(versions.map((v) => v['version'])).toEqual([1]);
    // An updateChapter save: its event, never ChapterCreated.
    const events = await t.db.collection(OUTBOX_COLLECTION).find({ 'envelope.aggregate.id': before._id }).toArray();
    const types = events.map((e) => (e as unknown as { envelope: { type: string } }).envelope.type);
    expect(types.filter((x) => x === 'ChapterCreated')).toHaveLength(1);
    expect(types.filter((x) => x === 'ChapterUpdated')).toHaveLength(1);
    expect(await archives().countDocuments()).toBe(0);
    const audit = log
      .lines()
      .filter((l) => l['mish.entity.id'] === before._id && l['event.outcome'] === 'success')
      .map((l) => [l['event.action'], l['user.id']]);
    expect(audit).toContainEqual(['update', 'alice']);
  });
});

describe('CH-040, CH-041: replace takes the import as the content and keeps models of same-named subchapters', () => {
  it('a PUBLISHED chapter changes at once and stays published; "Mozkovna" keeps m-2, "Jiné" (gone) loses m-3', async () => {
    const before = await aliceChapter({ publish: true });
    expect(before.state).toBe('published');
    const res = await importInto({ targetChapterId: before._id, targetVersion: before.version, mode: 'replace' });
    expect(res.status).toBe(202);
    const op = await settle(res.body.id);
    expect(op.error).toBeNull();
    expect(op.result).toMatchObject({ chapterId: before._id, mode: 'replace', subchapters: 2 });
    const after = (await chapters().findOne({ _id: before._id }))!;
    expect(after.state).toBe('published');
    expect(after.version).toBe(before.version + 1);
    expect(after.name).toBe('Lebka – moje');
    expect(JSON.stringify(after.content)).not.toContain('Původní');
    const h = headings(after);
    expect(h.map((x) => x.text)).toEqual(['Mozkovna', 'Obličejová část']);
    expect(after.subchapterModels).toEqual([{ headingBlockId: h[0]!.id, modelId: 'm-2' }]);
    expect(after.modelIds).toEqual(expect.arrayContaining(['m-pub', 'm-2']));
    expect(after.modelIds).not.toContain('m-3');
    // The replaced content is in the history.
    const versions = await t.db.collection(CHAPTER_VERSIONS_COLLECTION).find({ chapterId: before._id }).toArray();
    expect(versions).toHaveLength(1);
    expect(JSON.stringify(versions[0]!['content'])).toContain('Původní text mozkovny.');
  });

  it('CH-041: the report says how many main areas the replace dropped', async () => {
    const before = await aliceChapter();
    // "Jiné" is not in the archive. Set in the store: the fake models of this file have no areas to choose from.
    const mainAreas = [{ headingBlockId: 'h-jin', textureId: 't1', areaId: 'a1' }];
    await chapters().updateOne({ _id: before._id }, { $set: { mainAreas } });
    const res = await importInto({ targetChapterId: before._id, targetVersion: 1, mode: 'replace' });
    const op = await settle(res.body.id);
    expect(op.error).toBeNull();
    expect((op.result as { skipped: unknown[] }).skipped).toContainEqual({
      code: 'MAIN_AREAS_DROPPED',
      params: { count: 1 },
    });
    expect((await chapters().findOne({ _id: before._id }))!.mainAreas).toEqual([]);
  });

  it.each(['replace', 'append'])(
    'CH-051: %s with a main area lost already is refused, naming the subchapter and the model',
    async (mode) => {
      const before = await aliceChapter();
      const mainAreas = [{ headingBlockId: 'h-moz', textureId: 't1', areaId: 'gone' }];
      await chapters().updateOne({ _id: before._id }, { $set: { mainAreas } });
      const res = await importInto({ targetChapterId: before._id, targetVersion: 1, mode });
      const op = await settle(res.body.id);
      expect([op.state, op.error?.code]).toEqual(['failed', 'CONTENT_INVALID']);
      expect((op.error as unknown as { errors: unknown[] }).errors).toMatchObject([
        {
          pointer: '/mainAreas/0',
          code: 'MAIN_AREA_MISSING',
          params: { place: 'subchapter', title: 'Mozkovna', modelName: 'Model m-2', areaId: 'gone' },
        },
      ]);
    },
  );

  it('#388: replace over an earlier append, then restoring the state before it: the model stays on the own heading', async () => {
    // v1: alice's own "Mozkovna" (m-2) and "Jiné" (m-3); v2: the same archive appended (its own "Mozkovna" too).
    const own = await aliceChapter();
    const appended = await importInto({ targetChapterId: own._id, targetVersion: 1, mode: 'append' });
    expect((await settle(appended.body.id)).state).toBe('succeeded');
    const beforeReplace = (await chapters().findOne({ _id: own._id }))!;
    expect(beforeReplace.version).toBe(2);
    expect(headings(beforeReplace).map((x) => x.text)).toEqual(['Mozkovna', 'Jiné', 'Mozkovna', 'Obličejová část']);

    // v3: the same archive replaces the content; CH-041 keeps m-2 on the imported "Mozkovna".
    const replaced = await importInto({ targetChapterId: own._id, targetVersion: 2, mode: 'replace' });
    expect((await settle(replaced.body.id)).state).toBe('succeeded');
    const afterReplace = (await chapters().findOne({ _id: own._id }))!;
    const h = headings(afterReplace);
    expect(h.map((x) => x.text)).toEqual(['Mozkovna', 'Obličejová část']);
    expect(afterReplace.subchapterModels).toEqual([{ headingBlockId: h[0]!.id, modelId: 'm-2' }]);

    // Restoring v2 (the state before the replace): m-2 is on alice's own "Mozkovna" again, not on the appended one.
    const restored = await http()
      .post(`/api/chapters/${own._id}/versions/2/restore?version=3`)
      .set(await auth('alice'));
    expect(restored.status).toBe(200);
    const after = (await chapters().findOne({ _id: own._id }))!;
    expect(after.content).toEqual(beforeReplace.content);
    expect(after.subchapterModels).toEqual([{ headingBlockId: 'h-moz', modelId: 'm-2' }]);

    // The imported headings never take an id another subchapter had before the import (v1, v2).
    const historyHeadings = new Map<string, string>();
    const earlier = { chapterId: own._id, version: { $lt: 3 } };
    for (const v of await t.db.collection(CHAPTER_VERSIONS_COLLECTION).find(earlier).toArray())
      for (const x of headings(v as unknown as ChapterDocument)) historyHeadings.set(x.id, x.text);
    expect(historyHeadings.get(h[0]!.id)).toBe('Mozkovna');
    expect(h[0]!.id).toBe('h-moz');
    expect(historyHeadings.has(h[1]!.id)).toBe(false);
  });

  /** alice saves her chapter by hand (updateChapter) over `version`. */
  async function saveByHand(
    doc: ChapterDocument,
    version: number,
    change: Partial<Pick<ChapterDocument, 'content' | 'subchapterModels'>>,
  ) {
    const saved = await http()
      .put(`/api/chapters/${doc._id}`)
      .set(await auth('alice'))
      .send({
        name: doc.name,
        description: doc.description,
        mainModelId: doc.mainModelId,
        content: change.content ?? doc.content,
        subchapterModels: change.subchapterModels ?? doc.subchapterModels,
        version,
      });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  }

  it('#388: an id only in the history (appended, then deleted by hand) is never reused by a replace', async () => {
    const own = await aliceChapter();
    const appended = await importInto({ targetChapterId: own._id, targetVersion: 1, mode: 'append' });
    expect((await settle(appended.body.id)).state).toBe('succeeded');
    const v2 = (await chapters().findOne({ _id: own._id }))!;
    const appendedIds = v2.content.blocks.slice(own.content.blocks.length).map((b) => b.id);
    expect(appendedIds.length).toBeGreaterThan(0);
    // v3: alice deletes the appended part by hand; its ids are now only in the history (v2).
    await saveByHand(own, 2, {});
    const replaced = await importInto({ targetChapterId: own._id, targetVersion: 3, mode: 'replace' });
    expect((await settle(replaced.body.id)).state).toBe('succeeded');
    const after = (await chapters().findOne({ _id: own._id }))!;
    expect(after.content.blocks.map((b) => b.id).filter((id) => appendedIds.includes(id))).toEqual([]);
    // A model given to the imported "Obličejová část" stays off v2's subchapters when v2 is restored.
    const face = headings(after).find((x) => x.text === 'Obličejová část')!;
    await saveByHand(after, 4, {
      subchapterModels: [...after.subchapterModels, { headingBlockId: face.id, modelId: 'm-3' }],
    });
    const restored = await http()
      .post(`/api/chapters/${own._id}/versions/2/restore?version=5`)
      .set(await auth('alice'));
    expect(restored.status).toBe(200);
    expect((await chapters().findOne({ _id: own._id }))!.subchapterModels).toEqual([
      { headingBlockId: 'h-moz', modelId: 'm-2' },
    ]);
  });

  it('#388: model Y on the appended "Mozkovna": after replace and restore X is on the own heading, Y is gone', async () => {
    const own = await aliceChapter();
    const appended = await importInto({ targetChapterId: own._id, targetVersion: 1, mode: 'append' });
    expect((await settle(appended.body.id)).state).toBe('succeeded');
    const v2 = (await chapters().findOne({ _id: own._id }))!;
    const appendedMoz = headings(v2)[2]!;
    expect(appendedMoz.text).toBe('Mozkovna');
    // v3: model Y (m-pub) on the appended "Mozkovna".
    await saveByHand(v2, 2, {
      subchapterModels: [...v2.subchapterModels, { headingBlockId: appendedMoz.id, modelId: 'm-pub' }],
    });
    const v3 = (await chapters().findOne({ _id: own._id }))!;
    const replaced = await importInto({ targetChapterId: own._id, targetVersion: 3, mode: 'replace' });
    expect((await settle(replaced.body.id)).state).toBe('succeeded');
    // CH-041: the chapter's first "Mozkovna" with a model counts (X = m-2 on h-moz).
    expect((await chapters().findOne({ _id: own._id }))!.subchapterModels).toEqual([
      { headingBlockId: 'h-moz', modelId: 'm-2' },
    ]);
    const restored = await http()
      .post(`/api/chapters/${own._id}/versions/3/restore?version=4`)
      .set(await auth('alice'));
    expect(restored.status).toBe(200);
    const after = (await chapters().findOne({ _id: own._id }))!;
    expect(after.content).toEqual(v3.content);
    // CH-043: the history does not bring Y back.
    expect(after.subchapterModels).toEqual([{ headingBlockId: 'h-moz', modelId: 'm-2' }]);
  });

  it('a published chapter whose kept model is no longer published → failed MODEL_NOT_PUBLISHED, unchanged', async () => {
    const before = await aliceChapter({ publish: true });
    published.delete('m-2');
    const res = await importInto({ targetChapterId: before._id, targetVersion: before.version, mode: 'replace' });
    expect(res.status).toBe(202);
    const op = await settle(res.body.id);
    expect(op.state).toBe('failed');
    expect(op.error?.code).toBe('MODEL_NOT_PUBLISHED');
    expect((await chapters().findOne({ _id: before._id }))!.version).toBe(before.version);
  });
});

describe('CH-040 at the start: who, which chapter, which version (nothing is stored on a refusal)', () => {
  it("dana into alice's chapter → 403 NOT_PERMITTED, audited as denied; no operation, no archive", async () => {
    const before = await aliceChapter();
    const res = await importInto({ targetChapterId: before._id, targetVersion: 1, mode: 'append' }, { sub: 'dana' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('NOT_PERMITTED');
    expect(await ops().countDocuments()).toBe(0);
    expect(await archives().countDocuments()).toBe(0);
    const denied = log
      .lines()
      .find((l) => l['event.outcome'] === 'denied' && l['user.id'] === 'dana' && l['mish.entity.id'] === before._id);
    expect(denied?.['mish.permissions']).toEqual(TARGET_ACTIONS);
  });

  it('a chapter that does not exist → 404; a student → 403 ROLE_REQUIRED', async () => {
    const missing = await importInto({ targetChapterId: 'ch-none', targetVersion: 1, mode: 'append' });
    expect(missing.status).toBe(404);
    const before = await aliceChapter();
    const student = await importInto(
      { targetChapterId: before._id, targetVersion: 1, mode: 'append' },
      { sub: 'sam', roles: ['student'] },
    );
    expect(student.status).toBe(403);
    expect(student.body.code).toBe('ROLE_REQUIRED');
    expect(await archives().countDocuments()).toBe(0);
  });

  it("dana into alice's chapter with an old version → 403, not 409: no currentVersion of a foreign chapter", async () => {
    // DEVCR-PV-12 P3: the permission is decided before the version.
    const before = await aliceChapter({ publish: true });
    const res = await importInto({ targetChapterId: before._id, targetVersion: 1, mode: 'append' }, { sub: 'dana' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('NOT_PERMITTED');
    expect(JSON.stringify(res.body)).not.toContain('currentVersion');
  });

  it('target fields after the file do not count: with mainModelId first it is a new chapter of the sender', async () => {
    // DEVCR-PV-12 P1 (decision 8): the archive is streamed, later fields are ignored – never a write into alice's.
    const before = await aliceChapter();
    const res = await http()
      .post('/api/chapters/imports/moodle')
      .set(await auth('dana'))
      .set('Idempotency-Key', key())
      .field('mainModelId', 'm-pub')
      .attach('file', bookArchive(), 'kniha.zip')
      .field('targetChapterId', before._id)
      .field('targetVersion', '1')
      .field('mode', 'replace');
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const op = await settle(res.body.id);
    expect(op.state).toBe('succeeded');
    expect(op.resource?.id).not.toBe(before._id);
    expect(op.result).toMatchObject({ mode: 'new' });
    expect((await chapters().findOne({ _id: op.resource!.id }))?.ownerId).toBe('dana');
    expect((await chapters().findOne({ _id: before._id }))!).toMatchObject({ version: 1, content: before.content });
  });

  it('an old targetVersion → 409 VERSION_CONFLICT with currentVersion', async () => {
    const before = await aliceChapter({ publish: true });
    const res = await importInto({ targetChapterId: before._id, targetVersion: 1, mode: 'replace' });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'VERSION_CONFLICT', params: { currentVersion: before.version } });
    expect(await archives().countDocuments()).toBe(0);
  });

  it('inconsistent fields → 400 IMPORT_TARGET_INCOMPLETE; a bad mode or version → 400', async () => {
    const before = await aliceChapter();
    for (const target of [
      { targetChapterId: before._id, mode: 'append' },
      { targetChapterId: before._id, targetVersion: 1 },
      { mode: 'append' },
      { targetVersion: 1 },
    ] as Target[]) {
      const res = await importInto(target);
      expect(res.status, JSON.stringify(target)).toBe(400);
      expect(res.body.errors).toContainEqual(expect.objectContaining({ code: 'IMPORT_TARGET_INCOMPLETE' }));
    }
    const mode = await importInto({ targetChapterId: before._id, targetVersion: 1, mode: 'merge' });
    expect(mode.status).toBe(400);
    expect(mode.body.errors).toContainEqual({ pointer: '/mode', code: 'INVALID_VALUE' });
    const version = await importInto({ targetChapterId: before._id, targetVersion: '0', mode: 'append' });
    expect(version.status).toBe(400);
    expect(version.body.errors).toContainEqual({ pointer: '/targetVersion', code: 'TOO_SMALL' });
    expect(await ops().countDocuments()).toBe(0);
  });

  it("admin: into alice's chapter yes (edit-others, D1); a new chapter still no (D2)", async () => {
    const before = await aliceChapter();
    const res = await importInto(
      { targetChapterId: before._id, targetVersion: 1, mode: 'append' },
      { sub: 'adam', roles: ['admin'] },
    );
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const op = await settle(res.body.id);
    expect(op.state).toBe('succeeded');
    const after = (await chapters().findOne({ _id: before._id }))!;
    expect(after).toMatchObject({ ownerId: 'alice', version: 2, savedBy: 'adam' });
    // Who saved this version, for the conflict of a later save over it (#1062).
    expect(after.lastSave).toEqual({ by: 'adam', version: 2 });

    const fresh = await http()
      .post('/api/chapters/imports/moodle')
      .set(await auth('adam', ['admin']))
      .set('Idempotency-Key', key())
      .field('mainModelId', 'm-pub')
      .attach('file', bookArchive(), 'kniha.zip');
    expect(fresh.status).toBe(403);
    expect(fresh.body.code).toBe('NOT_PERMITTED');
  });

  it('OPS-006: the same key with another target is 422 IDEMPOTENCY_KEY_MISMATCH', async () => {
    const before = await aliceChapter();
    const idem = key();
    const first = await importInto({ targetChapterId: before._id, targetVersion: 1, mode: 'append' }, { idem });
    expect(first.status).toBe(202);
    const other = await importInto({ targetChapterId: before._id, targetVersion: 1, mode: 'replace' }, { idem });
    expect(other.status).toBe(422);
    expect(other.body.code).toBe('IDEMPOTENCY_KEY_MISMATCH');
    await settle(first.body.id);
  });
});

describe('S9: checked again when the result is written', () => {
  it('the owner changes during the import → failed NOT_PERMITTED, the chapter is not touched', async () => {
    const before = await aliceChapter();
    scanner.during = async () => {
      const res = await http()
        .put(`/api/chapters/${before._id}/owner`)
        .set(await auth('adam', ['admin']))
        .send({ ownerId: 'bob', version: 1 });
      expect(res.status).toBe(200);
    };
    const res = await importInto({ targetChapterId: before._id, targetVersion: 1, mode: 'append' });
    expect(res.status).toBe(202);
    const op = await settle(res.body.id);
    expect(op.state).toBe('failed');
    expect(op.error?.code).toBe('NOT_PERMITTED');
    const after = (await chapters().findOne({ _id: before._id }))!;
    expect(after.content).toEqual(before.content);
    expect(after.ownerId).toBe('bob');
    expect(await archives().countDocuments()).toBe(0);
    // Audited like the refusal at the start (DEVCR-PV-12 P8): who, which action, which chapter.
    const denied = log
      .lines()
      .find((l) => l['event.outcome'] === 'denied' && l['user.id'] === 'alice' && l['mish.entity.id'] === before._id);
    expect(denied?.['mish.permissions']).toEqual(TARGET_ACTIONS);
  });

  it('decided again inside the write: an owner changed after the first check (same version) → NOT_PERMITTED', async () => {
    // Synthetic (changeChapterOwner always bumps the version): only the check in the write's transaction can see it.
    const before = await aliceChapter();
    scanner.during = async () => {
      lookup.during = async () => {
        await chapters().updateOne({ _id: before._id }, { $set: { ownerId: 'bob' } });
      };
    };
    const res = await importInto({ targetChapterId: before._id, targetVersion: 1, mode: 'append' });
    const op = await settle(res.body.id);
    expect(op.state).toBe('failed');
    expect(op.error?.code).toBe('NOT_PERMITTED');
    expect((await chapters().findOne({ _id: before._id }))!.content).toEqual(before.content);
  });

  it('an owner change during the write (it bumps the version) → NOT_PERMITTED, not a version conflict', async () => {
    // The lost permission is the answer: retrying on the newer version would be refused anyway.
    const before = await aliceChapter();
    scanner.during = async () => {
      lookup.during = async () => {
        await chapters().updateOne({ _id: before._id }, { $set: { ownerId: 'bob' }, $inc: { version: 1 } });
      };
    };
    const res = await importInto({ targetChapterId: before._id, targetVersion: 1, mode: 'append' });
    const op = await settle(res.body.id);
    expect(op.state).toBe('failed');
    expect(op.error?.code).toBe('NOT_PERMITTED');
    expect((await chapters().findOne({ _id: before._id }))!.content).toEqual(before.content);
  });

  it('a job that lost its lease writes nothing into the chapter (the worker fence of the save)', async () => {
    // DEVCR-PV-12 NIT 4: another worker took the job over while this attempt was validating the result.
    const before = await aliceChapter();
    let tookOver = false;
    scanner.during = async () => {
      lookup.during = async () => {
        await t.db
          .collection(JOBS_COLLECTION)
          .updateOne({ kind: 'operation:chapter-import-moodle' }, { $set: { leaseOwner: 'other-worker' } });
        tookOver = true;
      };
    };
    const res = await importInto({ targetChapterId: before._id, targetVersion: 1, mode: 'append' });
    expect(res.status).toBe(202);
    await expect.poll(() => tookOver, { timeout: ciMs(15_000) }).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const after = (await chapters().findOne({ _id: before._id }))!;
    expect(after.version).toBe(1);
    expect(after.content).toEqual(before.content);
    expect(await t.db.collection(CHAPTER_VERSIONS_COLLECTION).countDocuments({ chapterId: before._id })).toBe(0);
    const events = await t.db.collection(OUTBOX_COLLECTION).find({}).toArray();
    expect(events.filter((e) => JSON.stringify(e).includes('ChapterUpdated'))).toHaveLength(0);
    const job = await t.db.collection(JOBS_COLLECTION).findOne({ kind: 'operation:chapter-import-moodle' });
    expect(job?.['leaseOwner']).toBe('other-worker');
  });

  it('the chapter is saved during the import → failed VERSION_CONFLICT, the save stays', async () => {
    const before = await aliceChapter();
    scanner.during = async () => {
      const res = await http()
        .put(`/api/chapters/${before._id}`)
        .set(await auth('alice'))
        .send({
          name: before.name,
          mainModelId: before.mainModelId,
          content: before.content,
          subchapterModels: before.subchapterModels,
          version: 1,
        });
      expect(res.status).toBe(200);
    };
    const res = await importInto({ targetChapterId: before._id, targetVersion: 1, mode: 'replace' });
    const op = await settle(res.body.id);
    expect(op.state).toBe('failed');
    expect(op.error).toMatchObject({ code: 'VERSION_CONFLICT', params: { currentVersion: 2 } });
    const after = (await chapters().findOne({ _id: before._id }))!;
    expect(after.version).toBe(2);
    expect(after.content).toEqual(before.content);
  });
});

describe('ADR 0010 R106, CH-046 (#394): a co-author (edit) imports into the chapter, decided at the start and at the write', () => {
  it("dana with `edit` appends into alice's published chapter → succeeded; the new state is saved by dana, v1 by alice", async () => {
    const before = await aliceChapter({ publish: true });
    await grantRight(before._id, 'dana', 'edit');
    const res = await importInto({ targetChapterId: before._id, targetVersion: 2, mode: 'append' }, { sub: 'dana' });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const op = await settle(res.body.id);
    expect(op.state, JSON.stringify(op.error)).toBe('succeeded');
    const after = (await chapters().findOne({ _id: before._id }))!;
    expect([after.version, after.state, after.ownerId, after.savedBy]).toEqual([3, 'published', 'alice', 'dana']);
    expect(after.content.blocks.slice(0, 4)).toEqual(before.content.blocks);
    const v2 = await t.db.collection(CHAPTER_VERSIONS_COLLECTION).findOne({ chapterId: before._id, version: 2 });
    expect(v2?.['savedBy']).toBe('alice');
    // AUD-001: the import's save is audited as dana's update.
    const saved = log
      .lines()
      .find((l) => l['event.action'] === 'update' && l['event.outcome'] === 'success' && l['user.id'] === 'dana');
    expect(saved?.['mish.entity.id']).toBe(before._id);
  });

  it('`share` is not enough: dana with share → 403 NOT_PERMITTED at the start, nothing stored', async () => {
    const before = await aliceChapter();
    await grantRight(before._id, 'dana', 'share');
    const res = await importInto({ targetChapterId: before._id, targetVersion: 1, mode: 'append' }, { sub: 'dana' });
    expect([res.status, res.body.code]).toEqual([403, 'NOT_PERMITTED']);
    expect(await ops().countDocuments()).toBe(0);
  });

  it('T-B7-15: the right taken away during the import → failed NOT_PERMITTED, the chapter untouched, audited', async () => {
    const before = await aliceChapter();
    await grantRight(before._id, 'dana', 'edit');
    scanner.during = async () => {
      const res = await http()
        .delete(`/api/chapters/${before._id}/collaborators/dana`)
        .set(await auth('alice'));
      expect(res.status).toBe(204);
    };
    const res = await importInto({ targetChapterId: before._id, targetVersion: 1, mode: 'append' }, { sub: 'dana' });
    expect(res.status).toBe(202);
    const op = await settle(res.body.id);
    expect([op.state, op.error?.code]).toEqual(['failed', 'NOT_PERMITTED']);
    const after = (await chapters().findOne({ _id: before._id }))!;
    expect([after.version, after.content]).toEqual([1, before.content]);
    const denied = log
      .lines()
      .find((l) => l['event.outcome'] === 'denied' && l['user.id'] === 'dana' && l['mish.entity.id'] === before._id);
    expect(denied?.['mish.permissions']).toEqual(TARGET_ACTIONS);
  });

  it('T-B7-15: edit lowered to share inside the write (after the job’s first check, same version) → NOT_PERMITTED', async () => {
    // Taking a right away does not change the chapter's version: only the check in the save's transaction sees it.
    const before = await aliceChapter();
    await grantRight(before._id, 'dana', 'edit');
    scanner.during = async () => {
      lookup.during = async () => {
        await grantRight(before._id, 'dana', 'share');
      };
    };
    const res = await importInto({ targetChapterId: before._id, targetVersion: 1, mode: 'replace' }, { sub: 'dana' });
    const op = await settle(res.body.id);
    expect([op.state, op.error?.code]).toEqual(['failed', 'NOT_PERMITTED']);
    expect((await chapters().findOne({ _id: before._id }))!.content).toEqual(before.content);
  });
});

describe('a repeated import into a chapter (#566, #569)', () => {
  const counts = async (chapterId: string) => ({
    version: (await chapters().findOne({ _id: chapterId }))!.version,
    history: await t.db.collection(CHAPTER_VERSIONS_COLLECTION).countDocuments({ chapterId }),
    operations: await ops().countDocuments(),
    archives: await archives().countDocuments(),
  });

  it.each(['append', 'replace'])(
    '#566 %s: the final write fails once → succeeded, the chapter written once',
    async (mode) => {
      const kinds = (app.get(QueueWorker) as unknown as { kinds: Map<string, { backoffBaseMs: number }> }).kinds;
      const registration = kinds.get('operation:chapter-import-moodle')!;
      const { backoffBaseMs } = registration;
      registration.backoffBaseMs = 1;
      try {
        const before = await aliceChapter();
        failFinalWrite(app.get(OperationsService));
        const res = await importInto({ targetChapterId: before._id, targetVersion: 1, mode });
        const op = await settle(res.body.id);
        expect(op.error).toBeNull();
        expect(op.state).toBe('succeeded');
        expect(op.result).toMatchObject({ chapterId: before._id, mode });
        expect(await counts(before._id)).toEqual({ version: 2, history: 1, operations: 1, archives: 0 });
      } finally {
        registration.backoffBaseMs = backoffBaseMs;
        vi.restoreAllMocks();
      }
    },
  );

  it('#569: the same key with the old version after success → the first operation, nothing written again', async () => {
    const before = await aliceChapter();
    const target = { targetChapterId: before._id, targetVersion: 1, mode: 'append' };
    const first = await importInto(target, { idem: 'again-569-abcdef' });
    await settle(first.body.id);
    const after = await counts(before._id);
    expect(after.version).toBe(2);
    const again = await importInto(target, { idem: 'again-569-abcdef' });
    expect(again.status, JSON.stringify(again.body)).toBe(202);
    expect(again.body).toMatchObject({ id: first.body.id, state: 'succeeded' });
    expect(again.headers['idempotent-replay']).toBe('true');
    expect(await counts(before._id)).toEqual(after);

    // Another request with the old version stays a conflict; the used key with another request is a mismatch.
    const other = await importInto(target);
    expect(other.status).toBe(409);
    expect(other.body).toMatchObject({ code: 'VERSION_CONFLICT', params: { currentVersion: 2 } });
    for (const changed of [{ mode: 'replace' }, { targetVersion: 2 }]) {
      const res = await importInto({ ...target, ...changed }, { idem: 'again-569-abcdef' });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('IDEMPOTENCY_KEY_MISMATCH');
    }
    expect(await counts(before._id)).toEqual(after);
  });

  it('#569: a used key opens nothing for somebody else, nor after the right was taken away', async () => {
    const before = await aliceChapter();
    await grantRight(before._id, 'dana', 'edit');
    const target = { targetChapterId: before._id, targetVersion: 1, mode: 'append' };
    const first = await importInto(target, { sub: 'dana', idem: 'dana-569-abcdef' });
    await settle(first.body.id);
    // alice has not used this key: for her it is an old version.
    const foreign = await importInto(target, { idem: 'dana-569-abcdef' });
    expect(foreign.status).toBe(409);
    await chapters().updateOne({ _id: before._id }, { $set: { collaborators: [] } });
    const revoked = await importInto(target, { sub: 'dana', idem: 'dana-569-abcdef' });
    expect(revoked.status).toBe(403);
  });
});

// #978: an import that takes over no page is an error in all three ways and writes nothing.
describe('#978: a book from which no page can be taken over', () => {
  /** One subchapter per page: `p1.html`, `p2.html`, … */
  const book = (pages: readonly string[], extra: FixtureEntry[] = []) =>
    buildZip([
      {
        name: 'imsmanifest.xml',
        data: manifest({
          items: pages.map((_, i) => ({ ref: `r${i + 1}`, title: `Strana ${i + 1}` })),
          resources: pages.map((_, i) => ({ id: `r${i + 1}`, href: `p${i + 1}.html` })),
        }),
      },
      // Stored: a repetitive page over 1 MiB would compress like a bomb.
      ...pages.map((data, i): FixtureEntry => ({ name: `p${i + 1}.html`, data, method: 0 })),
      ...extra,
    ]);
  const tooLarge = `<p>${'a '.repeat(600_000)}</p>`;
  const tooComplex = '<br>'.repeat(30_000);

  const MODES = ['new', 'append', 'replace'] as const;
  async function importAs(mode: (typeof MODES)[number], zip: Buffer) {
    const before = await aliceChapter();
    const stored = await written();
    if (mode !== 'new') {
      const res = await importInto({ targetChapterId: before._id, targetVersion: 1, mode }, { zip });
      return { before, stored, res };
    }
    const res = await http()
      .post('/api/chapters/imports/moodle')
      .set(await auth('alice'))
      .set('Idempotency-Key', key())
      .field('mainModelId', 'm-pub')
      .attach('file', zip, 'kniha.zip');
    return { before, stored, res };
  }
  const written = async () => ({
    chapters: await chapters().find().toArray(),
    versions: await t.db.collection(CHAPTER_VERSIONS_COLLECTION).countDocuments(),
    images: await t.db.collection('chapter_images').countDocuments(),
    events: await t.db.collection(OUTBOX_COLLECTION).countDocuments(),
  });

  const nothing: [string, string, string, Record<string, unknown>][] = [
    ['a page over the size limit', tooLarge, 'HTML_TOO_LARGE', { source: 'p1.html', maxMegabytes: 1 }],
    ['a page too complex to convert', tooComplex, 'HTML_TOO_COMPLEX', { source: 'p1.html' }],
    // Only the heading would come, and something of the page is left out.
    [
      'only a picture from the web',
      '<p><img src="https://example.org/a.png" alt=""></p>',
      'EXTERNAL_IMAGE',
      { source: 'p1.html', src: 'https://example.org/a.png' },
    ],
    ['only a missing picture', '<img src="gone.png" alt="">', 'MISSING_IMAGE', { source: 'gone.png' }],
    [
      'only a picture of an unsupported format',
      '<img src="b.bmp" alt="">',
      'IMAGE_UNSUPPORTED_TYPE',
      { source: 'b.bmp', type: 'bmp' },
    ],
  ];
  describe.each(nothing)('%s', (_, page, code, params) => {
    it.each(MODES)('%s: failed CHAPTER_CONTENT_EMPTY naming the page; nothing is written', async (mode) => {
      const { res, stored } = await importAs(mode, book([page], [{ name: 'b.bmp', data: 'BM' }]));
      expect(res.status).toBe(202);
      const op = await settle(res.body.id);
      expect(op.state).toBe('failed');
      expect(op.error).toMatchObject({
        code: 'CONTENT_INVALID',
        errors: [
          { pointer: '/content/blocks', code: 'CHAPTER_CONTENT_EMPTY' },
          { pointer: '/file', code, params },
        ],
      });
      expect(await written()).toEqual(stored);
      expect(await archives().countDocuments()).toBe(0);
    });
  });

  describe('a book of which only names would come', () => {
    const books: [string, string[], unknown[]][] = [
      ['empty pages', ['<body></body>', '<script>x()</script>'], []],
      ['an empty page and one left out', ['<body></body>', tooComplex], [{ code: 'HTML_TOO_COMPLEX' }]],
    ];
    describe.each(books)('%s', (_, content, leftOut) => {
      it('replace: nothing is imported and the chapter stays', async () => {
        const { res, stored } = await importAs('replace', book(content));
        const op = await settle(res.body.id);
        expect(op.state).toBe('failed');
        expect(op.error).toMatchObject({
          code: 'CONTENT_INVALID',
          errors: [{ code: 'CHAPTER_CONTENT_EMPTY' }, ...(leftOut as object[])],
        });
        expect(op.error).toHaveProperty('errors.length', 1 + leftOut.length);
        expect(await written()).toEqual(stored);
      });

      it.each(['new', 'append'] as const)('%s: the empty pages give their names', async (mode) => {
        const { res } = await importAs(mode, book(content));
        const op = await settle(res.body.id);
        expect(op.error).toBeNull();
        expect(op.result).toMatchObject({ subchapters: content.length - leftOut.length });
      });
    });
  });

  const something: [string, string][] = [
    ['only a heading of its own', '<h3>Nadpis</h3>'],
    ['only unsupported content', '<video src="v.mp4"></video>'],
    ['only a picture', '<img src="a.png" alt="">'],
  ];
  describe.each(something)('%s', (_, page) => {
    it.each(MODES)('%s: succeeded', async (mode) => {
      const { res } = await importAs(mode, book([page], [{ name: 'a.png', data: PNG_1PX }]));
      const op = await settle(res.body.id);
      expect(op.error).toBeNull();
      expect(op.result).toMatchObject({ mode, subchapters: 1 });
    });
  });

  it.each(MODES)('%s: one page too large among others: succeeded, the summary names it', async (mode) => {
    const { before, res } = await importAs(mode, book([tooLarge, '<p>Druhá.</p>']));
    const op = await settle(res.body.id);
    expect(op.state).toBe('succeeded');
    expect(op.result).toMatchObject({
      subchapters: 1,
      skipped: [{ code: 'HTML_TOO_LARGE', source: 'p1.html' }],
    });
    if (mode === 'replace') {
      const after = (await chapters().findOne({ _id: before._id }))!;
      expect(headings(after).map((h) => h.text)).toEqual(['Strana 2']);
    }
  });
});
