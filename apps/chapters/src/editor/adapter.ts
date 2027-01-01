// The seam between the chapter editor page and the rich-text editor library (M2-10). The page knows only this
// interface: the document goes in and comes out as the block JSON of @mish/content (ChapterContent, R33), so the page,
// the Kontrola panel, the subchapter models, the preview and the save never depend on the library. The library's
// adapter is the only module that imports it, and it is loaded lazily on the editor routes only (nfr.md `editor` row).
import type { ComponentType, ReactNode, Ref } from 'react';
import type { AreaRef, ChapterContent } from '@mish/content';

/** An area of a model the teacher may link text to (texture area from the model's area CSV). */
export interface AreaChoice extends AreaRef {
  /** The area's colour now (for highlighting only; the link stores `areaId`, CH-037). */
  color: string;
  modelName: string;
  textureName: string;
  areaName: string;
}

/** A broken area link as Kontrola names it (`AREA_LINK_MISSING`): its text (trimmed) and its area reference. */
export interface AreaLinkTarget {
  text: string;
  area: AreaRef;
}

export interface ContentEditorHandle {
  /** The document as it is now, as block JSON (not yet sanitized: the page runs `parseContent` on it). */
  save: () => Promise<ChapterContent>;
  /** How many pasted pictures could not be stored (and were taken out) since the editor started. */
  lostPictures: () => number;
  /** Reports a change still waiting to `onChange` at once: before the page replaces the document (#756). */
  flush: () => void;
  /**
   * Moves the caret (and the view) to a block, e.g. from a Kontrola finding. Unknown ids are ignored. With `areaLink`
   * (a finding about a broken area link) the first link in the block to that very area with that text is selected, so
   * the area link shortcut changes it (#390); without such a link the caret goes to the block's start.
   */
  focusBlock: (blockId: string, areaLink?: AreaLinkTarget) => void;
  /** Opens the subchapter of a block (`''` = the introduction) without taking the keyboard (CH-060). */
  showBlock: (blockId: string) => void;
  /** Narrow windows: opens the panel of the outline, e.g. to reach what stands in it. */
  showOutline: () => void;
  /** Wraps the current selection in an area link (`mark.texture-link`), or changes the link the caret is in. */
  insertAreaLink: (area: AreaRef) => void;
}

export interface ContentEditorProps {
  /** The document to start from (the saved chapter or an empty one). Read once, when the editor starts. */
  initial: ChapterContent;
  /** imageId → `blob:` URL of the stored images of `initial` (R58, useChapterImages). Read once, like `initial`. */
  imageUrls?: ReadonlyMap<string, string>;
  /** Accessible name of the editing area. */
  label: string;
  /** Called after every change with the current document. */
  onChange: (content: ChapterContent) => void;
  /** The document changed and `onChange` will follow shortly: leaving has to ask from now on (#756). */
  onPending?: () => void;
  /**
   * The user asked to link the selected text to an area (toolbar button or shortcut); `current` is the link the caret
   * is in. The page opens its area dialog and calls `insertAreaLink` with the choice.
   */
  onAreaLinkRequest: (current: AreaRef | null) => void;
  /** Editing by subchapter (CH-060): one level-1 heading with its text is shown, the rest of the document is hidden. */
  byPart: boolean;
  onByPartChange: (byPart: boolean) => void;
  /** The shown subchapter's heading id (`''` = the introduction). */
  onPartChange: (key: string) => void;
  /** The model of the chapter, above the outline. */
  head?: ReactNode;
  /** What stands in the outline under the shown part: its model. */
  aside?: ReactNode;
  /** Subchapters with a model of their own, by heading id: its picture in the outline. */
  thumbs?: ReadonlyMap<string, { modelId: string; pictureId?: string | null | undefined }>;
  /** Where the outline goes: an element beside the editor, `null` until it is there; without it, above the text. */
  sideSlot?: HTMLElement | null;
  /** The subchapters (`''` = the introduction) that hold an error. */
  faulty?: ReadonlySet<string>;
  /** Those with a warning, marked more quietly. */
  warned?: ReadonlySet<string>;
  /** The editor failed to start (the page shows "Editor se nepodařilo spustit"). */
  onError: (error: unknown) => void;
  ref?: Ref<ContentEditorHandle>;
}

export type ContentEditorComponent = ComponentType<ContentEditorProps>;
