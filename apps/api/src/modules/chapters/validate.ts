import { checkChapter, type AreaIndex, type ChapterContent, type CheckFinding, type MainArea } from '@mish/content';
import { parseContent } from '@mish/content/schema';
import { err, ok, type AppError, type ProblemFieldError, type Result } from '@mish/service-kit';
import { MAX_CHAPTER_MODELS, type ChapterInput, type SubchapterModel } from './chapter';
import type { ModelAreas, ModelsPublicApi } from '../models';

/** A chapter that passed every domain rule of a save, ready to be written. */
export interface PreparedChapter {
  readonly name: string;
  readonly description: string | null;
  /** Validated and sanitized by @mish/content (T-B7-01): only this value is ever stored. */
  readonly content: ChapterContent;
  readonly mainModelId: string;
  readonly subchapterModels: SubchapterModel[];
  readonly mainAreas: MainArea[];
  readonly modelIds: string[];
  /** Check findings that do not block saving (warnings, #49). */
  readonly warnings: CheckFinding[];
}

const fail = (code: AppError['code'], errors: ProblemFieldError[]): Result<never, AppError> => err({ code, errors });

/** JSON Pointer of a finding's block (`/content/blocks/<i>`), the chapter content when it has none. */
function blockPointer(content: ChapterContent, blockId: string | undefined): string {
  if (blockId === undefined) return '/content/blocks';
  const index = content.blocks.findIndex((b) => b.id === blockId);
  return index < 0 ? '/content/blocks' : `/content/blocks/${index}`;
}

/** The stored fields that say which model each subchapter shows and where it turns, as `checkChapter` takes them. */
export const shownModels = (chapter: {
  readonly mainModelId: string;
  readonly subchapterModels: readonly SubchapterModel[];
  readonly mainAreas?: readonly MainArea[] | undefined;
}) => ({
  mainModelId: chapter.mainModelId,
  subchapterModels: Object.fromEntries(chapter.subchapterModels.map((s) => [s.headingBlockId, s.modelId])),
  mainAreas: chapter.mainAreas ?? [],
});

/**
 * Findings of `checkChapter` as field errors (code = the check code, pointer = the block, or the entry of `mainAreas`).
 */
export function findingErrors(
  content: ChapterContent,
  findings: readonly CheckFinding[],
  mainAreas: readonly MainArea[] = [],
): ProblemFieldError[] {
  return findings.map((f) => ({
    pointer:
      f.code === 'MAIN_AREA_MISSING'
        ? `/mainAreas/${mainAreas.findIndex((a) => a.headingBlockId === (f.blockId ?? null))}`
        : blockPointer(content, f.blockId),
    code: f.code,
    ...(f.params === undefined ? {} : { params: f.params }),
  }));
}

/** Findings as `ContentFinding` (chapter.yaml) for the publish response. */
export const toContentFindings = (findings: readonly CheckFinding[]) =>
  findings.map((f) => ({
    code: f.code,
    ...(f.blockId === undefined ? {} : { blockId: f.blockId }),
    ...(f.params === undefined ? {} : { params: f.params }),
  }));

/** CH-017: main model first, then the distinct subchapter models in document order (by their heading's position). */
export function deriveModelIds(
  content: ChapterContent,
  mainModelId: string,
  subchapterModels: readonly SubchapterModel[],
): string[] {
  const position = new Map(content.blocks.map((b, i) => [b.id, i]));
  const ordered = [...subchapterModels].sort(
    (a, b) => (position.get(a.headingBlockId) ?? 0) - (position.get(b.headingBlockId) ?? 0),
  );
  return [...new Set([mainModelId, ...ordered.map((s) => s.modelId)])];
}

/** The chapter's area index from the models module (one getAreas per distinct model, at most 20, CH-029). */
export async function loadAreas(
  models: ModelsPublicApi,
  modelIds: readonly string[],
): Promise<{ areas: AreaIndex; missing: string[] }> {
  const loaded = await Promise.all(modelIds.map(async (id) => [id, await models.getAreas(id)] as const));
  const areas: Record<string, Readonly<Record<string, readonly string[]>>> = {};
  const missing: string[] = [];
  for (const [id, a] of loaded) {
    if (a === null) missing.push(id);
    else areas[id] = areaIdIndex(a);
  }
  return { areas, missing };
}

/** CH-037: one model's entry of `AreaIndex` – texture id → the stable ids of its areas (ADR 0009 R88). */
export const areaIdIndex = (areas: ModelAreas): Record<string, string[]> =>
  Object.fromEntries(Object.entries(areas).map(([textureId, list]) => [textureId, list.map((a) => a.areaId)]));

/**
 * The domain rules of createChapter / updateChapter, after authorization and the shape check (checkOrder `validate`):
 * CH-001/021 name, content schema + sanitizing (R33, R34, CONTENT_INVALID with pointers), CH-015 subchapter headings,
 * CH-029 at most 20 models, CH-005 models exist, and the chapter check (#49: its errors block saving).
 */
export async function prepareChapter(
  input: ChapterInput,
  models: ModelsPublicApi,
): Promise<Result<PreparedChapter, AppError>> {
  // CH-021, CH-001
  const name = input.name.trim();
  if (name === '') return fail('VALIDATION_FAILED', [{ pointer: '/name', code: 'CHAPTER_TITLE_EMPTY' }]);

  // R33/R34, T-B7-01/04: every save goes through parseContent, which validates and sanitizes inline HTML.
  const parsed = parseContent(input.content);
  if (!parsed.ok) {
    return fail(
      'CONTENT_INVALID',
      parsed.errors.map((e) => ({ pointer: `/content${e.pointer}`, code: e.code, params: e.params })),
    );
  }
  const content = parsed.content;

  // CH-015: a subchapter model belongs to a level-1 heading of this document, each heading at most once.
  const subchapterModels = input.subchapterModels ?? [];
  const headings = new Set(content.blocks.filter((b) => b.type === 'header' && b.data.level === 1).map((b) => b.id));
  const seen = new Set<string>();
  const headingErrors: ProblemFieldError[] = [];
  subchapterModels.forEach((s, i) => {
    const pointer = `/subchapterModels/${i}/headingBlockId`;
    if (!headings.has(s.headingBlockId)) headingErrors.push({ pointer, code: 'SUBCHAPTER_HEADING_INVALID' });
    else if (seen.has(s.headingBlockId)) headingErrors.push({ pointer, code: 'SUBCHAPTER_HEADING_DUPLICATE' });
    seen.add(s.headingBlockId);
  });
  // CH-050: the same for main areas; the introduction (null) is one more place, used at most once.
  const mainAreas = (input.mainAreas ?? []).map(({ headingBlockId, textureId, areaId }) => ({
    headingBlockId,
    textureId,
    areaId,
  }));
  const placed = new Set<string | null>();
  mainAreas.forEach(({ headingBlockId }, i) => {
    const pointer = `/mainAreas/${i}/headingBlockId`;
    if (headingBlockId !== null && !headings.has(headingBlockId))
      headingErrors.push({ pointer, code: 'SUBCHAPTER_HEADING_INVALID' });
    else if (placed.has(headingBlockId)) headingErrors.push({ pointer, code: 'SUBCHAPTER_HEADING_DUPLICATE' });
    placed.add(headingBlockId);
  });
  if (headingErrors.length > 0) return fail('VALIDATION_FAILED', headingErrors);

  // CH-029 before anything asks the models module (bounds the calls below).
  const modelIds = deriveModelIds(content, input.mainModelId, subchapterModels);
  if (modelIds.length > MAX_CHAPTER_MODELS) {
    return fail('VALIDATION_FAILED', [
      { pointer: '/subchapterModels', code: 'CHAPTER_TOO_MANY_MODELS', params: { max: MAX_CHAPTER_MODELS } },
    ]);
  }

  // CH-005: every referenced model exists (any state; publication is checked when publishing).
  const { areas, missing } = await loadAreas(models, modelIds);
  if (missing.length > 0) {
    const gone = new Set(missing);
    const errors: ProblemFieldError[] = [];
    if (gone.has(input.mainModelId)) errors.push({ pointer: '/mainModelId', code: 'MODEL_NOT_FOUND' });
    subchapterModels.forEach((s, i) => {
      if (gone.has(s.modelId)) errors.push({ pointer: `/subchapterModels/${i}/modelId`, code: 'MODEL_NOT_FOUND' });
    });
    return fail('VALIDATION_FAILED', errors);
  }

  // #49: errors of the chapter check block saving (CH-003 empty content, area links outside the chapter's models).
  const findings = checkChapter(content, {
    title: name,
    areas,
    ...shownModels({ mainModelId: input.mainModelId, subchapterModels, mainAreas }),
  });
  const errors = findings.filter((f) => f.severity === 'error');
  if (errors.length > 0) return fail('CONTENT_INVALID', findingErrors(content, errors, mainAreas));

  return ok({
    name,
    description: input.description ?? null,
    content,
    mainModelId: input.mainModelId,
    subchapterModels: subchapterModels.map((s) => ({ headingBlockId: s.headingBlockId, modelId: s.modelId })),
    mainAreas,
    modelIds,
    warnings: findings.filter((f) => f.severity === 'warning'),
  });
}
