import type { ClientSession, Db } from 'mongodb';
import { checkChapter, type AreaIndex } from '@mish/content';
import { touchIssueGuards } from '../../shared/issue-guard';
import type { ModelsPublicApi } from '../models';
import { CHAPTERS_COLLECTION, type ChapterDocument } from './chapter';
import { areaIdIndex, shownModels } from './validate';

/**
 * CH-039 (PV-8, #233, ADR 0009 R88): chapters with broken links to a model area. A link is broken when its area id no
 * longer exists in the model's texture (stable ids, R88) or the model is gone – the chapter check's AREA_LINK_MISSING
 * (CH-037). The number is stored on the chapter (`issueCount`), written by the chapter's own content writes and by the
 * model-event consumer (chapter-issues.consumer.ts), so `listChapters?hasIssues=true` is a plain query with a real
 * `total`.
 */

/**
 * One document per model whose events the chapters' projection of problems has seen: the newest model `version`
 * applied. Events of a model are not delivered in order (docs/events.md), so an older or repeated one is skipped. Every
 * chapter write over the model touches it too, before it reads the areas (shared/issue-guard.ts), so a write and a
 * consumer of the same model always conflict and one of them retries.
 */
export const CHAPTER_ISSUE_MODELS_COLLECTION = 'chapters_issue_models';

export interface ChapterIssueModelDocument {
  /** The model's id. */
  _id: string;
  /** The newest model version recomputed for (ModelDeleted carries last + 1, a tombstone); absent until an event. */
  version?: number;
  /** Bumped by every chapter write over the model (shared/issue-guard.ts). */
  writes?: number;
}

/** What the count reads of a chapter. */
type CountedChapter = Pick<ChapterDocument, 'content' | 'mainModelId' | 'subchapterModels' | 'mainAreas'>;

/**
 * Broken area links of the content and lost main areas (CH-051) against `areas` (the models' areas by stable id; a
 * missing model = no entry).
 */
export const brokenAreaLinks = (chapter: CountedChapter, areas: AreaIndex): number =>
  checkChapter(chapter.content, { title: 'x', areas, ...shownModels(chapter) }).filter(
    (f) => f.code === 'AREA_LINK_MISSING' || f.code === 'MAIN_AREA_MISSING',
  ).length;

/** Reads the areas of the models not read yet into `areas` (one getAreas per model; null = the model is gone). */
async function readAreas(
  models: ModelsPublicApi,
  ids: readonly string[],
  areas: Record<string, Readonly<Record<string, readonly string[]>>>,
  read: Set<string>,
): Promise<void> {
  const missing = [...new Set(ids)].filter((id) => !read.has(id));
  const loaded = await Promise.all(missing.map(async (id) => [id, await models.getAreas(id)] as const));
  for (const [id, a] of loaded) {
    read.add(id);
    if (a !== null) areas[id] = areaIdIndex(a);
  }
}

/**
 * A chapter's own write (create, update, import): count its broken links against the models read now and store the
 * count in the write's transaction (`db` is the database the write goes through: the app's or a job's pool). Called
 * inside the transaction's callback: it first touches the guard of every model of the chapter (shared/issue-guard.ts),
 * so a consumer of those models running at the same time – which cannot see a chapter newly added to the model –
 * conflicts with the write, then reads the areas; a retried write counts against fresh areas. Returns the count.
 */
export async function storeChapterIssues(
  db: Db,
  models: ModelsPublicApi,
  session: ClientSession,
  doc: CountedChapter & Pick<ChapterDocument, '_id' | 'modelIds'>,
): Promise<number> {
  await touchIssueGuards(db, CHAPTER_ISSUE_MODELS_COLLECTION, doc.modelIds, session);
  const collection = db.collection<ChapterDocument>(CHAPTERS_COLLECTION);
  const areas: Record<string, Readonly<Record<string, readonly string[]>>> = {};
  await readAreas(models, doc.modelIds, areas, new Set());
  const issueCount = brokenAreaLinks(doc, areas);
  await collection.updateOne({ _id: doc._id }, { $set: { issueCount } }, { session });
  return issueCount;
}

/**
 * After a model event: recompute every chapter over `modelId` for the model's `version` (skipped when that version or
 * a newer one was applied). Runs in the consumer's transaction and writes the model's guard first; a concurrent chapter
 * write over the model – also one that newly adds a chapter, which this cursor cannot see – touched the same guard
 * (storeChapterIssues), so one of them conflicts and retries. Each recomputed chapter also gets `issueSync + 1`. The
 * chapter's `version` does not change: this is no edit of the chapter (CH-023). Returns how many were recomputed.
 */
export async function recomputeModelChapters(
  db: Db,
  models: ModelsPublicApi,
  modelId: string,
  version: number,
  session: ClientSession,
): Promise<number> {
  const seen = db.collection<ChapterIssueModelDocument>(CHAPTER_ISSUE_MODELS_COLLECTION);
  const last = await seen.findOne({ _id: modelId }, { session });
  if (last?.version !== undefined && last.version >= version) return 0;
  await seen.updateOne({ _id: modelId }, { $set: { version } }, { session, upsert: true });
  const chapters = db.collection<ChapterDocument>(CHAPTERS_COLLECTION);
  const areas: Record<string, Readonly<Record<string, readonly string[]>>> = {};
  const read = new Set<string>();
  let count = 0;
  // A cursor over the index `modelIds`, in small batches: a chapter's content may be up to the document limit.
  const cursor = chapters.find(
    { modelIds: modelId },
    {
      session,
      projection: { content: 1, mainModelId: 1, subchapterModels: 1, mainAreas: 1, modelIds: 1 },
      batchSize: 16,
    },
  );
  for await (const doc of cursor) {
    await readAreas(models, doc.modelIds, areas, read);
    await chapters.updateOne(
      { _id: doc._id },
      { $set: { issueCount: brokenAreaLinks(doc, areas) }, $inc: { issueSync: 1 } },
      { session },
    );
    count++;
  }
  return count;
}
