import path from 'node:path';
import { createRequire } from 'node:module';
import { BSON, type GridFSFile } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { parseContent } from '@mish/content/schema';
import { ciMs } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { CHAPTERS_COLLECTION } from '../chapter';
import { CHAPTER_IMAGES_BUCKET, CHAPTER_IMAGES_COLLECTION, type ChapterImageDocument } from './image';
import { prepareImage, readImage, storeImage } from './image-store';
import {
  dataUrl,
  exifApp1,
  exifOrientationApp1,
  GPS_MARKER,
  makeGif,
  makeJpeg,
  makePng,
  makeWebp,
} from './images.fixture';
import { exifOrientation } from './strip-metadata';
import { DOWN_FILTER, migrateChapterImagesDown, migrateChapterImagesUp, UP_FILTER } from './migration';

// DATA-005 (ADR 0007 R58): stored data-URL images become files, idempotently, in bounded memory, and down() restores
// them for a rollback. The TypeScript helpers directly (the .cjs loads them from dist/, which a test run has not built).

const migrationFile = path.resolve(__dirname, '../../../../migrations/20261201000500-chapter-images.cjs');
const migration = createRequire(__filename)(migrationFile) as {
  up(db: unknown): Promise<void>;
  PENDING: unknown;
};

let t: TestDatabase;
beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
});
afterAll(async () => {
  await t.close();
});
beforeEach(async () => {
  for (const c of [
    CHAPTERS_COLLECTION,
    CHAPTER_IMAGES_COLLECTION,
    `${CHAPTER_IMAGES_BUCKET}.files`,
    `${CHAPTER_IMAGES_BUCKET}.chunks`,
  ])
    await t.db.collection(c).deleteMany({});
});

interface Row {
  _id: string;
  version: number;
  ownerId: string | null;
  creatorId: string;
  content: { blocks: { id: string; type: string; data: Record<string, unknown> }[] };
}
const chapters = () => t.db.collection<Row>(CHAPTERS_COLLECTION);
const images = () => t.db.collection<ChapterImageDocument>(CHAPTER_IMAGES_COLLECTION);
const gridFiles = () => t.db.collection<GridFSFile>(`${CHAPTER_IMAGES_BUCKET}.files`);

const img = (id: string, url: string) => ({ id, type: 'image', data: { file: { url }, alt: 'Lebka', caption: '' } });
const para = (id: string) => ({ id, type: 'paragraph', data: { text: 'Text' } });
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>';
async function seed(id: string, blocks: Row['content']['blocks'], owner = 'alice') {
  await chapters().insertOne({ _id: id, version: 3, ownerId: owner, creatorId: owner, content: { blocks } });
}
const files = (row: Row | null) =>
  row!.content.blocks
    .filter((b) => b.type === 'image')
    .map((b) => b.data['file'] as { url?: string; imageId?: string });

describe('DATA-005 up(): data URLs → files', () => {
  it('DATA-005: a chapter with 3 base64 images → 3 files and 3 blocks with imageId; a second run changes nothing', async () => {
    const jpeg = makeJpeg(8, 8, { insert: [exifApp1()] });
    await seed('ch-1', [
      para('p'),
      img('a', dataUrl('image/jpeg', jpeg)),
      img('b', dataUrl('image/png', makePng(4, 3))),
      img('c', dataUrl('image/svg+xml', Buffer.from(SVG))),
    ]);
    const report = await migrateChapterImagesUp(t.db);
    expect(report).toEqual({ chapters: 1, stored: 3, reused: 0, kept: 0, skipped: [] });
    const row = await chapters().findOne({ _id: 'ch-1' });
    expect(row!.version).toBe(3); // the content means the same: no version bump
    const ids = files(row).map((f) => f.imageId);
    expect(ids.every((id) => typeof id === 'string')).toBe(true);
    expect(JSON.stringify(row)).not.toContain('data:image');
    expect(row!.content.blocks[1]!.data).toMatchObject({ width: 8, height: 8, alt: 'Lebka' });
    for (const id of ids)
      expect(await images().findOne({ _id: id! })).toMatchObject({
        chapterIds: ['ch-1'],
        uploaderId: 'alice',
        origin: 'migration',
      });
    // FILE-025 on migrated images too.
    expect((await readImage(t.db, ids[0]!)).includes(GPS_MARKER)).toBe(false);
    // The result is what today's schema accepts.
    expect(parseContent(row!.content).ok).toBe(true);
    expect(await migrateChapterImagesUp(t.db)).toEqual({ chapters: 0, stored: 0, reused: 0, kept: 0, skipped: [] });
    expect(await images().countDocuments()).toBe(3);
    expect(await gridFiles().countDocuments()).toBe(3);
  });

  it('MAJOR-4: a migrated v1 phone photo keeps its orientation (shown upright as before) and its display size', async () => {
    await seed('ch-1', [img('a', dataUrl('image/jpeg', makeJpeg(16, 8, { insert: [exifOrientationApp1(8)] })))]);
    await migrateChapterImagesUp(t.db);
    const row = await chapters().findOne({ _id: 'ch-1' });
    expect(row!.content.blocks[0]!.data).toMatchObject({ width: 8, height: 16 });
    const stored = await readImage(t.db, files(row)[0]!.imageId!);
    expect(exifOrientation('image/jpeg', stored)).toBe(8);
    expect(stored.includes(GPS_MARKER)).toBe(false);
  });

  it('DATA-005: the same image in two chapters (and twice in one) → one file linked to both', async () => {
    const url = dataUrl('image/webp', makeWebp(4, 3));
    await seed('ch-1', [img('a', url), img('b', url)]);
    await seed('ch-2', [img('a', url)], 'dana');
    expect(await migrateChapterImagesUp(t.db)).toEqual({ chapters: 2, stored: 1, reused: 1, kept: 0, skipped: [] });
    expect(await images().countDocuments()).toBe(1);
    expect((await images().findOne({}))!.chapterIds.sort()).toEqual(['ch-1', 'ch-2']);
  });

  it('resumable: a crash after storing and linking but before rewriting the chapter is finished without a second file', async () => {
    const url = dataUrl('image/png', makePng(4, 3));
    await seed('ch-1', [img('a', url)]);
    await migrateChapterImagesUp(t.db);
    // Simulate the crash: the chapter still has its data URL, the file and its link exist.
    await chapters().updateOne({ _id: 'ch-1' }, { $set: { 'content.blocks': [img('a', url)] } });
    expect(await migrateChapterImagesUp(t.db)).toMatchObject({ chapters: 1, stored: 0, reused: 1 });
    expect(await images().countDocuments()).toBe(1);
    expect(files(await chapters().findOne({ _id: 'ch-1' }))[0]!.imageId).toBeDefined();
  });

  it('an image v1 accepted that fails today’s checks stays a data URL and is counted (reader still shows it)', async () => {
    const bomb = dataUrl('image/png', makePng(4, 3, { declared: [9000, 9000] }));
    await seed('ch-1', [img('a', bomb), img('b', dataUrl('image/gif', makeGif()))]);
    expect(await migrateChapterImagesUp(t.db)).toMatchObject({ chapters: 1, stored: 1, kept: 1 });
    expect(files(await chapters().findOne({ _id: 'ch-1' }))[0]).toEqual({ url: bomb });
  });

  it('the rewrite is conditional on the version read; a chapter at any version is converted without changing it', async () => {
    await seed('ch-1', [img('a', dataUrl('image/png', makePng(4, 3)))]);
    await chapters().updateOne({ _id: 'ch-1' }, { $inc: { version: 1 } });
    expect(await migrateChapterImagesUp(t.db)).toMatchObject({ chapters: 1, stored: 1 });
    expect((await chapters().findOne({ _id: 'ch-1' }))!.version).toBe(4);
  });

  it('a save between up()’s read and its write is read again and converted, never overwritten', async () => {
    await seed('ch-1', [para('p'), img('a', dataUrl('image/png', makePng(4, 3)))]);
    let saved = false;
    const report = await migrateChapterImagesUp(t.db, undefined, {
      afterRead: async () => {
        if (saved) return;
        saved = true;
        await chapters().updateOne(
          { _id: 'ch-1' },
          { $set: { 'content.blocks.0.data.text': 'Uloženo mezitím' }, $inc: { version: 1 } },
        );
      },
    });
    expect(report).toMatchObject({ chapters: 1, stored: 1, reused: 1 });
    const row = await chapters().findOne({ _id: 'ch-1' });
    expect(row!.content.blocks[0]!.data['text']).toBe('Uloženo mezitím');
    expect(files(row)[0]!.imageId).toBeDefined();
  });

  it('a 16 MiB v1 chapter (the old limit) is converted in bounded time and shrinks to ids', async () => {
    // 7 images of ~1.6 MB each (distinct bytes) ≈ 15 MB of base64 in one document, as v1 allowed.
    const blocks = Array.from({ length: 7 }, (_, i) =>
      img(
        `i${i}`,
        dataUrl(
          'image/jpeg',
          Buffer.concat([makeJpeg(8, 8).subarray(0, -2), Buffer.alloc(1_600_000, i), Buffer.from([0xff, 0xd9])]),
        ),
      ),
    );
    await seed('ch-big', blocks);
    const before = BSON.calculateObjectSize((await chapters().findOne({ _id: 'ch-big' }))!);
    expect(before).toBeGreaterThan(14 * 1024 * 1024);
    const started = performance.now();
    const report = await migrateChapterImagesUp(t.db);
    expect(performance.now() - started).toBeLessThan(ciMs(30_000));
    expect(report).toMatchObject({ chapters: 1, stored: 7, kept: 0 });
    const after = BSON.calculateObjectSize((await chapters().findOne({ _id: 'ch-big' }))!);
    expect(after).toBeLessThan(10_000);
  });

  it('the .cjs pending filter is UP_FILTER; on a database with nothing to convert it creates the indexes and never loads dist/', async () => {
    expect(migration.PENDING).toEqual(UP_FILTER);
    await migration.up(t.db);
    const names = (await images().indexes()).map((i) => i.name);
    expect(names).toEqual(expect.arrayContaining(['uploader_key_unique', 'chapter_ids', 'sha256_type', 'created']));
  });
});

describe('DATA-005 down(): files → data URLs (rollback across v1.1)', () => {
  it('restores data URLs the previous release accepts; up() again finds the same files', async () => {
    const png = makePng(4, 3);
    await seed('ch-1', [img('a', dataUrl('image/png', png)), img('b', dataUrl('image/svg+xml', Buffer.from(SVG)))]);
    await migrateChapterImagesUp(t.db);
    expect(await migrateChapterImagesDown(t.db)).toMatchObject({ chapters: 1, kept: 0 });
    const restored = files(await chapters().findOne({ _id: 'ch-1' }));
    expect(restored[0]).toEqual({ url: dataUrl('image/png', png) });
    expect(restored[1]!.url).toMatch(/^data:image\/svg\+xml;base64,/);
    // No width/height left for the previous schema, and nothing matches DOWN_FILTER any more.
    expect((await chapters().findOne({ _id: 'ch-1' }))!.content.blocks[0]!.data['width']).toBeUndefined();
    expect(await chapters().countDocuments(DOWN_FILTER as never)).toBe(0);
    expect(await migrateChapterImagesUp(t.db)).toMatchObject({ chapters: 1, stored: 0, reused: 2 });
    expect(await images().countDocuments()).toBe(2);
  });

  it('an image over v1’s 2 MiB per image becomes { url: "", imageId } (the old reader skips it); up() restores the id', async () => {
    const big = Buffer.concat([makeJpeg(8, 8).subarray(0, -2), Buffer.alloc(2_200_000, 7), Buffer.from([0xff, 0xd9])]);
    const prepared = prepareImage(big, { policy: 'upload' });
    if (!prepared.ok) throw new Error(JSON.stringify(prepared.problem));
    const doc = await storeImage(t.db, prepared.image, { uploaderId: 'alice', origin: 'upload' });
    await seed('ch-1', [{ id: 'a', type: 'image', data: { file: { imageId: doc._id }, alt: 'x', caption: '' } }]);
    expect(await migrateChapterImagesDown(t.db)).toMatchObject({ chapters: 1, kept: 1 });
    expect(files(await chapters().findOne({ _id: 'ch-1' }))[0]).toEqual({ url: '', imageId: doc._id });
    await migrateChapterImagesUp(t.db);
    expect(files(await chapters().findOne({ _id: 'ch-1' }))[0]).toEqual({ imageId: doc._id });
  });

  it('MAJOR-3: images that together exceed the 16 MiB document are restored up to it, the rest kept by id; up() restores all', async () => {
    // 8 stored images of ~1.95 MB (each within v1's 2 MiB per image): 8 × 2.6 MB of base64 ≈ 20.8 MB > the budget.
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) {
      const bytes = Buffer.concat([
        makeJpeg(8, 8).subarray(0, -2),
        Buffer.alloc(1_950_000, i + 1),
        Buffer.from([0xff, 0xd9]),
      ]);
      const prepared = prepareImage(bytes, { policy: 'upload' });
      if (!prepared.ok) throw new Error(JSON.stringify(prepared.problem));
      ids.push((await storeImage(t.db, prepared.image, { uploaderId: 'alice', origin: 'upload' }))._id);
    }
    await seed(
      'ch-big',
      ids.map((imageId, i) => ({ id: `i${i}`, type: 'image', data: { file: { imageId }, alt: 'x', caption: '' } })),
    );
    const report = await migrateChapterImagesDown(t.db);
    expect(report.chapters).toBe(1);
    expect(report.kept).toBeGreaterThan(0);
    expect(report.kept).toBeLessThan(8);
    const row = await chapters().findOne({ _id: 'ch-big' });
    expect(BSON.calculateObjectSize(row!)).toBeLessThanOrEqual(16 * 1024 * 1024);
    const restored = files(row);
    expect(restored.filter((f) => f.url?.startsWith('data:image/jpeg'))).toHaveLength(8 - report.kept);
    expect(restored.filter((f) => f.url === '' && f.imageId)).toHaveLength(report.kept);
    await migrateChapterImagesUp(t.db);
    expect(files(await chapters().findOne({ _id: 'ch-big' })).map((f) => f.imageId)).toEqual(ids);
  });

  it('NIT-1: down() does not overwrite a save that lands between its read and its write (it reads again)', async () => {
    const doc = await storeImage(
      t.db,
      (prepareImage(makePng(), { policy: 'upload' }) as { ok: true; image: never }).image,
      {
        uploaderId: 'alice',
        origin: 'upload',
      },
    );
    await seed('ch-1', [
      para('p'),
      { id: 'a', type: 'image', data: { file: { imageId: doc._id }, alt: 'x', caption: '' } },
    ]);
    let saved = false;
    const report = await migrateChapterImagesDown(t.db, undefined, {
      afterRead: async (id) => {
        if (saved || id !== 'ch-1') return;
        saved = true; // a teacher saves meanwhile: new text, version + 1
        await chapters().updateOne(
          { _id: 'ch-1' },
          { $set: { 'content.blocks.0.data.text': 'Uloženo mezitím' }, $inc: { version: 1 } },
        );
      },
    });
    expect(report.chapters).toBe(1);
    const row = await chapters().findOne({ _id: 'ch-1' });
    expect(row!.content.blocks[0]!.data['text']).toBe('Uloženo mezitím');
    expect(files(row)[0]!.url).toMatch(/^data:image\/png;base64,/);
    expect(row!.version).toBe(4);
  });

  it('R2-3: a chapter still changing after 5 attempts is reported and logged by id, never skipped silently', async () => {
    const doc = await storeImage(
      t.db,
      (prepareImage(makePng(), { policy: 'upload' }) as { ok: true; image: never }).image,
      {
        uploaderId: 'alice',
        origin: 'upload',
      },
    );
    await seed('ch-busy', [{ id: 'a', type: 'image', data: { file: { imageId: doc._id }, alt: 'x', caption: '' } }]);
    const lines: [string, Record<string, unknown>][] = [];
    const report = await migrateChapterImagesDown(t.db, (message, fields) => lines.push([message, fields]), {
      afterRead: async () => void (await chapters().updateOne({ _id: 'ch-busy' }, { $inc: { version: 1 } })),
    });
    expect(report).toMatchObject({ chapters: 0, skipped: ['ch-busy'] });
    expect(files(await chapters().findOne({ _id: 'ch-busy' }))[0]).toEqual({ imageId: doc._id });
    expect(lines.at(-1)).toEqual([
      'chapter images restored as data URLs',
      expect.objectContaining({ skipped: ['ch-busy'] }),
    ]);
    // up() reports the same way.
    await seed('ch-busy-up', [img('a', dataUrl('image/png', makePng(4, 3)))]);
    const up = await migrateChapterImagesUp(t.db, undefined, {
      afterRead: async (id) => void (await chapters().updateOne({ _id: id }, { $inc: { version: 1 } })),
    });
    expect(up.skipped).toEqual(['ch-busy-up']);
  });
});
