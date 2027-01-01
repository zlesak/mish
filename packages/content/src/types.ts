// Chapter content (#25, R33): an Editor.js document restricted to the v1 plugins. These types are what
// `parseContent` (@mish/content/schema) returns, so every inline-HTML field here is already sanitized; a test keeps the
// zod schema and these types equal.
import type { WorkCredit } from './credit.js';

/** Inline HTML after the whitelist (`sanitizeInline`): only b, i, u, s, code, br, a[href], mark.texture-link. */
export type InlineHtml = string;

/**
 * Reference to a texture area of a model: what an area link (`mark.texture-link`) points at (CH-037, ADR 0009 R88).
 * Both ids are stable: a recolour or rename of the area keeps the link; the reader takes the colour to highlight from
 * the model's current areas.
 */
export interface AreaRef {
  readonly modelId: string;
  /** The texture's stable id (`Texture.id`). */
  readonly textureId: string;
  /** The area's stable id (`TextureArea.areaId`). */
  readonly areaId: string;
}

export interface ListItem {
  content: InlineHtml;
  meta?: Record<string, never>;
  items: ListItem[];
}

export type ListCounterType = 'numeric' | 'lower-roman' | 'upper-roman' | 'lower-alpha' | 'upper-alpha';

export interface ParagraphBlock {
  id: string;
  type: 'paragraph';
  data: { text: InlineHtml };
}

export interface HeaderBlock {
  id: string;
  type: 'header';
  /** Level 1 starts a subchapter (outline); 2–4 are its sections. */
  data: { text: InlineHtml; level: 1 | 2 | 3 | 4 };
}

export interface ListBlock {
  id: string;
  type: 'list';
  data: {
    style: 'ordered' | 'unordered';
    meta?: { start?: number; counterType?: ListCounterType };
    items: ListItem[];
  };
}

export interface QuoteBlock {
  id: string;
  type: 'quote';
  data: { text: InlineHtml; caption: InlineHtml; alignment?: 'left' | 'center' };
}

export interface TableBlock {
  id: string;
  type: 'table';
  /** `caption` is ours (the Editor.js table has none): a table needs a caption for screen readers (#49). */
  data: { withHeadings: boolean; content: InlineHtml[][]; caption?: InlineHtml };
}

export interface CodeBlock {
  id: string;
  type: 'code';
  /** Plain text, never HTML. */
  data: { code: string };
}

/** The image of an image block: an uploaded file by id, or a URL (see ImageBlock). */
export type ImageFile = { imageId: string } | { url: string };

export interface ImageBlock {
  id: string;
  type: 'image';
  /**
   * v1.1 (ADR 0007 R58, CH-033): a chapter stores an uploaded image by id (`{ imageId }`, read with
   * `getChapterImage`); `{ url }` is a static or `blob:` URL (role guides, a resolved image) or, on its way to the
   * server only, a data URL the server turns into a file. `width`/`height` are the stored image's (set by the server).
   * `alt` is required: the text for a screen reader (#49); an empty string is allowed and reported by the check.
   */
  data: {
    file: ImageFile;
    width?: number;
    height?: number;
    alt: string;
    caption: InlineHtml;
    /** The origin of the work (CH-069): plain text, absent when nothing is said. */
    credit?: WorkCredit;
    withBorder?: boolean;
    withBackground?: boolean;
    stretched?: boolean;
  };
}

/** A piece of an imported Moodle page that the import could not convert (#25 import, M2-11), kept as plain text. */
export interface UnconvertedBlock {
  id: string;
  type: 'unconverted';
  data: { origin: 'moodle'; text: string };
}

export type ContentBlock =
  ParagraphBlock | HeaderBlock | ListBlock | QuoteBlock | TableBlock | CodeBlock | ImageBlock | UnconvertedBlock;

export type BlockType = ContentBlock['type'];

export interface ChapterContent {
  time?: number;
  version?: string;
  blocks: ContentBlock[];
}

/**
 * The main area of a subchapter's model (CH-050, the chapter's `mainAreas`): an area of the model the subchapter shows
 * (its own, otherwise the default one, CH-020). `headingBlockId` null = the introduction.
 */
export interface MainArea {
  headingBlockId: string | null;
  textureId: string;
  areaId: string;
}
