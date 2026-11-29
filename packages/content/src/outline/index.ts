// Outline of a chapter (CH-018, CH-019 rewritten for v1, #50): subchapters are the level-1 headers in document order,
// identified by the header's block id. Editor.js keeps a block's id when its text changes or the block moves, so a
// subchapter keeps its id (and its model in `subchapterModels`) across renames and reordering; the old system keyed
// models by header text and generated `fallback-` ids.
import { plainText } from '../sanitize/inline.js';
import type { ChapterContent, HeaderBlock } from '../types.js';

/** Model per subchapter: header block id → model id (the chapter's `subchapterModels`, R25). */
export type SubchapterModels = Readonly<Record<string, string>>;

export interface OutlineSection {
  /** Block id of the header (level 2–4). */
  id: string;
  title: string;
  level: 2 | 3 | 4;
}

export interface Subchapter {
  /** Block id of the level-1 header: the stable subchapter id. */
  id: string;
  title: string;
  /** The subchapter's own model, or null (the chapter's main model is shown). */
  modelId: string | null;
  /** Headers of level 2–4 up to the next subchapter (CH-019). */
  sections: OutlineSection[];
  /** The unit of the subchapter: its header and every block up to the next level-1 header. */
  blockIds: string[];
}

export interface Outline {
  /** Blocks before the first level-1 header (shown with the chapter, not in the subchapter list). */
  introBlockIds: string[];
  subchapters: Subchapter[];
}

const isHeader = (block: { type: string }): block is HeaderBlock => block.type === 'header';

export function buildOutline(content: ChapterContent, subchapterModels: SubchapterModels = {}): Outline {
  const outline: Outline = { introBlockIds: [], subchapters: [] };
  let current: Subchapter | undefined;
  for (const block of content.blocks) {
    if (isHeader(block) && block.data.level === 1) {
      current = {
        id: block.id,
        title: plainText(block.data.text).trim(),
        modelId: Object.hasOwn(subchapterModels, block.id) ? subchapterModels[block.id]! : null,
        sections: [],
        blockIds: [block.id],
      };
      outline.subchapters.push(current);
      continue;
    }
    if (!current) {
      outline.introBlockIds.push(block.id);
      continue;
    }
    current.blockIds.push(block.id);
    if (isHeader(block)) {
      current.sections.push({
        id: block.id,
        title: plainText(block.data.text).trim(),
        level: block.data.level as 2 | 3 | 4,
      });
    }
  }
  return outline;
}

/** A subchapter model whose header no longer exists (deleted, or demoted below level 1). */
export interface OrphanedSubchapterModel {
  /** Id of the header that had the model. */
  blockId: string;
  modelId: string;
  /** The header's text in the previous version of the document, or '' when it is not known. */
  title: string;
}

/**
 * #50: subchapter models left without their header, so the editor can warn "Subchapter X had model Y" before the
 * mapping is dropped. `previous` is the document as last saved (for the title of the deleted header).
 */
export function orphanedSubchapterModels(
  content: ChapterContent,
  subchapterModels: SubchapterModels,
  previous?: ChapterContent,
): OrphanedSubchapterModel[] {
  const current = new Set(buildOutline(content).subchapters.map((s) => s.id));
  const titles = new Map(previous ? buildOutline(previous).subchapters.map((s) => [s.id, s.title] as const) : []);
  return Object.entries(subchapterModels)
    .filter(([blockId]) => !current.has(blockId))
    .map(([blockId, modelId]) => ({ blockId, modelId, title: titles.get(blockId) ?? '' }));
}
