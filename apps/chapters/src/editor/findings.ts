// What the editor checks while the teacher writes (#49, mishappfrontend#79): the server's own pure check
// (`checkChapter` of @mish/content, run by the API on save and publish) over the document as `parseContent` sanitizes
// it, plus the two things the API refuses before it runs the check: a document the schema refuses (a block that cannot
// be stored) and a missing main model (CH-004). Errors block saving; warnings make publishing ask first.
import {
  buildOutline,
  checkChapter,
  SEVERITY,
  type AreaIndex,
  type ChapterContent,
  type CheckCode,
  type CheckSeverity,
  type MainArea,
  type SubchapterModels,
} from '@mish/content';
import { CONTENT_LIMITS, parseContent, utf8Length } from '@mish/content/schema';

/**
 * What the save request carries besides the document (name ≤ 200 characters, description ≤ 2000, up to 200 subchapter
 * models, the envelope): about 20 kB at the very most. Kontrola keeps this much of the 2 MiB request free, so a document
 * it accepts never reaches nginx's or the app's 413 (DEVCR-V11-6 MAJOR-2).
 */
export const REQUEST_ENVELOPE_BYTES = 32 * 1024;

export type EditorFindingCode = CheckCode | 'CHAPTER_MAIN_MODEL_MISSING' | 'BLOCK_INVALID' | 'DOCUMENT_TOO_LARGE';

export interface EditorFinding {
  severity: CheckSeverity;
  code: EditorFindingCode;
  /** The block to go to in the editor. */
  blockId?: string;
  params?: Record<string, string | number>;
}

export interface HeldArea {
  readonly textureId: string;
  readonly areaId: string;
  /**
   * Set while a change of model keeps the area out of the chapter (CH-050): the model it belongs to (it comes back
   * when that model is shown again), whether that was the subchapter's own, the own model the change left it with
   * (`to`), the order of the changes (`at`) and the area's name for the notice.
   */
  readonly dropped?: {
    readonly modelId: string;
    readonly own: boolean;
    readonly to?: string | undefined;
    readonly at: number;
    readonly name: string;
  };
}

/** Main areas as the editor holds them (CH-050): heading block id → area; `''` = the introduction. */
export type MainAreas = Readonly<Record<string, HeldArea>>;

/** Own keys only: a heading id may be the name of an object member (`constructor`). */
export const areaAt = (areas: MainAreas | undefined, key: string): HeldArea | undefined =>
  areas && Object.hasOwn(areas, key) ? areas[key] : undefined;

/** The areas the chapter has now: without those a change of model keeps out. */
export const activeAreas = (areas: MainAreas): MainAreas =>
  Object.fromEntries(Object.entries(areas).filter(([, area]) => !area.dropped));

export const mainAreasOf = (list: readonly MainArea[]): MainAreas =>
  Object.fromEntries(
    list.map(({ headingBlockId, textureId, areaId }) => [headingBlockId ?? '', { textureId, areaId }]),
  );

const mainAreaList = (areas: MainAreas): MainArea[] =>
  Object.entries(activeAreas(areas)).map(([key, { textureId, areaId }]) => ({
    headingBlockId: key || null,
    textureId,
    areaId,
  }));

export interface EditorCheckInput {
  title: string;
  /** The document from the editor (block JSON, not yet sanitized). */
  raw: ChapterContent;
  mainModelId: string | null;
  subchapterModels: SubchapterModels;
  mainAreas?: MainAreas;
  areas: AreaIndex;
  /** False while the chapter's models are loading: area links are not judged yet (no false "missing area"). */
  areasReady: boolean;
  /** Titles of level-1 headings seen during this session (block id → text), for the orphaned-model warning. */
  knownTitles: Readonly<Record<string, string>>;
  /** Internal link targets (`targetKey`) the lookup found missing (CH-035, useLinkTargets); absent = none known. */
  missingTargets?: ReadonlySet<string>;
  /** CH-070: drafts among the targets, and chapters some readers may not open. */
  draftTargets?: ReadonlySet<string>;
  restrictedTargets?: ReadonlySet<string>;
}

export interface EditorCheck {
  /** The sanitized document to save and preview, or null when the schema refuses it. */
  content: ChapterContent | null;
  findings: EditorFinding[];
}

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The block a schema error points at (`/blocks/<i>/…`). */
function blockOf(raw: ChapterContent, pointer: string): string | undefined {
  const index = /^\/blocks\/(\d+)/.exec(pointer)?.[1];
  const block = index === undefined ? undefined : raw.blocks[Number(index)];
  return typeof block?.id === 'string' ? block.id : undefined;
}

/** The document as the save request carries it (UTF-8 JSON). */
const documentBytes = (raw: ChapterContent) => utf8Length(JSON.stringify(raw));

export function checkEditor(input: EditorCheckInput): EditorCheck {
  const findings: EditorFinding[] = [];
  if (!input.mainModelId) findings.push({ severity: 'error', code: 'CHAPTER_MAIN_MODEL_MISSING' });
  const parsed = parseContent(input.raw);
  if (parsed.ok && documentBytes(input.raw) > CONTENT_LIMITS.requestBytes - REQUEST_ENVELOPE_BYTES) {
    findings.push({ severity: 'error', code: 'DOCUMENT_TOO_LARGE' });
    return { content: null, findings };
  }
  if (!parsed.ok) {
    for (const error of parsed.errors) {
      if (error.params.reason === 'document-too-large') {
        findings.push({ severity: 'error', code: 'DOCUMENT_TOO_LARGE' });
        continue;
      }
      const blockId = blockOf(input.raw, error.pointer);
      if (findings.some((f) => f.code === 'BLOCK_INVALID' && f.blockId === blockId)) continue;
      findings.push({
        severity: 'error',
        code: 'BLOCK_INVALID',
        ...(blockId ? { blockId } : {}),
        params: { reason: error.params.reason },
      });
    }
    return { content: null, findings };
  }
  // The orphaned-model warning names the deleted heading by the text it had when last seen.
  const previous: ChapterContent = {
    blocks: Object.entries(input.knownTitles).map(([id, title]) => ({
      id,
      type: 'header',
      data: { text: escapeHtml(title), level: 1 },
    })),
  };
  for (const finding of checkChapter(parsed.content, {
    title: input.title,
    areas: input.areas,
    subchapterModels: input.subchapterModels,
    mainModelId: input.mainModelId ?? undefined,
    mainAreas: mainAreaList(input.mainAreas ?? {}),
    previous,
    ...(input.missingTargets ? { missingTargets: input.missingTargets } : {}),
    ...(input.draftTargets ? { draftTargets: input.draftTargets } : {}),
    ...(input.restrictedTargets ? { restrictedTargets: input.restrictedTargets } : {}),
  })) {
    if ((finding.code === 'AREA_LINK_MISSING' || finding.code === 'MAIN_AREA_MISSING') && !input.areasReady) continue;
    findings.push(finding);
  }
  // A deleted heading takes its area with it, also one a change of model was keeping out: announced the same way
  // (CH-050). Raised here, with the name the area had then: its model may not be read, or be none any more.
  const headings = new Set(buildOutline(parsed.content).subchapters.map((s) => s.id));
  for (const [key, { dropped }] of Object.entries(input.mainAreas ?? {})) {
    if (!key || !dropped || headings.has(key)) continue;
    findings.push({
      severity: 'warning',
      code: 'SUBCHAPTER_MAIN_AREA_ORPHANED',
      blockId: key,
      params: { title: input.knownTitles[key] ?? '', area: dropped.name },
    });
  }
  return { content: parsed.content, findings };
}

export const hasErrors = (findings: readonly EditorFinding[]) => findings.some((f) => f.severity === 'error');
export const severityOf = (code: EditorFindingCode): CheckSeverity =>
  code in SEVERITY ? SEVERITY[code as CheckCode] : 'error';

/** Level-1 heading titles of a document (block id → text), to remember for the orphaned-model warning. */
export function subchapterTitles(content: ChapterContent | null): Record<string, string> {
  if (!content) return {};
  // The editor's raw document may hold a block the schema would refuse: only well-formed level-1 headings count.
  const headings = (Array.isArray(content.blocks) ? content.blocks : []).filter(
    (b) => b?.type === 'header' && typeof b.id === 'string' && typeof b.data?.text === 'string' && b.data.level === 1,
  );
  return Object.fromEntries(buildOutline({ blocks: headings }).subchapters.map((s) => [s.id, s.title]));
}

/**
 * The subchapter models to save: only those whose level-1 heading is still in the document (CH-015: the API refuses
 * others). A deleted heading's model was announced by SUBCHAPTER_MODEL_ORPHANED before; saving drops it.
 */
export function subchapterModelsToSave(content: ChapterContent, models: SubchapterModels) {
  return buildOutline(content, models)
    .subchapters.filter((s) => s.modelId !== null)
    .map((s) => ({ headingBlockId: s.id, modelId: s.modelId! }));
}

/** The main areas to save (CH-050): of the introduction and of the level-1 headings the document still has. */
export function mainAreasToSave(content: ChapterContent, areas: MainAreas): MainArea[] {
  const saved = new Map(mainAreaList(areas).map((area) => [area.headingBlockId ?? '', area]));
  return ['', ...buildOutline(content).subchapters.map((s) => s.id)].flatMap((key) => saved.get(key) ?? []);
}

/**
 * Field errors of a refused save (422 CONTENT_INVALID / VALIDATION_FAILED: `errors[].code` + `pointer`) as findings
 * on their blocks (`/content/blocks/<i>`), so the Kontrola panel can show and link them like its own.
 */
export function serverFindings(
  errors: readonly { pointer?: string; code: string; params?: Record<string, unknown> }[] | undefined,
  content: ChapterContent,
  mainAreas: readonly MainArea[] = [],
): EditorFinding[] {
  return (errors ?? []).map((error) => {
    // The stored-size refusal (2 MiB once images are ids, R58) is the document's, not a block's (DEVCR-V11-5 R2-1).
    if (error.params?.['reason'] === 'document-too-large')
      return { severity: 'error' as const, code: 'DOCUMENT_TOO_LARGE' };
    const index = /^\/content\/blocks\/(\d+)/.exec(error.pointer ?? '')?.[1];
    const entry = /^\/mainAreas\/(\d+)/.exec(error.pointer ?? '')?.[1];
    const blockId =
      index !== undefined
        ? content.blocks[Number(index)]?.id
        : entry === undefined
          ? undefined
          : (mainAreas[Number(entry)]?.headingBlockId ?? undefined);
    const params = Object.fromEntries(
      Object.entries(error.params ?? {}).filter(
        (entry): entry is [string, string | number] => typeof entry[1] === 'string' || typeof entry[1] === 'number',
      ),
    );
    return {
      severity: 'error' as const,
      code: error.code as EditorFindingCode,
      ...(blockId ? { blockId } : {}),
      ...(Object.keys(params).length > 0 ? { params } : {}),
    };
  });
}
