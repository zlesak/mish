// The rich-text editor of a chapter over Tiptap (user decision after the editor spike, SPIKE-editor.md; MIT packages
// only): the adapter of ../adapter.ts. The page sees block JSON only; this module and ./convert.ts are the only ones
// that know Tiptap. Loaded lazily (./index.ts), so no other route downloads it.
import { useCallback, useEffect, useImperativeHandle, useReducer, useRef, useState, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { getMarkRange, type Editor } from '@tiptap/core';
import { NodeSelection, Selection } from '@tiptap/pm/state';
import type { ChapterContent } from '@mish/content';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { useNarrowOutline } from '@mish/ui/outline-panel';
import { Notification, LazySection, lazyRetry } from '@mish/ui/notification';
import { bottomInset } from '@mish/ui/save-bar';
import { showToast, SUCCESS_TIMEOUT_MS } from '@mish/ui/toast';
import { useProblemText } from '../../common/problem';
import type { AreaLinkTarget, ContentEditorProps } from '../adapter';
import { creditOf, fromEditorHtml } from './convert';
import { createChapterEditor } from './createEditor';
import { EditorToolbar, type ToolbarMenuItem, type ToolbarTool } from './EditorToolbar';
import { canLinkArea, currentArea } from './extensions';
import type { ConfirmedPicture } from './Dialogs';
import { storeImage, type ImageFailure } from './images';
import {
  addIntro,
  addPart,
  EndLine,
  deletePart,
  hasContent,
  insertBlock,
  insertPicture,
  movePartTo,
  noticeOf,
  openBody,
  openPart,
  partAt,
  partsKey,
  partsOf,
  selectTitle,
  setByPart,
  shownPart,
  underTitle,
  writeEndLine,
  type Part,
  type PartsNotice,
} from './parts';
import { PartsSteps, usePartNames } from './PartsNav';
import { picturesStored, type PastedImagesStorage } from './pastedImages';
import './editor.css';

// The outline of the chapter (PartsList.tsx), in a chunk of its own.
const PartsList = lazyRetry(() => import('./PartsList'));
// The dialogs with the heavy parts (tabs, select, progress) load on the first press (nfr.md editor route).
const LinkDialog = lazyRetry(() => import('./Dialogs').then((m) => ({ default: m.LinkDialog })));
const ImageDialog = lazyRetry(() => import('./Dialogs').then((m) => ({ default: m.ImageDialog })));
const DeletePartDialog = lazyRetry(() => import('./Dialogs').then((m) => ({ default: m.DeletePartDialog })));

/** How long typing may go on before the page hears about the change (Kontrola and the models list re-check). */
const CHANGE_DELAY_MS = 150;

/**
 * `file`: a picture pasted or dropped into the text, which the dialog uploads at once (it still asks for the alt text);
 * `rest`: more pictures of the same paste or drop, each gets its dialog after the one before is inserted (#234).
 */
type Dialog = null | { kind: 'link'; href: string } | { kind: 'image'; editing: boolean; file?: File; rest?: File[] };

export function TiptapEditor({
  initial,
  imageUrls,
  label,
  onChange,
  onPending,
  onAreaLinkRequest,
  onError,
  byPart,
  onByPartChange,
  onPartChange,
  head,
  aside,
  thumbs,
  sideSlot,
  faulty,
  warned,
  ref,
}: ContentEditorProps) {
  const { t } = useTranslation('chapters');
  const problemText = useProblemText();
  /** The teacher's words for a picture that could not be stored. */
  const failureText = (failure: ImageFailure) => {
    switch (failure.text) {
      case 'problem':
        return problemText(failure.error);
      case 'empty':
        return t('editor.image.error.empty');
      case 'type':
        return t('editor.image.error.type');
      case 'tooLarge':
        return t('editor.image.error.tooLarge');
      case 'unreadable':
        return t('editor.image.error.unreadable');
      case 'payload':
        return t('editor.image.error.payload');
      case 'interrupted':
        return t('editor.image.error.interrupted');
    }
  };
  const hostRef = useRef<HTMLDivElement>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  // Re-renders the toolbar after every transaction (its pressed and disabled states read the editor).
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const [dialog, setDialog] = useState<Dialog>(null);
  // Texts of pasted area links that were not kept (garbage attributes, DEVCR-M2-10 MINOR 5): told until dismissed.
  const [droppedLinks, setDroppedLinks] = useState<string[]>([]);
  // Pictures of pasted content that were left out, and pictures that could not be stored: told until dismissed.
  const [droppedImages, setDroppedImages] = useState(0);
  const [imageFailures, setImageFailures] = useState<ImageFailure[]>([]);
  // Not the length of the list above, which the teacher empties.
  const lostPicturesRef = useRef(0);
  // `blob:` URLs the editor shows its uploaded pictures by; revoked with the editor.
  const objectUrlsRef = useRef<string[]>([]);
  // What the last change did to the subchapters (CH-060); a deletion can be taken back from the notice while the
  // document is still the one it left.
  const [notice, setNotice] = useState<
    | Exclude<PartsNotice, null>
    // `at`: how many subchapters stood before it, where the way back is shown.
    | { kind: 'deleted'; name: string; at: number; doc: unknown }
    // `back`: a move just taken back; its place is said and there is nothing to take back.
    | { kind: 'moved'; key: string; doc: unknown; back?: boolean }
    | null
  >(null);
  const [deleting, setDeleting] = useState<{ part: Part; name: string } | null>(null);
  const byPartRef = useRef(byPart);
  const narrow = useNarrowOutline();
  const [outlineOpen, setOutlineOpen] = useState(false);
  // The latest callbacks for the editor's own handlers (created once).
  const callbacksRef = useRef({ onChange, onPending, onAreaLinkRequest, onError });
  // Texts the editor's own handlers show (the language may change after it starts).
  const areaLinkNeedsSelection = t('editor.areaLinkNeedsSelection');
  const partsRefused = t('editor.parts.refused');
  const textsRef = useRef({ areaLinkNeedsSelection, partsRefused });
  const refusedShownAtRef = useRef(Number.NEGATIVE_INFINITY);
  // When the "select text first" hint was last shown (an info toast closes after SUCCESS_TIMEOUT_MS).
  const hintShownAtRef = useRef(Number.NEGATIVE_INFINITY);
  useEffect(() => {
    callbacksRef.current = { onChange, onPending, onAreaLinkRequest, onError };
    textsRef.current = { areaLinkNeedsSelection, partsRefused };
  });
  // What the editor starts from (adapter.ts: read once, when the editor starts).
  const startRef = useRef({
    initial,
    imageUrls,
    label,
    captions: { table: t('editor.caption.table'), quote: t('editor.caption.quote') },
  });
  const pendingRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let instance: Editor | undefined;
    let before: Editor['state'] | undefined;
    // Created on the next task, not in the effect itself: React's StrictMode runs effect, cleanup, effect at once, and
    // the first timer is cleared before it fires, so there is exactly one editor (M2-10 Done; test in the spec).
    const timer = setTimeout(() => {
      try {
        instance = createChapterEditor({
          element: host,
          content: startRef.current.initial,
          ...(startRef.current.imageUrls ? { imageUrls: startRef.current.imageUrls } : {}),
          label: startRef.current.label,
          captionLabels: startRef.current.captions,
          onAreaLinkRequest: (current) => callbacksRef.current.onAreaLinkRequest(current),
          onInvalidAreaLink: (text) => setDroppedLinks((texts) => [...texts, text.trim()]),
          // The shortcut has no disabled look of its own, so it says what the greyed-out menu item shows (#390).
          // One hint while the last is still up: a held or repeated key must not queue the same sentence again.
          onAreaLinkUnavailable: () => {
            const now = Date.now();
            if (now - hintShownAtRef.current < SUCCESS_TIMEOUT_MS) return;
            hintShownAtRef.current = now;
            showToast({ tone: 'info', title: textsRef.current.areaLinkNeedsSelection });
          },
          // A held key is one hint, as above.
          onPartsRefused: () => {
            const now = Date.now();
            if (now - refusedShownAtRef.current < SUCCESS_TIMEOUT_MS) return;
            refusedShownAtRef.current = now;
            showToast({ tone: 'info', title: textsRef.current.partsRefused });
          },
          storeImage: async (blob) => {
            const image = await storeImage(blob);
            const url = URL.createObjectURL(image.blob);
            objectUrlsRef.current.push(url);
            return { image, url };
          },
          onImageFailed: (failure) => {
            lostPicturesRef.current++;
            setImageFailures((all) => [...all, failure]);
          },
          onImagesDropped: (count) => setDroppedImages((n) => n + count),
          // Several files at once: the dialog works on one picture at a time, the others follow it (#234).
          onImageFiles: (files) => setDialog({ kind: 'image', editing: false, file: files[0]!, rest: files.slice(1) }),
          onTransaction: ({ editor: changed, transaction }) => {
            if (before) {
              const next = noticeOf(before, changed.state, transaction);
              if (next) setNotice(next);
              else if (transaction.getMeta(partsKey)) setNotice(null);
            }
            before = changed.state;
            rerender();
          },
          onUpdate: ({ editor: changed }) => {
            if (pendingRef.current) clearTimeout(pendingRef.current);
            callbacksRef.current.onPending?.();
            pendingRef.current = setTimeout(() => {
              pendingRef.current = null;
              callbacksRef.current.onChange(fromEditorHtml(changed.getHTML()));
            }, CHANGE_DELAY_MS);
          },
        });
        if (byPartRef.current) setByPart(instance.view, true);
        before = instance.state;
        setEditor(instance);
      } catch (error) {
        callbacksRef.current.onError(error);
      }
    }, 0);
    return () => {
      clearTimeout(timer);
      if (pendingRef.current) clearTimeout(pendingRef.current);
      instance?.destroy();
      objectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      objectUrlsRef.current = [];
    };
  }, []);

  /** Only a change the page has not heard of yet: reading an untouched document is no edit. */
  const report = (content: () => ChapterContent) => {
    if (!pendingRef.current) return;
    clearTimeout(pendingRef.current);
    pendingRef.current = null;
    callbacksRef.current.onChange(content());
  };

  // A reload or a closed tab: what is waiting goes to the page first, so that its local draft takes it (#756). In the
  // capture phase: the draft writes on the same event.
  useEffect(() => {
    if (!editor) return undefined;
    const leaving = () => {
      // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- the page has to hold the text within this event
      flushSync(() => report(() => fromEditorHtml(editor.getHTML())));
    };
    window.addEventListener('beforeunload', leaving, true);
    window.addEventListener('pagehide', leaving, true);
    return () => {
      window.removeEventListener('beforeunload', leaving, true);
      window.removeEventListener('pagehide', leaving, true);
    };
  }, [editor]);

  useImperativeHandle(
    ref,
    () => ({
      flush: () => {
        if (editor) report(() => fromEditorHtml(editor.getHTML()));
      },
      lostPictures: () => lostPicturesRef.current,
      save: async () => {
        if (!editor) return startRef.current.initial;
        // A picture pasted as a data URL is still on its way to the server: the document is read when it has an id.
        await picturesStored(
          (editor.storage as unknown as Record<string, PastedImagesStorage | undefined>)['pastedImages'],
        );
        const content = fromEditorHtml(editor.getHTML());
        report(() => content);
        return content;
      },
      focusBlock: (blockId, areaLink) => {
        if (!editor) return;
        let target: { pos: number; atom: boolean } | null = null;
        editor.state.doc.forEach((node, offset) => {
          if (target === null && node.attrs['bid'] === blockId) target = { pos: offset, atom: node.isAtom };
        });
        if (target === null) return;
        const { pos, atom } = target as { pos: number; atom: boolean };
        const link = areaLink && !atom ? findAreaLink(editor, pos, areaLink) : null;
        // To another subchapter if need be (CH-060).
        const chain = editor.chain().focus().setMeta(partsKey, { move: true });
        // A table or a list starts with no line of its own: the caret goes to its first one, so a command works there.
        const start = () => Selection.near(editor.state.doc.resolve(pos + 1)).from;
        (atom ? chain.setNodeSelection(pos) : chain.setTextSelection(link ?? start())).scrollIntoView().run();
      },
      showBlock: (blockId) => {
        if (!editor) return;
        const parts = partsOf(editor.state.doc);
        let at = 0;
        editor.state.doc.forEach((node, offset) => {
          if (node.attrs['bid'] === blockId) at = offset;
        });
        if (parts.length > 0) openPart(editor.view, partAt(parts, at));
      },
      showOutline: () => setOutlineOpen(true),
      insertAreaLink: (area) => {
        // Nothing selected and the caret outside a link: setMark would only store a mark for the next typed text.
        if (!editor || !canLinkArea(editor)) return;
        editor
          .chain()
          .focus()
          .extendMarkRange('areaLink')
          .setMark('areaLink', { ...area })
          .run();
      },
    }),
    [editor],
  );

  const host = () => hostRef.current!;
  const outlined = (outline: ReactNode) => (sideSlot ? createPortal(outline, sideSlot) : outline);
  /** What covers the top of the window: the header and the toolbar (editor.css). */
  const covered = () => parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
  /**
   * Switches between the whole chapter and one subchapter, keeping the line under the eyes where it is: the caret's
   * line, or, where the author has scrolled away from the caret, the first one in sight (the caret goes there).
   */
  const switchView = (next: boolean) => {
    if (next === byPart) return;
    if (!editor) return onByPartChange(next);
    const { view } = editor;
    const line = (pos: number) => view.coordsAtPos(pos).top;
    const box = view.dom.getBoundingClientRect();
    const top = Math.max(box.top, covered());
    const bottom = window.innerHeight - bottomInset();
    let anchor: number | null = null;
    let caret: number | null | undefined;
    const { selection, doc } = view.state;
    // The line under a picture or a table stays where it is (CH-060); the block above it keeps its place in sight.
    if (selection instanceof EndLine) anchor = selection.from - (doc.resolve(selection.from).nodeBefore?.nodeSize ?? 0);
    else if (box.bottom > top && box.top < bottom) {
      const { from } = selection;
      if (line(from) >= top - 1 && line(from) < bottom) anchor = from;
      else {
        // In the text, not between two blocks: the same line is measured before and after.
        const at = view.posAtCoords({ left: box.left + box.width / 2, top: top + 8 });
        if (at) anchor = caret = Selection.near(view.state.doc.resolve(at.pos)).from;
      }
    }
    const was = anchor === null ? 0 : line(anchor);
    // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- the line is measured again after the layout changed
    flushSync(() => onByPartChange(next));
    setByPart(view, next, caret ?? undefined);
    if (anchor !== null) window.scrollBy(0, line(anchor) - was);
  };
  /** A subchapter chosen from the list starts in sight. */
  const showTop = () => {
    const above = host().getBoundingClientRect().top - covered();
    if (above < 0) window.scrollBy(0, above - 8);
  };

  // A panel left open in a narrow window is not to come back by itself after a wide one (nor one asked for there).
  if (!narrow && outlineOpen) setOutlineOpen(false);

  const parts = editor ? partsOf(editor.state.doc) : [];
  const current = parts.length > 0 ? shownPart(editor!.state).key : null;
  useEffect(() => {
    if (current !== null) onPartChange(current);
  }, [current, onPartChange]);
  // Another part, and the line with the caret would start under the header and the toolbar (a heading just chosen).
  useEffect(() => {
    if (current === null || !editor) return undefined;
    const frame = requestAnimationFrame(() => {
      const { view } = editor;
      if (!view.hasFocus()) return;
      const hidden = view.coordsAtPos(view.state.selection.from).top - covered();
      if (hidden < 0) window.scrollBy(0, hidden - 8);
    });
    return () => cancelAnimationFrame(frame);
  }, [current, editor]);
  // The button that deleted is gone with its subchapter: the keyboard goes to the way back.
  const noticeRef = useRef<HTMLDivElement>(null);
  const deletedNotice = notice?.kind === 'deleted' ? notice : null;
  useEffect(() => {
    if (!deletedNotice) return undefined;
    // After the dialog has given the focus back.
    let frame = requestAnimationFrame(() => {
      // At the deleted row, or else by the text.
      frame = requestAnimationFrame(() =>
        (document.querySelector('[data-gone] button') ?? noticeRef.current?.querySelector('button'))
          ?.closest('button')
          ?.focus(),
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [deletedNotice]);
  const partNames = usePartNames(parts);
  const { name: partName, title: partTitle } = partNames;
  const open = (part: Part) => {
    openPart(editor!.view, part);
    // byPart is the one of this render: the list is drawn with it.
    if (byPart) showTop();
    // In the whole chapter the subchapter is scrolled to.
    else (editor!.view.nodeDOM(part.from) as HTMLElement | null)?.scrollIntoView?.({ block: 'start' });
  };
  const remove = (part: Part, name: string) => {
    const at = parts.filter((p) => p.key !== '').findIndex((p) => p.key === part.key);
    deletePart(editor!.view, part.key);
    setNotice({ kind: 'deleted', name, at, doc: editor!.state.doc });
  };
  const noticeText = () => {
    // By subchapter, what is not in sight is said; a move and a deletion are said in both ways of editing.
    if (!notice || (!byPart && notice.kind !== 'moved' && notice.kind !== 'deleted')) return null;
    // A move or a deletion is said, as it is offered back, while the text is as it left it.
    if ((notice.kind === 'moved' || notice.kind === 'deleted') && editor?.state.doc !== notice.doc) return null;
    if (notice.kind === 'added') return t('editor.parts.notice.added', { count: notice.count });
    if (notice.kind === 'merged') return t('editor.parts.notice.merged');
    if (notice.kind === 'deleted') return t('editor.parts.notice.deleted', { name: notice.name });
    const part = parts.find((p) => p.key === notice.key);
    if (!part) return null;
    return notice.kind === 'moved'
      ? t('editor.parts.notice.moved', { name: partName(part) })
      : t('editor.parts.notice.opened', { name: part.key === '' ? partName(part) : partTitle(part) });
  };
  const closeDelete = useCallback(() => setDeleting(null), []);

  const run = (command: (chain: ReturnType<Editor['chain']>) => ReturnType<Editor['chain']>) =>
    editor ? command(editor.chain().focus()).run() : false;
  const takeBack =
    (notice?.kind === 'deleted' || (notice?.kind === 'moved' && !notice.back)) && editor?.state.doc === notice.doc
      ? () => {
          run((c) => c.undo());
          if (notice.kind !== 'moved') return;
          // Undo brings back the view from before the move, which may be of another subchapter: the moved one is
          // opened, and its place said. The button is gone, as after a deletion taken back.
          const part = partsOf(editor!.state.doc).find((p) => p.key === notice.key);
          if (part) openPart(editor!.view, part);
          setNotice({ kind: 'moved', key: notice.key, doc: editor!.state.doc, back: true });
        }
      : undefined;
  // A move or a deletion is taken back at its row in the outline, unless that is a panel that is closed.
  const takeBackAtRow = (notice?.kind === 'moved' || notice?.kind === 'deleted') && (!narrow || outlineOpen);
  /** Formatting on the line under a picture or a table (CH-060) makes that line first. */
  const format = (command: (chain: ReturnType<Editor['chain']>) => ReturnType<Editor['chain']>) => {
    if (editor) writeEndLine(editor.view);
    return run(command);
  };
  /** A new block; with the caret in the shown part's heading it goes right under it (CH-060). */
  const insert = (content: Parameters<typeof insertBlock>[2], caret?: number) =>
    run((c) => insertBlock(c, editor!.state, content, caret));
  /** A command that leaves the focus where it is (the block type select: arrow keys step through its options). */
  const apply = (command: (chain: ReturnType<Editor['chain']>) => ReturnType<Editor['chain']>) =>
    editor ? command(editor.chain()).run() : false;
  const active = (name: string, attrs?: Record<string, unknown>) => editor?.isActive(name, attrs) ?? false;
  const blockType = [1, 2, 3, 4].find((level) => active('heading', { level }));
  const selectedImage =
    editor && editor.state.selection instanceof NodeSelection && editor.state.selection.node.type.name === 'image'
      ? editor.state.selection.node
      : null;
  const areaActive = active('areaLink');

  const inTable = active('table');
  const tableCommand = (command: (chain: ReturnType<Editor['chain']>) => ReturnType<Editor['chain']>) => () =>
    run(command);
  /** The icon buttons in the row's order (the last ones move into "Další" first). */
  const tools: ToolbarTool[] = [
    {
      id: 'undo',
      group: 'history',
      icon: 'undo',
      label: t('editor.toolbar.undo'),
      shortcut: 'Mod+Z',
      disabled: !editor?.can().undo(),
      onPress: () => run((c) => c.undo()),
    },
    {
      id: 'redo',
      group: 'history',
      icon: 'redo',
      label: t('editor.toolbar.redo'),
      shortcut: 'Mod+Shift+Z',
      disabled: !editor?.can().redo(),
      onPress: () => run((c) => c.redo()),
    },
    {
      id: 'bold',
      group: 'inline',
      icon: 'bold',
      label: t('editor.toolbar.bold'),
      shortcut: 'Mod+B',
      pressed: active('bold'),
      onPress: () => format((c) => c.toggleBold()),
    },
    {
      id: 'italic',
      group: 'inline',
      icon: 'italic',
      label: t('editor.toolbar.italic'),
      shortcut: 'Mod+I',
      pressed: active('italic'),
      onPress: () => format((c) => c.toggleItalic()),
    },
    {
      id: 'underline',
      group: 'inline',
      icon: 'underline',
      label: t('editor.toolbar.underline'),
      shortcut: 'Mod+U',
      pressed: active('underline'),
      onPress: () => format((c) => c.toggleUnderline()),
    },
    {
      id: 'strike',
      group: 'inline',
      icon: 'strike',
      label: t('editor.toolbar.strike'),
      shortcut: 'Mod+Shift+S',
      pressed: active('strike'),
      onPress: () => format((c) => c.toggleStrike()),
    },
    {
      id: 'code',
      group: 'inline',
      icon: 'code',
      label: t('editor.toolbar.code'),
      shortcut: 'Mod+E',
      pressed: active('code'),
      onPress: () => format((c) => c.toggleCode()),
    },
    {
      id: 'link',
      group: 'inline',
      icon: 'link',
      label: t('editor.toolbar.link'),
      pressed: active('link'),
      onPress: () => setDialog({ kind: 'link', href: String(editor?.getAttributes('link')['href'] ?? '') }),
    },
    {
      id: 'bulletList',
      group: 'lists',
      icon: 'bulletList',
      label: t('editor.toolbar.bulletList'),
      shortcut: 'Mod+Shift+8',
      pressed: active('bulletList'),
      onPress: () => format((c) => c.toggleBulletList()),
    },
    {
      id: 'orderedList',
      group: 'lists',
      icon: 'orderedList',
      label: t('editor.toolbar.orderedList'),
      shortcut: 'Mod+Shift+7',
      pressed: active('orderedList'),
      onPress: () => format((c) => c.toggleOrderedList()),
    },
  ];
  /** "Vložit ▾": what adds a block or a link (the area link needs a selection, or the caret in one). */
  const insertItems: ToolbarMenuItem[] = [
    {
      id: 'table',
      label: t('editor.toolbar.table'),
      disabled: inTable,
      // A table comes with its caption (table.data.caption for screen readers, #49).
      onPress: () =>
        insert([
          { type: 'table', content: [tableRow('tableHeader'), tableRow('tableCell'), tableRow('tableCell')] },
          { type: 'caption', attrs: { kind: 'table' } },
        ]),
    },
    {
      id: 'image',
      label: selectedImage ? t('editor.toolbar.imageEdit') : t('editor.toolbar.image'),
      onPress: () => setDialog({ kind: 'image', editing: selectedImage !== null }),
    },
    {
      id: 'codeBlock',
      label: t('editor.toolbar.codeBlock'),
      pressed: active('codeBlock'),
      onPress: () =>
        editor && underTitle(editor.state) !== null
          ? insert({ type: 'codeBlock' }, 1)
          : format((c) => c.toggleCodeBlock()),
    },
    {
      id: 'quote',
      label: t('editor.toolbar.quote'),
      pressed: active('blockquote'),
      onPress: () =>
        editor && underTitle(editor.state) !== null
          ? insert({ type: 'blockquote', content: [{ type: 'paragraph' }] }, 2)
          : format((c) => c.toggleBlockquote()),
    },
    {
      id: 'areaLink',
      // Greyed out, it says why.
      label: editor && canLinkArea(editor) ? t('editor.toolbar.areaLink') : t('editor.toolbar.areaLinkNeedsText'),
      // extensions.ts binds Mod-Shift-a; the menu shows it (DEVCR-M3-14 NIT 2: it was on the old button only).
      shortcut: 'Mod+Shift+A',
      pressed: areaActive,
      disabled: !editor || !canLinkArea(editor),
      onPress: () => onAreaLinkRequest(currentArea(editor?.getAttributes('areaLink') ?? {})),
    },
    {
      id: 'areaUnlink',
      label: t('editor.toolbar.areaUnlink'),
      hidden: !areaActive,
      onPress: () => run((c) => c.extendMarkRange('areaLink').unsetMark('areaLink')),
    },
  ];
  /** "Úpravy tabulky ▾": only with the caret in a table. */
  const tableItems: ToolbarMenuItem[] = [
    {
      id: 'rowAdd',
      label: t('editor.toolbar.rowAdd'),
      hidden: !inTable,
      onPress: tableCommand((c) => c.addRowAfter()),
    },
    {
      id: 'columnAdd',
      label: t('editor.toolbar.columnAdd'),
      hidden: !inTable,
      onPress: tableCommand((c) => c.addColumnAfter()),
    },
    {
      id: 'rowDelete',
      label: t('editor.toolbar.rowDelete'),
      hidden: !inTable,
      onPress: tableCommand((c) => c.deleteRow()),
    },
    {
      id: 'columnDelete',
      label: t('editor.toolbar.columnDelete'),
      hidden: !inTable,
      onPress: tableCommand((c) => c.deleteColumn()),
    },
    {
      id: 'headerRow',
      label: t('editor.toolbar.headerRow'),
      hidden: !inTable,
      onPress: tableCommand((c) => c.toggleHeaderRow()),
    },
    {
      id: 'tableDelete',
      label: t('editor.toolbar.tableDelete'),
      hidden: !inTable,
      onPress: tableCommand((c) => c.deleteTable()),
    },
  ];
  const blockTypes = [
    { value: 'p', text: t('editor.toolbar.paragraph') },
    { value: '1', text: t('editor.toolbar.heading1') },
    { value: '2', text: t('editor.toolbar.heading2') },
    { value: '3', text: t('editor.toolbar.heading3') },
    { value: '4', text: t('editor.toolbar.heading4') },
  ];
  const setBlockType = (value: string) => {
    if (editor) writeEndLine(editor.view);
    apply((c) => (value === 'p' ? c.setParagraph() : c.setHeading({ level: Number(value) as 1 | 2 | 3 | 4 })));
  };
  const imageCurrent =
    selectedImage && dialog?.kind === 'image' && dialog.editing
      ? {
          alt: String(selectedImage.attrs['alt'] ?? ''),
          caption: String(selectedImage.attrs['caption'] ?? ''),
          credit: creditOf(selectedImage.attrs['credit']),
        }
      : null;
  // With nothing selected a link to a chosen target brings its name as the text (a link needs text to be a link).
  const setLink = (href: string, text?: string) =>
    run((c) =>
      text && editor?.state.selection.empty && !active('link')
        ? c.insertContent({ type: 'text', text, marks: [{ type: 'link', attrs: { href } }] })
        : c.extendMarkRange('link').setLink({ href }),
    );
  const removeLink = () => run((c) => c.extendMarkRange('link').unsetLink());
  const putImage = ({ stored, alt, caption, credit }: ConfirmedPicture) => {
    const attrs = { alt, caption, credit: credit ? JSON.stringify(credit) : null };
    if (stored) objectUrlsRef.current.push(stored.url);
    return stored
      ? run((c) => insertPicture(c, editor!.state, { src: stored.url, imageId: stored.image.imageId, ...attrs }))
      : run((c) => c.updateAttributes('image', attrs));
  };

  return (
    <div className="mish-editor-frame">
      {droppedLinks.length > 0 ? (
        <Notification
          tone="warning"
          live="polite"
          title={t('editor.areaDropped.title', { count: droppedLinks.length })}
          action={
            <Button variant="secondary" onPress={() => setDroppedLinks([])}>
              {t('editor.areaDropped.dismiss')}
            </Button>
          }
        >
          {t('editor.areaDropped.text', { texts: droppedLinks.map((text) => `„${text}“`).join(', ') })}
        </Notification>
      ) : null}
      {droppedImages > 0 ? (
        <Notification
          tone="warning"
          live="polite"
          title={t('editor.imageDropped.title', { count: droppedImages })}
          action={
            <Button variant="secondary" onPress={() => setDroppedImages(0)}>
              {t('editor.imageDropped.dismiss')}
            </Button>
          }
        >
          {t('editor.imageDropped.text')}
        </Notification>
      ) : null}
      {imageFailures.length > 0 ? (
        <Notification
          tone="danger"
          live="polite"
          title={t('editor.imageFailed.title', { count: imageFailures.length })}
          action={
            <Button variant="secondary" onPress={() => setImageFailures([])}>
              {t('editor.imageFailed.dismiss')}
            </Button>
          }
        >
          {[...new Set(imageFailures.map((f) => failureText(f)))].join(' ')}
        </Notification>
      ) : null}
      <div className="mish-parts">
        {editor && sideSlot !== null
          ? outlined(
              <LazySection name={t('editor.parts.list')} fallback={null}>
                <PartsList
                  open={outlineOpen}
                  onOpenChange={setOutlineOpen}
                  byPart={byPart}
                  onByPartChange={switchView}
                  head={head}
                  detail={aside}
                  thumbs={thumbs}
                  moved={
                    notice?.kind === 'moved' && takeBackAtRow
                      ? { key: notice.key, said: noticeText(), undo: takeBack }
                      : undefined
                  }
                  gone={
                    notice?.kind === 'deleted' && takeBackAtRow && takeBack
                      ? { at: notice.at, said: noticeText(), undo: takeBack }
                      : undefined
                  }
                  faulty={faulty}
                  warned={warned}
                  parts={parts}
                  names={partNames}
                  current={current ?? ''}
                  actions={{
                    open,
                    // A phone's keyboard waits for a press in the text.
                    write: (part) => {
                      const { view } = editor;
                      openBody(view, part);
                      const done = new AbortController();
                      view.dom.setAttribute('inputmode', 'none');
                      const restore = () => {
                        done.abort();
                        view.dom.removeAttribute('inputmode');
                      };
                      for (const type of ['pointerdown', 'blur'])
                        view.dom.addEventListener(type, restore, { signal: done.signal });
                      view.focus();
                      const hidden = view.coordsAtPos(view.state.selection.from).top - covered();
                      if (hidden < 0) window.scrollBy(0, hidden - 8);
                    },
                    add: () => {
                      addPart(editor.view);
                      editor.view.focus();
                      showTop();
                    },
                    addIntro: () => {
                      addIntro(editor.view);
                      editor.view.focus();
                    },
                    rename: (part) => {
                      selectTitle(editor.view, part);
                      editor.view.focus();
                      showTop();
                    },
                    move: (part, to) => {
                      movePartTo(editor.view, part.key, to);
                      setNotice({ kind: 'moved', key: part.key, doc: editor.state.doc });
                    },
                    remove: (part) => {
                      if (hasContent(editor.state.doc, part)) setDeleting({ part, name: partName(part) });
                      else remove(part, partName(part));
                    },
                  }}
                />
              </LazySection>,
            )
          : null}
        <div className="mish-parts-main">
          <EditorToolbar
            ready={editor !== null}
            tools={tools}
            blockType={{
              value: blockType ? String(blockType) : blockTypes[0]!.value,
              options: blockTypes,
              onChange: setBlockType,
            }}
            insertItems={insertItems}
            tableItems={tableItems}
          />
          <div ref={noticeRef} className="mish-parts-notice" role="status">
            {noticeText()}
            {takeBack && !takeBackAtRow ? (
              <Button variant="quiet" onPress={takeBack}>
                {t('editor.parts.undo')}
              </Button>
            ) : null}
          </div>
          <div ref={hostRef} className="mish-editor-host" data-editor-ready={editor ? 'true' : 'false'} />
          {byPart && editor ? <PartsSteps parts={parts} current={current ?? ''} onOpen={open} /> : null}
        </div>
      </div>
      {deleting ? (
        <LazySection onClose={closeDelete} fallback={null}>
          <DeletePartDialog
            name={deleting.name}
            onClose={closeDelete}
            onConfirm={() => remove(deleting.part, deleting.name)}
          />
        </LazySection>
      ) : null}
      {/* Only while a dialog is open: closing the message of a failed one takes the message away (#527). */}
      {dialog ? (
        <LazySection onClose={() => setDialog(null)} fallback={null}>
          {dialog.kind === 'link' ? (
            <LinkDialog href={dialog.href} onClose={() => setDialog(null)} onConfirm={setLink} onRemove={removeLink} />
          ) : null}
          {dialog.kind === 'image' ? (
            <ImageDialog
              // A new dialog (and upload) for each picture of a batch.
              key={dialog.file ? `${dialog.file.name}:${dialog.rest?.length ?? 0}` : 'chosen'}
              current={imageCurrent}
              file={dialog.file}
              failureText={failureText}
              // After a confirm the dialog closes itself too: that must not close the next picture's dialog.
              onClose={() => setDialog((open) => (open === dialog ? null : open))}
              onConfirm={(image) => {
                putImage(image);
                // The next picture of the batch; cancelling (onClose without a confirm) leaves the rest.
                const [next, ...rest] = dialog.rest ?? [];
                if (next) setDialog({ kind: 'image', editing: false, file: next, rest });
              }}
            />
          ) : null}
        </LazySection>
      ) : null}
    </div>
  );
}

const tableRow = (cell: 'tableHeader' | 'tableCell') => ({
  type: 'tableRow',
  content: [0, 1, 2].map(() => ({ type: cell, content: [{ type: 'paragraph' }] })),
});

/**
 * The range of the first area link to `link.area` whose text, or the text of a stored part of it, is `link.text`, in
 * the block at `blockPos`.
 */
function findAreaLink(editor: Editor, blockPos: number, link: AreaLinkTarget): { from: number; to: number } | null {
  const type = editor.schema.marks['areaLink'];
  const block = editor.state.doc.nodeAt(blockPos);
  if (!type || !block) return null;
  const { modelId, textureId, areaId } = link.area;
  let found: { from: number; to: number } | null = null;
  block.descendants((node, offset) => {
    if (found || !node.isText) return !found;
    const mark = node.marks.find(
      (m) =>
        m.type === type &&
        m.attrs['modelId'] === modelId &&
        m.attrs['textureId'] === textureId &&
        m.attrs['areaId'] === areaId,
    );
    if (!mark) return false;
    const range = getMarkRange(editor.state.doc.resolve(blockPos + 1 + offset), type, mark.attrs);
    if (range && partTexts(editor, range).includes(link.text)) found = range;
    return false;
  });
  return found;
}

/**
 * The texts (trimmed) Kontrola may name a link by: the whole link, or a stored part of it. A link with other formatting
 * inside is stored in parts (`<mark>svalový </mark><b><mark>úpon</mark></b>`) and each part is its own finding (QA
 * F1), so every run of its text nodes counts; the whole link is selected, and its one fix clears every part.
 */
function partTexts(editor: Editor, range: { from: number; to: number }): string[] {
  const pieces: string[] = [];
  editor.state.doc.nodesBetween(range.from, range.to, (node) => {
    if (node.isText) pieces.push(node.text ?? '');
  });
  const texts: string[] = [];
  for (let start = 0; start < pieces.length; start++) {
    let text = '';
    for (let end = start; end < pieces.length; end++) {
      text += pieces[end];
      texts.push(text.trim());
    }
  }
  return texts;
}
