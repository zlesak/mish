// The rich-text editor of a chapter over Tiptap (user decision after the editor spike, SPIKE-editor.md; MIT packages
// only): the adapter of ../adapter.ts. The page sees block JSON only; this module and ./convert.ts are the only ones
// that know Tiptap. Loaded lazily (./index.ts), so no other route downloads it.
import { useEffect, useId, useImperativeHandle, useReducer, useRef, useState, type KeyboardEvent } from 'react';
import type { Editor } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import { checkImageDataUrl, IMAGE_TYPES, MAX_IMAGE_BYTES, plainText, safeHref } from '@mish/content';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import { TextField } from '@mish/ui/text-field';
import { LazyDialog } from '../../common/LazyDialog';
import type { ContentEditorProps } from '../adapter';
import { escapeText, fromEditorHtml } from './convert';
import { createChapterEditor } from './createEditor';
import { currentArea } from './extensions';
import './editor.css';

/** How long typing may go on before the page hears about the change (Kontrola and the models list re-check). */
const CHANGE_DELAY_MS = 150;

type Dialog = null | { kind: 'link'; href: string } | { kind: 'image'; editing: boolean };

export function TiptapEditor({ initial, label, onChange, onAreaLinkRequest, onError, ref }: ContentEditorProps) {
  const { t } = useTranslation('chapters');
  const hostRef = useRef<HTMLDivElement>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  // Re-renders the toolbar after every transaction (its pressed and disabled states read the editor).
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const [dialog, setDialog] = useState<Dialog>(null);
  // Texts of pasted area links that were not kept (garbage attributes, DEVCR-M2-10 MINOR 5): told until dismissed.
  const [droppedLinks, setDroppedLinks] = useState<string[]>([]);
  // The toolbar's one Tab stop (APG toolbar: arrow keys move between the items, DEVCR-M2-10 MINOR 4).
  const [activeItem, setActiveItem] = useState('blockType');
  // The latest callbacks for the editor's own handlers (created once).
  const callbacksRef = useRef({ onChange, onAreaLinkRequest, onError });
  useEffect(() => {
    callbacksRef.current = { onChange, onAreaLinkRequest, onError };
  });
  // What the editor starts from (adapter.ts: read once, when the editor starts).
  const startRef = useRef({
    initial,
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
          label: startRef.current.label,
          captionLabels: startRef.current.captions,
          onAreaLinkRequest: (current) => callbacksRef.current.onAreaLinkRequest(current),
          onInvalidAreaLink: (text) => setDroppedLinks((texts) => [...texts, text.trim()]),
          onTransaction: () => rerender(),
          onUpdate: ({ editor: changed }) => {
            if (pendingRef.current) clearTimeout(pendingRef.current);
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
    };
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      save: async () => {
        if (!editor) return startRef.current.initial;
        if (pendingRef.current) {
          clearTimeout(pendingRef.current);
          pendingRef.current = null;
        }
        const content = fromEditorHtml(editor.getHTML());
        callbacksRef.current.onChange(content);
        return content;
      },
      focusBlock: (blockId) => {
        if (!editor) return;
        let target: { pos: number; atom: boolean } | null = null;
        editor.state.doc.forEach((node, offset) => {
          if (target === null && node.attrs['bid'] === blockId) target = { pos: offset, atom: node.isAtom };
        });
        if (target === null) return;
        const { pos, atom } = target as { pos: number; atom: boolean };
        const chain = editor.chain().focus();
        (atom ? chain.setNodeSelection(pos) : chain.setTextSelection(pos + 1)).scrollIntoView().run();
      },
      insertAreaLink: (area) => {
        editor
          ?.chain()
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
  const hasSelection = editor ? !editor.state.selection.empty : false;

  /** The toolbar's buttons in order; `pressed` only for toggles (marks and block kinds), `hidden` for context ones. */
  interface Tool {
    id: string;
    text: string;
    onPress: () => void;
    pressed?: boolean;
    disabled?: boolean;
    hidden?: boolean;
    shortcut?: string;
  }
  const inTable = active('table');
  const tools: Tool[] = [
    { id: 'bold', text: t('editor.toolbar.bold'), pressed: active('bold'), onPress: () => run((c) => c.toggleBold()) },
    {
      id: 'italic',
      text: t('editor.toolbar.italic'),
      pressed: active('italic'),
      onPress: () => run((c) => c.toggleItalic()),
    },
    {
      id: 'underline',
      text: t('editor.toolbar.underline'),
      pressed: active('underline'),
      onPress: () => run((c) => c.toggleUnderline()),
    },
    {
      id: 'strike',
      text: t('editor.toolbar.strike'),
      pressed: active('strike'),
      onPress: () => run((c) => c.toggleStrike()),
    },
    { id: 'code', text: t('editor.toolbar.code'), pressed: active('code'), onPress: () => run((c) => c.toggleCode()) },
    {
      id: 'link',
      text: t('editor.toolbar.link'),
      pressed: active('link'),
      onPress: () => setDialog({ kind: 'link', href: String(editor?.getAttributes('link')['href'] ?? '') }),
    },
    {
      id: 'areaLink',
      text: t('editor.toolbar.areaLink'),
      pressed: areaActive,
      disabled: !hasSelection && !areaActive,
      shortcut: 'Control+Shift+A Meta+Shift+A',
      onPress: () => onAreaLinkRequest(currentArea(editor?.getAttributes('areaLink') ?? {})),
    },
    {
      id: 'areaUnlink',
      text: t('editor.toolbar.areaUnlink'),
      hidden: !areaActive,
      onPress: () => run((c) => c.extendMarkRange('areaLink').unsetMark('areaLink')),
    },
    {
      id: 'bulletList',
      text: t('editor.toolbar.bulletList'),
      pressed: active('bulletList'),
      onPress: () => run((c) => c.toggleBulletList()),
    },
    {
      id: 'orderedList',
      text: t('editor.toolbar.orderedList'),
      pressed: active('orderedList'),
      onPress: () => run((c) => c.toggleOrderedList()),
    },
    {
      id: 'quote',
      text: t('editor.toolbar.quote'),
      pressed: active('blockquote'),
      onPress: () => run((c) => c.toggleBlockquote()),
    },
    {
      id: 'codeBlock',
      text: t('editor.toolbar.codeBlock'),
      pressed: active('codeBlock'),
      onPress: () => run((c) => c.toggleCodeBlock()),
    },
    {
      id: 'table',
      text: t('editor.toolbar.table'),
      hidden: inTable,
      // A table comes with its caption (table.data.caption for screen readers, #49).
      onPress: () =>
        run((c) =>
          c.insertContent([
            { type: 'table', content: [tableRow('tableHeader'), tableRow('tableCell'), tableRow('tableCell')] },
            { type: 'caption', attrs: { kind: 'table' } },
          ]),
        ),
    },
    { id: 'rowAdd', text: t('editor.toolbar.rowAdd'), hidden: !inTable, onPress: () => run((c) => c.addRowAfter()) },
    {
      id: 'columnAdd',
      text: t('editor.toolbar.columnAdd'),
      hidden: !inTable,
      onPress: () => run((c) => c.addColumnAfter()),
    },
    {
      id: 'rowDelete',
      text: t('editor.toolbar.rowDelete'),
      hidden: !inTable,
      onPress: () => run((c) => c.deleteRow()),
    },
    {
      id: 'columnDelete',
      text: t('editor.toolbar.columnDelete'),
      hidden: !inTable,
      onPress: () => run((c) => c.deleteColumn()),
    },
    {
      id: 'headerRow',
      text: t('editor.toolbar.headerRow'),
      hidden: !inTable,
      onPress: () => run((c) => c.toggleHeaderRow()),
    },
    {
      id: 'tableDelete',
      text: t('editor.toolbar.tableDelete'),
      hidden: !inTable,
      onPress: () => run((c) => c.deleteTable()),
    },
    {
      id: 'image',
      text: selectedImage ? t('editor.toolbar.imageEdit') : t('editor.toolbar.image'),
      onPress: () => setDialog({ kind: 'image', editing: selectedImage !== null }),
    },
    {
      id: 'undo',
      text: t('editor.toolbar.undo'),
      disabled: !editor?.can().undo(),
      onPress: () => run((c) => c.undo()),
    },
    {
      id: 'redo',
      text: t('editor.toolbar.redo'),
      disabled: !editor?.can().redo(),
      onPress: () => run((c) => c.redo()),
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
  const setLink = (href: string) => run((c) => c.extendMarkRange('link').setLink({ href }));
  const removeLink = () => run((c) => c.extendMarkRange('link').unsetLink());
  const putImage = ({ src, alt, caption }: { src: string | null; alt: string; caption: string }) =>
    run((c) =>
      src
        ? c.insertContent({ type: 'image', attrs: { src, alt, caption } })
        : c.updateAttributes('image', { alt, caption }),
    );

  const shown = tools.filter((tool) => !tool.hidden);
  const enabledIds = ['blockType', ...shown.filter((tool) => editor && !tool.disabled).map((tool) => tool.id)];
  const tabStop = enabledIds.includes(activeItem) ? activeItem : 'blockType';
  /** Left/Right/Home/End move the focus between the toolbar's items (wrapping); Tab leaves the toolbar. */
  const onToolbarKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-tool-item]')].filter(
      (el) => !(el as HTMLButtonElement).disabled,
    );
    const at = items.findIndex((el) => el === document.activeElement);
    if (at < 0 || items.length === 0) return;
    event.preventDefault();
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : (at + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length;
    items[next]!.focus();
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
      <div
        role="toolbar"
        aria-label={t('editor.toolbar.label')}
        className="mish-editor-toolbar"
        onKeyDown={onToolbarKey}
        onFocus={(event) => {
          const id = (event.target as HTMLElement).dataset['toolItem'];
          if (id) setActiveItem(id);
        }}
      >
        <label className="mish-editor-select">
          <span>{t('editor.toolbar.blockType')}</span>
          <select
            data-tool-item="blockType"
            tabIndex={tabStop === 'blockType' ? 0 : -1}
            value={blockType ? String(blockType) : blockTypes[0]!.value}
            disabled={!editor}
            onChange={(event) => setBlockType(event.currentTarget.value)}
          >
            {blockTypes.map((type) => (
              <option key={type.value} value={type.value}>
                {type.text}
              </option>
            ))}
          </select>
        </label>
        {shown.map((tool) => (
          <Button
            key={tool.id}
            variant="quiet"
            data-tool-item={tool.id}
            excludeFromTabOrder={tool.id !== tabStop}
            {...(tool.pressed === undefined ? {} : { 'aria-pressed': tool.pressed })}
            {...(tool.shortcut ? { 'aria-keyshortcuts': tool.shortcut } : {})}
            isDisabled={!editor || tool.disabled === true}
            onPress={tool.onPress}
          >
            {tool.text}
          </Button>
        ))}
      </div>
      <div ref={hostRef} className="mish-editor-host" data-editor-ready={editor ? 'true' : 'false'} />
      {dialog?.kind === 'link' ? (
        <LinkDialog href={dialog.href} onClose={() => setDialog(null)} onConfirm={setLink} onRemove={removeLink} />
      ) : null}
      {dialog?.kind === 'image' ? (
        <ImageDialog current={imageCurrent} onClose={() => setDialog(null)} onConfirm={putImage} />
      ) : null}
    </div>
  );
}

const tableRow = (cell: 'tableHeader' | 'tableCell') => ({
  type: 'tableRow',
  content: [0, 1, 2].map(() => ({ type: cell, content: [{ type: 'paragraph' }] })),
});

/** "Odkaz": the URL is checked like the server's whitelist (http, https, mailto, relative; R33, no link preview). */
function LinkDialog({
  href,
  onClose,
  onConfirm,
  onRemove,
}: {
  href: string;
  onClose: () => void;
  onConfirm: (href: string) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation('chapters');
  const [value, setValue] = useState(href);
  const [touched, setTouched] = useState(false);
  const valid = safeHref(value) !== null;
  return (
    <LazyDialog
      isOpen
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={t('editor.link.title')}
      closeLabel={t('editor.link.close')}
      actions={(close) => (
        <>
          {href ? (
            <Button variant="quiet" onPress={() => (onRemove(), close())}>
              {t('editor.link.remove')}
            </Button>
          ) : null}
          <Button variant="secondary" onPress={close}>
            {t('editor.link.cancel')}
          </Button>
          <Button
            onPress={() => {
              setTouched(true);
              if (!valid) return;
              onConfirm(value.trim());
              close();
            }}
          >
            {t('editor.link.confirm')}
          </Button>
        </>
      )}
    >
      <TextField
        label={t('editor.link.url')}
        description={t('editor.link.hint')}
        value={value}
        onChange={setValue}
        onBlur={() => setTouched(true)}
        autoFocus
        isRequired
        {...(touched && !valid ? { isInvalid: true, errorMessage: t('editor.link.invalid') } : {})}
      />
    </LazyDialog>
  );
}

/** "Obrázek" (R33): a PNG, JPEG or WebP up to 2 MiB kept in the document, with a required text for screen readers. */
function ImageDialog({
  current,
  onClose,
  onConfirm,
}: {
  current: { alt: string; caption: string } | null;
  onClose: () => void;
  onConfirm: (image: { src: string | null; alt: string; caption: string }) => void;
}) {
  const { t } = useTranslation('chapters');
  const fileId = useId();
  const [src, setSrc] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [alt, setAlt] = useState(current?.alt ?? '');
  // The caption is edited as plain text (its inline formatting, if any, is not editable here).
  const [caption, setCaption] = useState(() => plainText(current?.caption ?? ''));
  const [touched, setTouched] = useState(false);
  const altMissing = alt.trim() === '';
  const ready = !altMissing && (current !== null || src !== null);

  const read = (file: File | undefined) => {
    setSrc(null);
    setFileError(null);
    if (!file) return;
    if (!(IMAGE_TYPES as readonly string[]).includes(file.type)) return setFileError(t('editor.image.type'));
    if (file.size > MAX_IMAGE_BYTES) return setFileError(t('editor.image.tooLarge'));
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result ?? '');
      // The same check as the schema: the bytes must be the image the type says (magic bytes, size).
      if (checkImageDataUrl(url) === null) setSrc(url);
      else setFileError(t('editor.image.type'));
    };
    reader.readAsDataURL(file);
  };

  return (
    <LazyDialog
      isOpen
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={current ? t('editor.image.editTitle') : t('editor.image.title')}
      closeLabel={t('editor.image.close')}
      actions={(close) => (
        <>
          <Button variant="secondary" onPress={close}>
            {t('editor.image.cancel')}
          </Button>
          <Button
            onPress={() => {
              setTouched(true);
              if (!ready) return;
              onConfirm({ src: current ? null : src, alt: alt.trim(), caption: escapeText(caption.trim()) });
              close();
            }}
          >
            {current ? t('editor.image.save') : t('editor.image.insert')}
          </Button>
        </>
      )}
    >
      <div className="mish-editor-dialog">
        {current ? null : (
          <div className="mish-editor-file">
            <label htmlFor={fileId}>{t('editor.image.file')}</label>
            <input
              id={fileId}
              type="file"
              accept={IMAGE_TYPES.join(',')}
              aria-describedby={`${fileId}-hint`}
              onChange={(event) => read(event.currentTarget.files?.[0])}
            />
            <span id={`${fileId}-hint`}>{t('editor.image.fileHint')}</span>
            {fileError ? <span role="alert">{fileError}</span> : null}
          </div>
        )}
        <TextField
          label={t('editor.image.alt')}
          description={t('editor.image.altHint')}
          value={alt}
          onChange={setAlt}
          onBlur={() => setTouched(true)}
          isRequired
          maxLength={1000}
          {...(touched && altMissing ? { isInvalid: true, errorMessage: t('editor.image.altMissing') } : {})}
        />
        <TextField label={t('editor.image.caption')} value={caption} onChange={setCaption} />
      </div>
    </LazyDialog>
  );
}
