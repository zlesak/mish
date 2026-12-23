import { plainText, type ChapterContent, type ContentBlock } from '@mish/content';
import { err, ok, type AppError, type Result } from '@mish/service-kit';
import { idSchema, type ChapterDocument, type ChapterInput } from '../chapter';

// PV-12 (#52, ADR 0009 R93, CH-040, CH-041): what an import into an existing chapter makes of it. Pure: the service
// writes the result through updateChapter's save (rules, history, events). Name, description and the main model stay
// the chapter's own (the teacher named the chapter, the archive's organization title is not asked for).

export type ImportMode = 'replace' | 'append';
export const IMPORT_MODES: readonly ImportMode[] = ['replace', 'append'];

/** The existing chapter an import is written into. */
export interface ImportTarget {
  readonly chapterId: string;
  readonly version: number;
  readonly mode: ImportMode;
}

const invalid = (pointer: string, code: string): Result<never, AppError> =>
  err({ code: 'REQUEST_INVALID', errors: [{ pointer, code }] });

/** The form parts before the file, as sent (each at most once; later repeats are ignored). */
export type FormFields = Partial<Record<'mainModelId' | 'targetChapterId' | 'targetVersion' | 'mode', string>>;
export const FORM_FIELDS: ReadonlySet<string> = new Set(['mainModelId', 'targetChapterId', 'targetVersion', 'mode']);

/**
 * The import's destination from the form (PV-12): `null` = a new chapter (then `mainModelId` is required), otherwise
 * the target chapter, its expected version and the mode – all three or none (IMPORT_TARGET_INCOMPLETE).
 */
export function parseTarget(fields: FormFields): Result<ImportTarget | null, AppError> {
  const { targetChapterId, targetVersion, mode } = fields;
  if (targetChapterId === undefined && targetVersion === undefined && mode === undefined) return ok(null);
  if (targetChapterId === undefined || targetVersion === undefined || mode === undefined) {
    const missing =
      targetChapterId === undefined ? 'targetChapterId' : targetVersion === undefined ? 'targetVersion' : 'mode';
    return invalid(`/${missing}`, 'IMPORT_TARGET_INCOMPLETE');
  }
  if (!idSchema.safeParse(targetChapterId).success) return invalid('/targetChapterId', 'PATTERN');
  if (!/^\d{1,15}$/.test(targetVersion)) return invalid('/targetVersion', 'INVALID_TYPE');
  const version = Number(targetVersion);
  if (version < 1) return invalid('/targetVersion', 'TOO_SMALL');
  if (!(IMPORT_MODES as readonly string[]).includes(mode)) return invalid('/mode', 'INVALID_VALUE');
  return ok({ chapterId: targetChapterId, version, mode: mode as ImportMode });
}

/**
 * A heading's text as the reader sees it: the content package's own inline parser drops the markup and decodes the
 * references (no regex stripping), then NFC with collapsed spaces.
 */
export function headingName(html: string): string {
  return plainText(html).normalize('NFC').replace(/\s+/g, ' ').trim();
}

const subchapterHeadings = (blocks: readonly ContentBlock[]) =>
  blocks.flatMap((b) =>
    b.type === 'header' && b.data.level === 1 ? [{ id: b.id, name: headingName(b.data.text) }] : [],
  );

/**
 * The imported blocks with ids the chapter does not use and has not used (#388: `taken` = the ids of the chapter and of
 * its history). An id names one subchapter for the whole history: a restore keeps a subchapter model for each heading
 * id the restored version has (CH-043), so an id reused for another subchapter would move its model there. `keep`
 * gives the block at an index an id chosen by the caller (CH-041: the id of the heading whose model it takes over).
 */
function freshIds(
  imported: readonly ContentBlock[],
  taken: ReadonlySet<string>,
  tag: string,
  keep: ReadonlyMap<number, string> = new Map(),
): ContentBlock[] {
  const used = new Set([...taken, ...keep.values()]);
  return imported.map((block, i) => {
    const kept = keep.get(i);
    if (kept !== undefined) return kept === block.id ? block : { ...block, id: kept };
    if (!used.has(block.id)) {
      used.add(block.id);
      return block;
    }
    // The suffix is kept whole and the id shortened in front of it (BLOCK_ID: at most 64 characters).
    const fresh = (suffix: string) => `${block.id.slice(0, 64 - suffix.length)}${suffix}`;
    let n = 1;
    let id = fresh(`-${tag}`);
    while (used.has(id)) id = fresh(`-${tag}${++n}`);
    used.add(id);
    return { ...block, id };
  });
}

/** How many of the chapter's main areas the composed chapter no longer has (the import's report names the number). */
export const droppedMainAreas = (current: ChapterDocument, composed: ChapterInput): number =>
  (current.mainAreas?.length ?? 0) - (composed.mainAreas?.length ?? 0);

/**
 * `replace`: the import is the content; CH-041 – a subchapter of the import whose heading has the name of a
 * subchapter of the chapter keeps that subchapter's model (the first such heading of the chapter counts); the first
 * such heading of the import takes over that heading's id, so it stays the same subchapter in the history (#388); the
 * other models go with their headings (CH-015). A main area goes with its heading in the same way, also for a
 * subchapter that has no model of its own; the introduction keeps its area, the default model stays. `append`: the
 * chapter's content stays as it is, the import's subchapters follow at the end, models and main areas stay. In both modes the other imported ids that the chapter or
 * its history (`historyIds`) already uses are made unique with `tag` (a short id of the import).
 */
export function composeImport(
  current: ChapterDocument,
  imported: ChapterContent,
  mode: ImportMode,
  tag: string,
  historyIds: ReadonlySet<string> = new Set(),
): ChapterInput {
  const own = {
    name: current.name,
    description: current.description,
    mainModelId: current.mainModelId,
  };
  const taken = new Set([...historyIds, ...current.content.blocks.map((b) => b.id)]);
  if (mode === 'append') {
    const blocks = [...current.content.blocks, ...freshIds(imported.blocks, taken, tag)];
    const kept = { subchapterModels: [...current.subchapterModels], mainAreas: [...(current.mainAreas ?? [])] };
    return { ...own, content: { ...current.content, blocks }, ...kept };
  }
  const modelByHeading = new Map(current.subchapterModels.map((s) => [s.headingBlockId, s.modelId]));
  const areaByHeading = new Map((current.mainAreas ?? []).map((a) => [a.headingBlockId, a]));
  const byName = new Map<string, { readonly headingId: string; readonly modelId: string | undefined }>();
  const headings = subchapterHeadings(current.content.blocks);
  // A heading with a model goes first; one with only a main area takes a name no model claimed.
  for (const has of [modelByHeading, areaByHeading]) {
    for (const heading of headings) {
      if (has.has(heading.id) && !byName.has(heading.name))
        byName.set(heading.name, { headingId: heading.id, modelId: modelByHeading.get(heading.id) });
    }
  }
  const keep = new Map<number, string>();
  const modelAt = new Map<number, string>();
  const claimed = new Set<string>();
  imported.blocks.forEach((block, i) => {
    if (block.type !== 'header' || block.data.level !== 1) return;
    const match = byName.get(headingName(block.data.text));
    if (match === undefined) return;
    if (match.modelId !== undefined) modelAt.set(i, match.modelId);
    if (claimed.has(match.headingId)) return;
    claimed.add(match.headingId);
    keep.set(i, match.headingId);
  });
  const blocks = freshIds(imported.blocks, taken, tag, keep);
  const subchapterModels = [...modelAt].map(([i, modelId]) => ({ headingBlockId: blocks[i]!.id, modelId }));
  const mainAreas = (current.mainAreas ?? []).filter((a) => a.headingBlockId === null || claimed.has(a.headingBlockId));
  return { ...own, content: { ...imported, blocks }, subchapterModels, mainAreas };
}
