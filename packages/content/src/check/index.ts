// Chapter check (#49) as a pure function over the document: the editor's Kontrola panel, the server before saving
// (errors) and before publishing (warnings). Every finding carries a code for the text catalogue and, where it has a
// place in the document, the `blockId` the panel links to. Texts are not here (FE-06): the UI turns codes into texts.
import { blockTexts } from '../text/index.js';
import { inlineText, parseInline, type InlineNode } from '../sanitize/inline.js';
import { buildOutline, orphanedSubchapterModels, type SubchapterModels } from '../outline/index.js';
import type { AreaRef, ChapterContent, ContentBlock, ListItem } from '../types.js';

export type CheckSeverity = 'error' | 'warning';

export type CheckCode =
  // errors: block saving
  | 'CHAPTER_TITLE_EMPTY'
  | 'CHAPTER_CONTENT_EMPTY'
  | 'AREA_LINK_MISSING'
  // warnings: publishing asks first
  | 'LINK_TEXT_NOT_DESCRIPTIVE'
  | 'IMAGE_ALT_MISSING'
  | 'SUBCHAPTER_WITHOUT_MODEL'
  | 'SUBCHAPTER_WITHOUT_TEXT'
  | 'SUBCHAPTER_MODEL_ORPHANED'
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
 * Areas the chapter may link to: model id → texture id → area colours (`#rrggbb`, lower case), built from the
 * chapter's models and their texture CSVs. A link to an area outside this index is an error.
 */
export type AreaIndex = Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;

export interface CheckContext {
  title: string;
  areas: AreaIndex;
  subchapterModels?: SubchapterModels;
  /** The document as last saved: names the subchapter whose header was deleted (SUBCHAPTER_MODEL_ORPHANED). */
  previous?: ChapterContent;
}

export const SEVERITY: Readonly<Record<CheckCode, CheckSeverity>> = {
  CHAPTER_TITLE_EMPTY: 'error',
  CHAPTER_CONTENT_EMPTY: 'error',
  AREA_LINK_MISSING: 'error',
  LINK_TEXT_NOT_DESCRIPTIVE: 'warning',
  IMAGE_ALT_MISSING: 'warning',
  SUBCHAPTER_WITHOUT_MODEL: 'warning',
  SUBCHAPTER_WITHOUT_TEXT: 'warning',
  SUBCHAPTER_MODEL_ORPHANED: 'warning',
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

const linkKey = (text: string) =>
  text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\s.,;:!?…]+$/u, '');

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

type Link = { kind: 'link'; text: string } | { kind: 'area'; text: string; area: AreaRef };

function linksOf(nodes: readonly InlineNode[], out: Link[] = []): Link[] {
  for (const node of nodes) {
    if (node.kind === 'link') out.push({ kind: 'link', text: inlineText(node.children) });
    else if (node.kind === 'area') out.push({ kind: 'area', text: inlineText(node.children), area: node.area });
    if ('children' in node) linksOf(node.children, out);
  }
  return out;
}

export const areaExists = (areas: AreaIndex, { modelId, textureId, color }: AreaRef): boolean =>
  Object.hasOwn(areas, modelId) &&
  Object.hasOwn(areas[modelId]!, textureId) &&
  areas[modelId]![textureId]!.includes(color);

const hasText = (block: ContentBlock) => blockTexts(block).length > 0;

export function checkChapter(content: ChapterContent, ctx: CheckContext): CheckFinding[] {
  const findings: CheckFinding[] = [];
  const add = (code: CheckCode, blockId?: string, params?: CheckFinding['params']) =>
    findings.push({ severity: SEVERITY[code], code, ...(blockId ? { blockId } : {}), ...(params ? { params } : {}) });

  if (ctx.title.trim() === '') add('CHAPTER_TITLE_EMPTY');
  // CH-003: at least one block with non-empty text (an image counts by its caption or alt).
  if (!content.blocks.some(hasText)) add('CHAPTER_CONTENT_EMPTY');

  const reportedLinkTexts = new Set<string>();
  let previousLevel = 0;
  for (const block of content.blocks) {
    for (const link of inlineFields(block).flatMap((html) => linksOf(parseInline(html)))) {
      if (link.kind === 'area' && !areaExists(ctx.areas, link.area)) {
        add('AREA_LINK_MISSING', block.id, { text: link.text.trim(), modelId: link.area.modelId });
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
  return findings;
}

/** Whether the findings block saving (any error). */
export const hasCheckErrors = (findings: readonly CheckFinding[]) => findings.some((f) => f.severity === 'error');
