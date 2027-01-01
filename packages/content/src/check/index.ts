// Chapter check (#49) as a pure function over the document: the editor's Kontrola panel, the server before saving
// (errors) and before publishing (warnings). Every finding carries a code for the text catalogue and, where it has a
// place in the document, the `blockId` the panel links to. Texts are not here (FE-06): the UI turns codes into texts.
import { blockTexts } from '../text/index.js';
import { inlineText, parseInline, type InlineNode } from '../sanitize/inline.js';
import { buildOutline, orphanedSubchapterModels, type Outline, type SubchapterModels } from '../outline/index.js';
import type { AreaRef, ChapterContent, ContentBlock, ListItem, MainArea } from '../types.js';

export type CheckSeverity = 'error' | 'warning';

export type CheckCode =
  // errors: block saving
  | 'CHAPTER_TITLE_EMPTY'
  | 'CHAPTER_CONTENT_EMPTY'
  | 'AREA_LINK_MISSING'
  | 'MAIN_AREA_MISSING'
  // warnings: publishing asks first
  | 'LINK_TEXT_NOT_DESCRIPTIVE'
  | 'IMAGE_ALT_MISSING'
  | 'IMAGE_CREDIT_MISSING'
  | 'SUBCHAPTER_WITHOUT_MODEL'
  | 'SUBCHAPTER_WITHOUT_TEXT'
  | 'SUBCHAPTER_MODEL_ORPHANED'
  | 'SUBCHAPTER_MAIN_AREA_ORPHANED'
  | 'INTERNAL_LINK_MISSING'
  | 'INTERNAL_LINK_DRAFT'
  | 'INTERNAL_LINK_RESTRICTED'
  | 'TABLE_HEADINGS_MISSING'
  | 'TABLE_CAPTION_MISSING'
  | 'HEADING_LEVEL_SKIPPED'
  | 'MOODLE_BLOCK_UNCONVERTED';

export interface CheckFinding {
  severity: CheckSeverity;
  code: CheckCode;
  /** The block to link to in the editor; absent for findings about the whole chapter. */
  blockId?: string;
  params?: Record<string, string | number>;
}

/**
 * Areas the chapter may link to: model id → texture id → stable area ids (`TextureArea.areaId`, CH-037), built from
 * the chapter's models and their textures' areas. A link to an area outside this index is an error (a removed area).
 */
export type AreaIndex = Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;

export interface CheckContext {
  title: string;
  areas: AreaIndex;
  subchapterModels?: SubchapterModels;
  /** The default model: what a subchapter without its own (and the introduction) shows, for `mainAreas` (CH-020). */
  mainModelId?: string | undefined;
  mainAreas?: readonly MainArea[] | undefined;
  /** The document as last saved: names the subchapter whose header was deleted (SUBCHAPTER_MODEL_ORPHANED). */
  previous?: ChapterContent;
  /**
   * Internal link targets (`targetKey`) known not to exist (CH-035): only the editor can look them up, so the server's
   * check leaves it out. A target missing here is simply not judged (still loading, or the lookup failed).
   */
  missingTargets?: ReadonlySet<string>;
  /** CH-070: targets that are drafts (students don't see them); looked up like `missingTargets`. */
  draftTargets?: ReadonlySet<string>;
  /** CH-070: published chapters some readers of this one may not open (getChapterLinkReach). */
  restrictedTargets?: ReadonlySet<string>;
}

export type InternalTargetKind = 'chapter' | 'model' | 'quiz';

/** What an internal link points at (R59): a chapter, a model or a quiz of this application. */
export interface InternalTarget {
  kind: InternalTargetKind;
  id: string;
}

const INTERNAL_PATH = /^\/(chapters|models|quizzes)\/([A-Za-z0-9_-]{1,64})(?:[?#].*)?$/;
const KIND_OF_SEGMENT: Readonly<Record<string, InternalTargetKind>> = {
  chapters: 'chapter',
  models: 'model',
  quizzes: 'quiz',
};
const SEGMENT_OF_KIND: Readonly<Record<InternalTargetKind, string>> = {
  chapter: 'chapters',
  model: 'models',
  quiz: 'quizzes',
};

/** The relative address the link dialog writes for a target (R59: a plain relative link, no new kind of mark). */
export const internalHref = ({ kind, id }: InternalTarget) => `/${SEGMENT_OF_KIND[kind]}/${id}`;

/** The target of an internal link (`/chapters/{id}`, `/models/{id}`, `/quizzes/{id}`), or null for any other address. */
export function parseInternalHref(href: string): InternalTarget | null {
  const match = INTERNAL_PATH.exec(href.trim());
  return match ? { kind: KIND_OF_SEGMENT[match[1]!]!, id: match[2]! } : null;
}

export const targetKey = ({ kind, id }: InternalTarget) => `${kind}:${id}`;

export const SEVERITY: Readonly<Record<CheckCode, CheckSeverity>> = {
  CHAPTER_TITLE_EMPTY: 'error',
  CHAPTER_CONTENT_EMPTY: 'error',
  AREA_LINK_MISSING: 'error',
  MAIN_AREA_MISSING: 'error',
  LINK_TEXT_NOT_DESCRIPTIVE: 'warning',
  IMAGE_ALT_MISSING: 'warning',
  IMAGE_CREDIT_MISSING: 'warning',
  SUBCHAPTER_WITHOUT_MODEL: 'warning',
  SUBCHAPTER_WITHOUT_TEXT: 'warning',
  SUBCHAPTER_MODEL_ORPHANED: 'warning',
  SUBCHAPTER_MAIN_AREA_ORPHANED: 'warning',
  INTERNAL_LINK_MISSING: 'warning',
  INTERNAL_LINK_DRAFT: 'warning',
  INTERNAL_LINK_RESTRICTED: 'warning',
  TABLE_HEADINGS_MISSING: 'warning',
  TABLE_CAPTION_MISSING: 'warning',
  HEADING_LEVEL_SKIPPED: 'warning',
  MOODLE_BLOCK_UNCONVERTED: 'warning',
};

/** CH-022: link texts that say nothing about the target (compared lower case, without trailing punctuation). */
export const NON_DESCRIPTIVE_LINK_TEXTS: ReadonlySet<string> = new Set([
  'zde',
  'tady',
  'sem',
  'odkaz',
  'odkaz zde',
  'klikněte zde',
  'klikni zde',
  'klikněte sem',
  'více',
  'více informací',
  'další',
  'here',
  'click here',
  'link',
  'more',
  'read more',
]);

const TRAILING_PUNCTUATION = /[\s.,;:!?…]/u;

function linkKey(text: string): string {
  const key = text.toLowerCase().replace(/\s+/g, ' ').trim();
  // From the end, one character at a time: a `…+$` pattern takes quadratic time on a long run that is not at the end.
  let end = key.length;
  while (end > 0 && TRAILING_PUNCTUATION.test(key[end - 1]!)) end -= 1;
  return key.slice(0, end);
}

/** Inline-HTML fields of a block. */
function inlineFields(block: ContentBlock): string[] {
  const items = (list: ListItem[]): string[] => list.flatMap((i) => [i.content, ...items(i.items)]);
  switch (block.type) {
    case 'paragraph':
    case 'header':
      return [block.data.text];
    case 'quote':
      return [block.data.text, block.data.caption];
    case 'list':
      return items(block.data.items);
    case 'table':
      return [...block.data.content.flat(), block.data.caption ?? ''];
    case 'image':
      return [block.data.caption];
    default:
      return [];
  }
}

type Link = { kind: 'link'; text: string; href: string } | { kind: 'area'; text: string; area: AreaRef };

function linksOf(nodes: readonly InlineNode[], out: Link[] = []): Link[] {
  for (const node of nodes) {
    if (node.kind === 'link') out.push({ kind: 'link', text: inlineText(node.children), href: node.href });
    else if (node.kind === 'area') out.push({ kind: 'area', text: inlineText(node.children), area: node.area });
    if ('children' in node) linksOf(node.children, out);
  }
  return out;
}

/** Every internal link of a document, with the block it is in and its text (for the editor's existence check). */
export function internalLinks(content: ChapterContent): (InternalTarget & { blockId: string; text: string })[] {
  return content.blocks.flatMap((block) =>
    inlineFields(block)
      .flatMap((html) => linksOf(parseInline(html)))
      .flatMap((link) => {
        const target = link.kind === 'link' ? parseInternalHref(link.href) : null;
        return target ? [{ ...target, blockId: block.id, text: link.text.trim() }] : [];
      }),
  );
}

/** The areas the text links to (CH-037), in reading order. */
export function areaLinks(content: ChapterContent): AreaRef[] {
  return content.blocks.flatMap((block) =>
    inlineFields(block)
      .flatMap((html) => linksOf(parseInline(html)))
      .flatMap((link) => (link.kind === 'area' ? [link.area] : [])),
  );
}

/** CH-037: a link resolves when its model's texture still has an area with its stable id. */
export const areaExists = (areas: AreaIndex, { modelId, textureId, areaId }: AreaRef): boolean =>
  Object.hasOwn(areas, modelId) &&
  Object.hasOwn(areas[modelId]!, textureId) &&
  areas[modelId]![textureId]!.includes(areaId);

const hasText = (block: ContentBlock) => blockTexts(block).length > 0;

/**
 * CH-050: the main area of a subchapter belongs to the model it shows. One whose heading is gone goes with it (saving
 * drops it), so it is only announced; without a default model (the editor, CH-004) there is nothing to judge it by.
 */
function checkMainAreas(
  ctx: CheckContext,
  outline: Outline,
  add: (code: CheckCode, blockId?: string, params?: CheckFinding['params']) => void,
) {
  if (!ctx.mainAreas?.length) return;
  const titles = new Map(outline.subchapters.map((s) => [s.id, s.title]));
  const before = new Map(ctx.previous ? buildOutline(ctx.previous).subchapters.map((s) => [s.id, s.title]) : []);
  for (const { headingBlockId, textureId, areaId } of ctx.mainAreas) {
    const own =
      headingBlockId !== null && Object.hasOwn(ctx.subchapterModels ?? {}, headingBlockId)
        ? ctx.subchapterModels![headingBlockId]
        : undefined;
    const modelId = own ?? ctx.mainModelId;
    if (modelId === undefined) continue;
    const params = { modelId, textureId, areaId };
    if (headingBlockId !== null && !titles.has(headingBlockId)) {
      add('SUBCHAPTER_MAIN_AREA_ORPHANED', headingBlockId, { title: before.get(headingBlockId) ?? '', ...params });
    } else if (!areaExists(ctx.areas, params)) {
      const title = headingBlockId === null ? '' : titles.get(headingBlockId)!;
      // The introduction and a heading without text are told apart, also where only the params travel (an operation).
      const place = headingBlockId === null ? 'intro' : title === '' ? 'untitled' : 'subchapter';
      add('MAIN_AREA_MISSING', headingBlockId ?? undefined, { place, title, ...params });
    }
  }
}

export function checkChapter(content: ChapterContent, ctx: CheckContext): CheckFinding[] {
  const findings: CheckFinding[] = [];
  const add = (code: CheckCode, blockId?: string, params?: CheckFinding['params']) =>
    findings.push({ severity: SEVERITY[code], code, ...(blockId ? { blockId } : {}), ...(params ? { params } : {}) });

  if (ctx.title.trim() === '') add('CHAPTER_TITLE_EMPTY');
  // CH-003: at least one block with non-empty text (an image counts by its caption or alt).
  if (!content.blocks.some(hasText)) add('CHAPTER_CONTENT_EMPTY');

  // CH-069: one finding for all pictures without an author or a licence, said once, leading to the first of them.
  const uncredited = content.blocks.filter(
    (b) => b.type === 'image' && !(b.data.credit?.author && b.data.credit.license),
  );
  const reportedLinkTexts = new Set<string>();
  let previousLevel = 0;
  for (const block of content.blocks) {
    for (const link of inlineFields(block).flatMap((html) => linksOf(parseInline(html)))) {
      if (link.kind === 'area' && !areaExists(ctx.areas, link.area)) {
        // The whole reference, so the editor can go to exactly this link (#390); the text names it to the teacher.
        const { modelId, textureId, areaId } = link.area;
        add('AREA_LINK_MISSING', block.id, { text: link.text.trim(), modelId, textureId, areaId });
      }
      const target = link.kind === 'link' ? parseInternalHref(link.href) : null;
      if (target) {
        const key = targetKey(target);
        const code = ctx.missingTargets?.has(key)
          ? 'INTERNAL_LINK_MISSING'
          : ctx.draftTargets?.has(key)
            ? 'INTERNAL_LINK_DRAFT'
            : ctx.restrictedTargets?.has(key)
              ? 'INTERNAL_LINK_RESTRICTED'
              : null;
        if (code) add(code, block.id, { text: link.text.trim(), kind: target.kind });
      }
      const key = linkKey(link.text);
      if (key !== '' && NON_DESCRIPTIVE_LINK_TEXTS.has(key) && !reportedLinkTexts.has(key)) {
        reportedLinkTexts.add(key);
        add('LINK_TEXT_NOT_DESCRIPTIVE', block.id, { text: link.text.trim() });
      }
    }
    switch (block.type) {
      case 'image':
        if (block.data.alt.trim() === '') add('IMAGE_ALT_MISSING', block.id);
        if (block === uncredited[0]) add('IMAGE_CREDIT_MISSING', block.id, { count: uncredited.length });
        break;
      case 'table':
        if (!block.data.withHeadings) add('TABLE_HEADINGS_MISSING', block.id);
        if (!block.data.caption || inlineText(parseInline(block.data.caption)).trim() === '') {
          add('TABLE_CAPTION_MISSING', block.id);
        }
        break;
      case 'header':
        // The chapter title is the page's h1, so content headers start at level 1 and go down one level at a time.
        if (block.data.level > previousLevel + 1) {
          add('HEADING_LEVEL_SKIPPED', block.id, { from: previousLevel, to: block.data.level });
        }
        previousLevel = block.data.level;
        break;
      case 'unconverted':
        add('MOODLE_BLOCK_UNCONVERTED', block.id);
        break;
    }
  }

  const outline = buildOutline(content, ctx.subchapterModels);
  const byId = new Map(content.blocks.map((b) => [b.id, b]));
  for (const sub of outline.subchapters) {
    if (sub.modelId === null) add('SUBCHAPTER_WITHOUT_MODEL', sub.id, { title: sub.title });
    const body = sub.blockIds
      .map((id) => byId.get(id)!)
      .filter((b) => b.type !== 'header')
      .some(hasText);
    if (!body) add('SUBCHAPTER_WITHOUT_TEXT', sub.id, { title: sub.title });
  }
  for (const orphan of orphanedSubchapterModels(content, ctx.subchapterModels ?? {}, ctx.previous)) {
    add('SUBCHAPTER_MODEL_ORPHANED', orphan.blockId, { title: orphan.title, modelId: orphan.modelId });
  }
  checkMainAreas(ctx, outline, add);
  return findings;
}

/** Whether the findings block saving (any error). */
export const hasCheckErrors = (findings: readonly CheckFinding[]) => findings.some((f) => f.severity === 'error');
