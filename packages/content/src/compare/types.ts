// The description of the difference between two states of a chapter (CH-042). Plain data only: it can be sent as JSON.
import type { FormatTag, MainArea, SubchapterModels } from '@mish/content';

/** One state of a chapter. What is not known (`undefined`) is not compared. */
export interface CompareSide {
  /** The chapter document; anything malformed inside is compared as it is. */
  readonly content: unknown;
  readonly name?: string;
  readonly description?: string;
  /** The chapter's default model. */
  readonly mainModelId?: string;
  readonly subchapterModels?: SubchapterModels;
  readonly mainAreas?: readonly MainArea[];
}

export interface Change<T> {
  readonly older: T;
  readonly newer: T;
}

export type BlockStatus = 'unchanged' | 'changed' | 'added' | 'removed' | 'moved';

export interface BlockEntry {
  /** The newer block's id, or the older one of a removed block. Unique within a diff. */
  readonly id: string;
  /** `moved`: only the place changed. A block changed and moved is `changed` with `moved`. */
  readonly status: BlockStatus;
  readonly moved: boolean;
  /** Travels with its moved subchapter: it counts as part of that one change. */
  readonly withSubchapter: boolean;
  /** Stays where it is when the order of the two states is matched. */
  readonly stable: boolean;
  /** The stored blocks, as they are. */
  readonly older: unknown;
  readonly newer: unknown;
  readonly olderId: string | null;
  readonly newerId: string | null;
  readonly olderIndex: number | null;
  readonly newerIndex: number | null;
  /** The subchapter (id in `ChapterDiff.subchapters`, null = the introduction) on each side. */
  readonly olderSubchapter: string | null;
  readonly newerSubchapter: string | null;
}

export type SubchapterStatus = 'same' | 'changed' | 'added' | 'removed' | 'moved';

export interface SubchapterEntry {
  /** The id of the level-1 header (the newer one if the two differ); null = the introduction. */
  readonly id: string | null;
  readonly olderId: string | null;
  readonly newerId: string | null;
  /** `moved`: only its place changed; `changed` may be `moved` too. */
  readonly status: SubchapterStatus;
  readonly moved: boolean;
  /** Plain text of the header; null on a side without the subchapter, and for the introduction. */
  readonly title: Change<string | null>;
  /** Present only when it differs and both sides say it. */
  readonly model?: Change<string | null>;
  readonly mainArea?: Change<MainArea | null>;
  /** The blocks shown in it (ids of `ChapterDiff.blocks`), in reading order. */
  readonly blockIds: readonly string[];
  readonly counts: {
    readonly changed: number;
    readonly added: number;
    readonly removed: number;
    readonly moved: number;
  };
}

export interface ChapterDiff {
  readonly name?: Change<string>;
  readonly description?: Change<string>;
  readonly mainModel?: Change<string>;
  /** The newer order, removed blocks after what preceded them. */
  readonly blocks: readonly BlockEntry[];
  readonly subchapters: readonly SubchapterEntry[];
  /** The documents without their blocks (time, version). */
  readonly document: Change<Readonly<Record<string, unknown>>>;
}

export interface Piece {
  readonly text: string;
  /** Whitespace before it. */
  readonly space: string;
  readonly format: readonly FormatTag[];
  /** `href` of a link, `area:<model>/<texture>/<area>` of an area link, null otherwise. */
  readonly link: string | null;
}

/** `format` and `link`: the same words, another format or another target. */
export type SegmentKind = 'same' | 'added' | 'removed' | 'format' | 'link';

export interface Segment {
  readonly kind: SegmentKind;
  readonly older: readonly Piece[];
  readonly newer: readonly Piece[];
}

export interface TextDiff {
  readonly segments: readonly Segment[];
  /** Less than half of the words are shared: better shown as the old text and then the new one. */
  readonly rewritten: boolean;
  readonly wordsAdded: number;
  readonly wordsRemoved: number;
}

export type PartStatus = 'same' | 'changed' | 'added' | 'removed';

export interface ItemDiff {
  readonly status: PartStatus;
  /** Position in the list read top to bottom (nested items included), and the nesting depth. */
  readonly older: { readonly index: number; readonly depth: number } | null;
  readonly newer: { readonly index: number; readonly depth: number } | null;
  readonly text: TextDiff;
}

export interface RowDiff {
  readonly status: PartStatus;
  readonly olderIndex: number | null;
  readonly newerIndex: number | null;
  /** By column; a column only one side has is all added or removed. */
  readonly cells: readonly TextDiff[];
}

interface DetailBase {
  /** Names of other things that differ: `type`, `level`, `style`, `file`, `credit`, `withHeadings`, … */
  readonly fields: readonly string[];
  readonly wordsAdded: number;
  readonly wordsRemoved: number;
}

export type BlockDetail = DetailBase &
  (
    | { readonly kind: 'text'; readonly text: TextDiff; readonly caption?: TextDiff }
    | { readonly kind: 'list'; readonly items: readonly ItemDiff[] }
    | { readonly kind: 'table'; readonly rows: readonly RowDiff[]; readonly caption: TextDiff }
    | { readonly kind: 'image'; readonly caption: TextDiff; readonly alt: TextDiff }
  );

export interface DiffSummary {
  /** A whole added, removed or moved subchapter is one change. */
  readonly changes: number;
  /** Subchapters (the introduction included) with at least one change. */
  readonly subchapters: number;
  readonly wordsAdded: number;
  readonly wordsRemoved: number;
  /** The chapter was too large to compare all its words: some blocks were counted without their order. */
  readonly wordsApproximate: boolean;
}
