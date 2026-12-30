// The rich-text editor of a chapter over Tiptap (user decision after the editor spike, SPIKE-editor.md; MIT packages
// only): the adapter of ../adapter.ts. The page sees block JSON only; this module and ./convert.ts are the only ones
// that know Tiptap. Loaded lazily (./index.ts), so no other route downloads it.
import { useEffect, useImperativeHandle, useReducer, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { getMarkRange, type Editor } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import type { ChapterContent } from '@mish/content';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification, LazySection, lazyRetry } from '@mish/ui/notification';
import { showToast, SUCCESS_TIMEOUT_MS } from '@mish/ui/toast';
import { useProblemText } from '../../common/problem';
import type { AreaLinkTarget, ContentEditorProps } from '../adapter';
import { fromEditorHtml } from './convert';
import { createChapterEditor } from './createEditor';
import { EditorToolbar, type ToolbarMenuItem, type ToolbarTool } from './EditorToolbar';
import { canLinkArea, currentArea } from './extensions';
import type { StoredPicture } from './Dialogs';
import { storeImage, type ImageFailure } from './images';
import { picturesStored, type PastedImagesStorage } from './pastedImages';
import './editor.css';

// The dialogs with the heavy parts (tabs, select, progress) load on the first press (nfr.md editor route).
const LinkDialog = lazyRetry(() => import('./Dialogs').then((m) => ({ default: m.LinkDialog })));
const ImageDialog = lazyRetry(() => import('./Dialogs').then((m) => ({ default: m.ImageDialog })));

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
  ref,
}: ContentEditorProps) {
  const { t } = useTranslation('chapters');
  const problemText = useProblemText();
  /** The teacher's words for a picture that could not be stored. */
  const failureText = (failure: ImageFailure) => {
    switch (failure.text) {
      case 'problem':
        return problemText(failure.error);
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
  // The latest callbacks for the editor's own handlers (created once).
  const callbacksRef = useRef({ onChange, onPending, onAreaLinkRequest, onError });
  // Texts the editor's own handlers show (the language may change after it starts).
  const areaLinkNeedsSelection = t('editor.areaLinkNeedsSelection');
  const textsRef = useRef({ areaLinkNeedsSelection });
  // When the "select text first" hint was last shown (an info toast closes after SUCCESS_TIMEOUT_MS).
  const hintShownAtRef = useRef(Number.NEGATIVE_INFINITY);
  useEffect(() => {
    callbacksRef.current = { onChange, onPending, onAreaLinkRequest, onError };
    textsRef.current = { areaLinkNeedsSelection };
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
          onTransaction: () => rerender(),
          onUpdate: ({ editor: changed }) => {
            if (pendingRef.current) clearTimeout(pendingRef.current);
            callbacksRef.current.onPending?.();
            pendingRef.current = setTimeout(() => {
              pendingRef.current = null;
              callbacksRef.current.onChange(fromEditorHtml(changed.getHTML()));
            }, CHANGE_DELAY_MS);
          },
        });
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
        const chain = editor.chain().focus();
        (atom ? chain.setNodeSelection(pos) : chain.setTextSelection(link ?? pos + 1)).scrollIntoView().run();
      },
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

  const run = (command: (chain: ReturnType<Editor['chain']>) => ReturnType<Editor['chain']>) =>
    editor ? command(editor.chain().focus()).run() : false;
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
      onPress: () => run((c) => c.toggleBold()),
    },
    {
      id: 'italic',
      group: 'inline',
      icon: 'italic',
      label: t('editor.toolbar.italic'),
      shortcut: 'Mod+I',
      pressed: active('italic'),
      onPress: () => run((c) => c.toggleItalic()),
    },
    {
      id: 'underline',
      group: 'inline',
      icon: 'underline',
      label: t('editor.toolbar.underline'),
      shortcut: 'Mod+U',
      pressed: active('underline'),
      onPress: () => run((c) => c.toggleUnderline()),
    },
    {
      id: 'strike',
      group: 'inline',
      icon: 'strike',
      label: t('editor.toolbar.strike'),
      shortcut: 'Mod+Shift+S',
      pressed: active('strike'),
      onPress: () => run((c) => c.toggleStrike()),
    },
    {
      id: 'code',
      group: 'inline',
      icon: 'code',
      label: t('editor.toolbar.code'),
      shortcut: 'Mod+E',
      pressed: active('code'),
      onPress: () => run((c) => c.toggleCode()),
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
      onPress: () => run((c) => c.toggleBulletList()),
    },
    {
      id: 'orderedList',
      group: 'lists',
      icon: 'orderedList',
      label: t('editor.toolbar.orderedList'),
      shortcut: 'Mod+Shift+7',
      pressed: active('orderedList'),
      onPress: () => run((c) => c.toggleOrderedList()),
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
        run((c) =>
          c.insertContent([
            { type: 'table', content: [tableRow('tableHeader'), tableRow('tableCell'), tableRow('tableCell')] },
            { type: 'caption', attrs: { kind: 'table' } },
          ]),
        ),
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
      onPress: () => run((c) => c.toggleCodeBlock()),
    },
    {
      id: 'quote',
      label: t('editor.toolbar.quote'),
      pressed: active('blockquote'),
      onPress: () => run((c) => c.toggleBlockquote()),
    },
    {
      id: 'areaLink',
      label: t('editor.toolbar.areaLink'),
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
  const setBlockType = (value: string) =>
    apply((c) => (value === 'p' ? c.setParagraph() : c.setHeading({ level: Number(value) as 1 | 2 | 3 | 4 })));
  const imageCurrent =
    selectedImage && dialog?.kind === 'image' && dialog.editing
      ? { alt: String(selectedImage.attrs['alt'] ?? ''), caption: String(selectedImage.attrs['caption'] ?? '') }
      : null;
  // With nothing selected a link to a chosen target brings its name as the text (a link needs text to be a link).
  const setLink = (href: string, text?: string) =>
    run((c) =>
      text && editor?.state.selection.empty && !active('link')
        ? c.insertContent({ type: 'text', text, marks: [{ type: 'link', attrs: { href } }] })
        : c.extendMarkRange('link').setLink({ href }),
    );
  const removeLink = () => run((c) => c.extendMarkRange('link').unsetLink());
  const putImage = ({ stored, alt, caption }: { stored: StoredPicture | null; alt: string; caption: string }) => {
    if (stored) objectUrlsRef.current.push(stored.url);
    return run((c) =>
      stored
        ? c.insertContent({ type: 'image', attrs: { src: stored.url, imageId: stored.image.imageId, alt, caption } })
        : c.updateAttributes('image', { alt, caption }),
    );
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
      <div ref={hostRef} className="mish-editor-host" data-editor-ready={editor ? 'true' : 'false'} />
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
