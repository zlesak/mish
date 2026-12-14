import type { ChapterContent, ContentBlock } from '@mish/content';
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

/** A heading's text as the reader sees it: no markup, entities decoded, spaces collapsed (NFC). */
export function headingName(html: string): string {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim();
}

const subchapterHeadings = (blocks: readonly ContentBlock[]) =>
  blocks.flatMap((b) =>
    b.type === 'header' && b.data.level === 1 ? [{ id: b.id, name: headingName(b.data.text) }] : [],
  );

/**
 * The imported blocks with ids the chapter does not use yet (append: the import's own `moodle-N` ids would collide
 * with an earlier import into the same chapter, and a document refuses a duplicate id).
 */
function freshIds(imported: readonly ContentBlock[], taken: ReadonlySet<string>, tag: string): ContentBlock[] {
  const used = new Set(taken);
  return imported.map((block) => {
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

/**
 * `replace`: the import is the content; CH-041 – a subchapter of the import whose heading has the name of a
 * subchapter of the chapter keeps that subchapter's model (the first such heading of the chapter counts); the other
 * models go with their headings (CH-015). `append`: the chapter's content stays as it is, the import's subchapters
 * follow at the end, the subchapter models stay. `tag` (a short id of the import) makes colliding ids unique.
 */
export function composeImport(
  current: ChapterDocument,
  imported: ChapterContent,
  mode: ImportMode,
  tag: string,
): ChapterInput {
  const own = {
    name: current.name,
    description: current.description,
    mainModelId: current.mainModelId,
  };
  if (mode === 'append') {
    const blocks = [
      ...current.content.blocks,
      ...freshIds(imported.blocks, new Set(current.content.blocks.map((b) => b.id)), tag),
    ];
    return { ...own, content: { ...current.content, blocks }, subchapterModels: [...current.subchapterModels] };
  }
  const modelByHeading = new Map(current.subchapterModels.map((s) => [s.headingBlockId, s.modelId]));
  const modelByName = new Map<string, string>();
  for (const heading of subchapterHeadings(current.content.blocks)) {
    const model = modelByHeading.get(heading.id);
    if (model !== undefined && !modelByName.has(heading.name)) modelByName.set(heading.name, model);
  }
  const subchapterModels = subchapterHeadings(imported.blocks).flatMap((heading) => {
    const modelId = modelByName.get(heading.name);
    return modelId === undefined ? [] : [{ headingBlockId: heading.id, modelId }];
  });
  return { ...own, content: imported, subchapterModels };
}
