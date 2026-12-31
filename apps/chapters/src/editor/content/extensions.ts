// The Tiptap extensions of the chapter editor (R33, M2-10): the v1 tool set over Tiptap's MIT packages only, plus the
// pieces the block format needs and Tiptap lacks: block ids, the area link (textureColorLinkTool of the old editor),
// table and quote captions, an image with alt and caption, and the read-only block of a Moodle import.
import { Extension, Mark, mergeAttributes, Node, type AnyExtension, type Editor } from '@tiptap/core';
import { Heading } from '@tiptap/extension-heading';
import { Image } from '@tiptap/extension-image';
import { Table, TableCell, TableHeader, TableRow, type TableOptions } from '@tiptap/extension-table';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Blockquote } from '@tiptap/extension-blockquote';
import { Bold } from '@tiptap/extension-bold';
import { Code } from '@tiptap/extension-code';
import { CodeBlock } from '@tiptap/extension-code-block';
import { Document } from '@tiptap/extension-document';
import { HardBreak } from '@tiptap/extension-hard-break';
import { Italic } from '@tiptap/extension-italic';
import { Link } from '@tiptap/extension-link';
import { BulletList, ListItem, ListKeymap, OrderedList } from '@tiptap/extension-list';
import { Paragraph } from '@tiptap/extension-paragraph';
import { Strike } from '@tiptap/extension-strike';
import { Text } from '@tiptap/extension-text';
import { Underline } from '@tiptap/extension-underline';
import { Dropcursor, Gapcursor, UndoRedo } from '@tiptap/extensions';
import { areaRef, isAllowedImageUrl, safeHref, type AreaRef } from '@mish/content';

/** The id of a stored chapter image (@mish/content/schema IMAGE_ID; not imported: zod stays off this chunk). */
const IMAGE_ID = /^[0-9a-f]{24}$/;
import { newBlockId } from './convert';
import { BLOCK_IDS_META, Parts } from './parts';
import { PastedImages, type PastedImagesOptions } from './pastedImages';

/** Node types that are blocks of the document (one `data-bid` each). */
const BLOCK_TYPES = [
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'blockquote',
  'codeBlock',
  'table',
  'image',
  'unconverted',
];

/** A string attribute kept in an HTML attribute of the same node. */
const htmlAttr = (name: string, html: string, keepOnSplit = true) => ({
  default: null as string | null,
  keepOnSplit,
  parseHTML: (el: HTMLElement) => el.getAttribute(html),
  renderHTML: (attrs: Record<string, unknown>) => (attrs[name] ? { [html]: attrs[name] } : {}),
});

/**
 * Block ids (`data-bid`) on every top-level block. Not copied when a block is split (Enter), and a plugin gives a new
 * id to any top-level block without one or with a duplicate (split, paste), so ids stay unique and stable while the
 * teacher types: a new heading keeps the id its subchapter model is stored under.
 */
export const BlockIds = Extension.create({
  name: 'blockIds',
  addGlobalAttributes() {
    return [
      { types: BLOCK_TYPES, attributes: { bid: htmlAttr('bid', 'data-bid', false) } },
      {
        types: ['bulletList', 'orderedList', 'listItem', 'image'],
        attributes: { meta: htmlAttr('meta', 'data-meta') },
      },
      { types: ['blockquote'], attributes: { align: htmlAttr('align', 'data-align') } },
    ];
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('mishBlockIds'),
        appendTransaction: (transactions, old, state) => {
          if (!transactions.some((tr) => tr.docChanged)) return null;
          const seen = new Set<string>();
          const tr = state.tr;
          // A block the edit left as it was keeps its id, wherever a copy of it was put.
          const before = new Set(old.doc.content.content);
          const kept = new Set(
            state.doc.content.content.flatMap((node) => (before.has(node) ? [node.attrs['bid'] as string] : [])),
          );
          state.doc.forEach((node, offset) => {
            if (!BLOCK_TYPES.includes(node.type.name)) return;
            const bid = node.attrs['bid'] as string | null;
            if (bid && !seen.has(bid) && (before.has(node) || !kept.has(bid))) {
              seen.add(bid);
              return;
            }
            const id = newBlockId();
            seen.add(id);
            tr.setNodeAttribute(offset, 'bid', id);
          });
          // Part of the edit's own undo step: Undo gives the blocks their ids back, and a subchapter its model.
          return tr.docChanged ? tr.setMeta(BLOCK_IDS_META, true) : null;
        },
      }),
    ];
  },
});

export interface AreaLinkOptions {
  /** The teacher asked to link the selection to an area (shortcut); `current` = the link the caret is in. */
  onRequest: (current: AreaRef | null) => void;
  /** The shortcut was pressed with nothing to link: nothing selected and the caret outside an area link (#390). */
  onUnavailable: () => void;
  /**
   * An area link in pasted content whose model, texture or colour is not well-formed (DEVCR-M2-10 MINOR 5): the link is
   * not kept (the server's whitelist would drop it anyway), its text stays, and the editor tells the teacher.
   */
  onInvalid: (text: string) => void;
}

/** The area link (#48, CH-037): `mark.texture-link` with the model, texture and stable area id, as @mish/content stores it. */
export const AreaLink = Mark.create<AreaLinkOptions>({
  name: 'areaLink',
  inclusive: false,
  excludes: 'areaLink link',
  addOptions() {
    return { onRequest: () => undefined, onUnavailable: () => undefined, onInvalid: () => undefined };
  },
  addAttributes() {
    return {
      modelId: htmlAttr('modelId', 'data-model-id'),
      textureId: htmlAttr('textureId', 'data-texture-id'),
      areaId: htmlAttr('areaId', 'data-area-id'),
    };
  },
  parseHTML() {
    return [
      {
        tag: 'mark.texture-link',
        getAttrs: (el: HTMLElement) => {
          if (areaRef(el.dataset['modelId'], el.dataset['textureId'], el.dataset['areaId'])) return null;
          this.options.onInvalid(el.textContent ?? '');
          return false;
        },
      },
    ];
  },
  renderHTML({ HTMLAttributes }) {
    return ['mark', { class: 'texture-link', ...HTMLAttributes }, 0];
  },
  addKeyboardShortcuts() {
    return {
      // The same rule as "Vložit" → "Oblast modelu" (#390). Either way the handler returns true, so the editor calls
      // preventDefault on the key.
      'Mod-Shift-a': () => {
        if (canLinkArea(this.editor)) this.options.onRequest(currentArea(this.editor.getAttributes(this.name)));
        else this.options.onUnavailable();
        return true;
      },
    };
  },
});

/**
 * Whether there is something to link to an area: selected text, or the caret in an area link (to change it). Without
 * either a link would only be a stored mark for the next typed text (#390), so the menu item, the shortcut and
 * `insertAreaLink` all ask this.
 */
export const canLinkArea = (editor: Editor) => !editor.state.selection.empty || editor.isActive('areaLink');

/** The area link's attributes as an AreaRef, or null. */
export function currentArea(attrs: Record<string, unknown>): AreaRef | null {
  const { modelId, textureId, areaId } = attrs;
  return typeof modelId === 'string' && typeof textureId === 'string' && typeof areaId === 'string'
    ? { modelId, textureId, areaId }
    : null;
}

/**
 * A table in a box of its own, so a wide one scrolls without the text around it (#727). Only in the editor's view: the
 * HTML the content is read from stays a plain table.
 */
export const ScrollingTable = Table.extend<TableOptions & { regionLabel: string }>({
  addOptions() {
    return { ...(this.parent?.() as TableOptions), regionLabel: '' };
  },
  addNodeView() {
    return () => {
      const dom = document.createElement('div');
      dom.className = 'tableWrapper';
      // The keyboard reaches a box that scrolls (WCAG 2.1.1, #1000): a named group in the tab order.
      dom.tabIndex = 0;
      dom.setAttribute('role', 'group');
      if (this.options.regionLabel) dom.setAttribute('aria-label', this.options.regionLabel);
      const contentDOM = dom.appendChild(document.createElement('table')).appendChild(document.createElement('tbody'));
      return { dom, contentDOM };
    };
  },
});

export interface CaptionOptions {
  /** Visible label of a caption by kind (from the text catalogue), shown before it. */
  labels: { table: string; quote: string };
}

/**
 * The caption of the table or quote before it (table.data.caption for screen readers, #49; quote.data.caption). Tiptap
 * has neither, so it is a sibling block merged back into its table or quote when the document is read (convert.ts).
 */
export const Caption = Node.create<CaptionOptions>({
  name: 'caption',
  group: 'block',
  content: 'inline*',
  addOptions() {
    return { labels: { table: '', quote: '' } };
  },
  addAttributes() {
    return {
      kind: {
        default: 'table',
        parseHTML: (el) => el.getAttribute('data-caption-kind'),
        renderHTML: (attrs) => ({ 'data-caption-kind': attrs['kind'] }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-caption-kind]' }];
  },
  renderHTML({ HTMLAttributes, node }) {
    const kind = node.attrs['kind'] === 'quote' ? 'quote' : 'table';
    return ['div', { ...HTMLAttributes, class: 'mish-caption', 'data-label': this.options.labels[kind] }, 0];
  },
});

/**
 * An image with its alt text and caption: a stored chapter image by id (R58, `data-image-id`, shown through a `blob:`
 * URL or not at all while it loads), or a data URL while it is being uploaded (the server refuses a data URL on save, #234 T4).
 */
export const ChapterImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      caption: {
        default: '',
        parseHTML: (el: HTMLElement) => el.getAttribute('data-caption') ?? '',
        renderHTML: (attrs: Record<string, unknown>) => ({ 'data-caption': attrs['caption'] ?? '' }),
      },
      imageId: htmlAttr('imageId', 'data-image-id'),
    };
  },
  // DEVCR-M2-10 MINOR 2: only an image kept in the document (a checked data URL, R33) is parsed; a pasted image from
  // anywhere else (https:, javascript:, a relative path) is left out, so the page never requests it (CSP img-src)
  // and no broken image is left for the teacher to delete.
  parseHTML() {
    return [
      {
        tag: 'img[src]',
        getAttrs: (el: HTMLElement) =>
          isAllowedImageUrl(el.getAttribute('src') ?? '') || isStoredImage(el) ? null : false,
      },
    ];
  },
}).configure({ inline: false, allowBase64: true });

/** A stored image (R58): a valid id, shown through this page's `blob:` URL or not yet (empty `src`); nothing else loads. */
function isStoredImage(el: HTMLElement): boolean {
  const src = el.getAttribute('src') ?? '';
  return IMAGE_ID.test(el.getAttribute('data-image-id') ?? '') && (src === '' || src.startsWith('blob:'));
}

/** A piece of a Moodle import that could not be converted (M2-11): shown read-only, kept as it was. */
export const Unconverted = Node.create({
  name: 'unconverted',
  group: 'block',
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      origin: {
        default: 'moodle',
        parseHTML: (el) => el.getAttribute('data-unconverted'),
        renderHTML: (a) => ({ 'data-unconverted': a['origin'] }),
      },
      text: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-text') ?? '',
        renderHTML: (a) => ({ 'data-text': a['text'] }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-unconverted]' }];
  },
  renderHTML({ HTMLAttributes, node }) {
    return ['div', { ...HTMLAttributes, class: 'mish-unconverted' }, String(node.attrs['text'] ?? '')];
  },
});

/**
 * Headings inside the editor are not h1–h4 elements: the page has one h1 (its title) and the editor sits under h2
 * sections, so a content heading is a `role="heading"` with `aria-level` one below its level (as the reader shows it,
 * level 1 → h2). Our HTML (convert.ts) still reads `<h1>`–`<h4>`; Tiptap writes the `data-heading-level` form.
 */
export const ChapterHeading = Heading.extend({
  parseHTML() {
    return [
      ...this.options.levels.map((level) => ({ tag: `h${level}`, attrs: { level } })),
      {
        tag: 'div[data-heading-level]',
        getAttrs: (el: HTMLElement) => {
          const level = Number(el.getAttribute('data-heading-level'));
          return this.options.levels.includes(level as 1 | 2 | 3 | 4) ? { level } : false;
        },
      },
    ];
  },
  renderHTML({ node, HTMLAttributes }) {
    const level = Number(node.attrs['level']);
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        role: 'heading',
        'aria-level': String(level + 1),
        'data-heading-level': String(level),
        class: `mish-heading mish-heading-${level}`,
      }),
      0,
    ];
  },
}).configure({ levels: [1, 2, 3, 4] });

export interface ChapterExtensionsOptions {
  onAreaLinkRequest: AreaLinkOptions['onRequest'];
  onInvalidAreaLink?: AreaLinkOptions['onInvalid'];
  onAreaLinkUnavailable?: AreaLinkOptions['onUnavailable'];
  captionLabels: CaptionOptions['labels'];
  /** The name of the box a table scrolls in. */
  tableRegionLabel?: string;
  /**
   * Uploads a picture that arrives as a data URL in pasted content (CH-033). Without it such a picture stays in the
   * document as it is (the round-trip tests); the editor always passes it.
   */
  storeImage?: PastedImagesOptions['store'];
  onImageFailed?: PastedImagesOptions['onFailed'];
  /** By subchapter (CH-060): an edit that would reach past the shown part was not made. */
  onPartsRefused?: () => void;
}

/** Everything the editor runs with (R33): no Tiptap Pro or platform extensions. */
export function chapterExtensions({
  onAreaLinkRequest,
  onInvalidAreaLink = () => undefined,
  onAreaLinkUnavailable = () => undefined,
  captionLabels,
  tableRegionLabel = '',
  storeImage,
  onImageFailed = () => undefined,
  onPartsRefused = () => undefined,
}: ChapterExtensionsOptions): AnyExtension[] {
  return [
    // The starter kit's extensions one by one, in its order: the kit would bundle the horizontal rule and the
    // trailing node as well, which a chapter does not have (nfr.md: the editor's budget).
    Bold,
    Blockquote,
    BulletList,
    Code,
    CodeBlock,
    Document,
    Dropcursor,
    Gapcursor,
    HardBreak,
    UndoRedo,
    Italic,
    ListItem,
    ListKeymap,
    // Links only to http(s), mailto and relative URLs, the same check as the server's whitelist.
    Link.configure({
      openOnClick: false,
      autolink: false,
      linkOnPaste: false,
      isAllowedUri: (url) => safeHref(url) !== null,
      HTMLAttributes: { target: null, rel: null },
    }),
    OrderedList,
    Paragraph,
    Strike,
    Text,
    Underline,
    ChapterHeading,
    ScrollingTable.configure({ resizable: false, regionLabel: tableRegionLabel }),
    TableRow,
    TableHeader,
    TableCell,
    ChapterImage,
    Caption.configure({ labels: captionLabels }),
    Unconverted,
    AreaLink.configure({
      onRequest: onAreaLinkRequest,
      onUnavailable: onAreaLinkUnavailable,
      onInvalid: onInvalidAreaLink,
    }),
    BlockIds,
    Parts.configure({ onRefused: onPartsRefused }),
    ...(storeImage ? [PastedImages.configure({ store: storeImage, onFailed: onImageFailed })] : []),
  ];
}
