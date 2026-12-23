import { Global, Inject, Injectable, Module } from '@nestjs/common';
import type { MongoClient } from 'mongodb';
import { checkChapter, type AreaIndex, type ChapterContent } from '@mish/content';
import { KIT_MONGO } from '@mish/service-kit';
import { ModelChapterAreaLinks, type ChapterAreaLinkLoss, type ModelAreas } from '../models';
import { CHAPTERS_COLLECTION, type ChapterDocument } from './chapter';
import { areaIdIndex, shownModels } from './validate';

/** Chapters read for one preview (index `modelIds`); the impact list itself stops at 200 (model.yaml). */
export const MODEL_CHAPTERS_LIMIT = 500;

/**
 * Per texture, the area ids present in both versions (stable ids, ADR 0009 R88: a recolour or rename keeps the id):
 * a link resolves with it iff it resolves with before AND after.
 */
function intersect(before: ModelAreas, after: ModelAreas): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const kept = areaIdIndex(after);
  for (const [textureId, ids] of Object.entries(areaIdIndex(before))) {
    if (!Object.hasOwn(kept, textureId)) continue;
    const next = new Set(kept[textureId]);
    out[textureId] = ids.filter((id) => next.has(id));
  }
  return out;
}

/** The chapter's fields that place its main areas; without them only the links of the text are counted. */
type ModelsOfChapter = Partial<Pick<ChapterDocument, 'mainModelId' | 'subchapterModels' | 'mainAreas'>>;

/**
 * Area links of `content` and main areas (CH-051) to `modelId` that do not resolve against `areas` (the chapter check,
 * CH-037 / #49).
 */
function missingLinks(
  content: ChapterContent,
  modelId: string,
  areas: Readonly<Record<string, readonly string[]>>,
  { mainModelId = '', subchapterModels = [], mainAreas }: ModelsOfChapter,
): number {
  const index: AreaIndex = { [modelId]: areas };
  const placed = shownModels({ mainModelId, subchapterModels, mainAreas });
  return checkChapter(content, { title: 'x', areas: index, ...placed }).filter(
    (f) => (f.code === 'AREA_LINK_MISSING' || f.code === 'MAIN_AREA_MISSING') && f.params?.['modelId'] === modelId,
  ).length;
}

/**
 * Links that resolve now and would not after the replacement, per chapter (MOD-019, R63). With I = before ∩ after,
 * the links missing against I are those missing against before OR after; minus those missing against before leaves
 * exactly the ones that work now and break. A link that is broken already is not this replacement's doing.
 */
export function lostLinks(
  content: ChapterContent,
  modelId: string,
  before: ModelAreas,
  after: ModelAreas,
  chapter: ModelsOfChapter = {},
): number {
  return (
    missingLinks(content, modelId, intersect(before, after), chapter) -
    missingLinks(content, modelId, areaIdIndex(before), chapter)
  );
}

/**
 * The `models` port ModelChapterAreaLinks (MOD-019): chapters over a model whose area links would lose their target.
 * Reads the chapters' own collection only; no authorization (the preview is for the model's owner and admins, who
 * see every chapter, R35).
 */
@Injectable()
export class ModelChapterAreaLinksImpl extends ModelChapterAreaLinks {
  constructor(@Inject(KIT_MONGO) private readonly mongo: MongoClient) {
    super();
  }

  override async areaLinksLost(
    modelId: string,
    before: ModelAreas,
    after: ModelAreas,
  ): Promise<readonly ChapterAreaLinkLoss[]> {
    const out: ChapterAreaLinkLoss[] = [];
    const cursor = this.mongo
      .db()
      .collection<ChapterDocument>(CHAPTERS_COLLECTION)
      .find(
        { modelIds: modelId },
        { projection: { name: 1, content: 1, mainModelId: 1, subchapterModels: 1, mainAreas: 1 } },
      )
      .sort({ nameKey: 1, _id: 1 })
      .limit(MODEL_CHAPTERS_LIMIT);
    // One chapter in memory at a time: a chapter's content may be up to the document limit.
    for await (const doc of cursor) {
      const links = lostLinks(doc.content, modelId, before, after, doc);
      if (links > 0) out.push({ chapterId: doc._id, name: doc.name === '' ? null : doc.name, links });
    }
    return out;
  }
}

/**
 * Provides ModelChapterAreaLinks app-wide. Global, so ModelsModule gets it without importing `chapters` (which imports
 * `models`): the dependencies stay one-way (chapters → models). Depends only on Mongo; AppModule imports it (V11-9,
 * decided by the orchestrator so chapters.module.ts stays untouched).
 */
@Global()
@Module({
  providers: [{ provide: ModelChapterAreaLinks, useClass: ModelChapterAreaLinksImpl }],
  exports: [ModelChapterAreaLinks],
})
export class ModelChapterAreaLinksModule {}
