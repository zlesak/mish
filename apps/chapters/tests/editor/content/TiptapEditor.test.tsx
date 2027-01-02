// @vitest-environment jsdom
// The Tiptap adapter (adapter.ts) in a DOM: one editor under StrictMode, the toolbar's R33 tools, the link URL check,
// the image with a required alt, the area link (shortcut and insert), focusBlock and the change notifications.
// Selections are set through the editor Tiptap hangs on its DOM node (`.ProseMirror.editor`): jsdom has no layout to
// drag a selection with.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRef, StrictMode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Editor } from '@tiptap/core';
import { ApiError, UploadInterruptedError } from '@mish/api-client';
import type { ChapterContent } from '@mish/content';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { loadI18n } from '../../render';
import type { ContentEditorHandle, ContentEditorProps } from '../../../src/editor/adapter';
import { showToast, SUCCESS_TIMEOUT_MS } from '@mish/ui/toast';
import { ImageProblem } from '../../../src/editor/content/images';

// The pictures: shrinking and the upload are images.test.ts's business; here the editor's use of them is.
const store = vi.hoisted(() => ({ storeImage: vi.fn() }));
vi.mock('../../../src/editor/content/images', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/editor/content/images')>()),
  storeImage: store.storeImage,
}));
// The link dialog's lists (the pages' own listings).
const lists = vi.hoisted(() => ({ chapters: vi.fn(), models: vi.fn(), quizzes: vi.fn() }));
vi.mock('@mish/api-client/chapters', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/api-client/chapters')>()),
  listChapters: lists.chapters,
}));
vi.mock('@mish/api-client/models', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/api-client/models')>()),
  listModels: lists.models,
}));
vi.mock('@mish/api-client/quizzes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/api-client/quizzes')>()),
  listQuizzes: lists.quizzes,
}));

// The hint the area link shortcut gives without a selection (#390).
vi.mock('@mish/ui/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/ui/toast')>()),
  showToast: vi.fn(),
}));

const created = vi.fn();
vi.mock('../../../src/editor/content/createEditor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/editor/content/createEditor')>();
  return {
    createChapterEditor: (options: Parameters<typeof actual.createChapterEditor>[0]) => {
      created();
      return actual.createChapterEditor(options);
    },
  };
});
const { TiptapEditor } = await import('../../../src/editor/content/TiptapEditor');
// The dialogs are their own chunk (loaded on the first press): preloaded, so a loaded runner does not stretch findBy.
await import('../../../src/editor/content/Dialogs');
// The toolbar menus load their code on the first press (the editor route's first-load budget): preload the chunk, so a
// loaded runner does not stretch the first findBy past its timeout (CONTEXT lesson).
await import('@mish/ui/menu');

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`chapters:${key}`, options);
beforeAll(async () => {
  i18n = await loadI18n();
  // jsdom has no layout: ProseMirror's scrollIntoView asks for rectangles.
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () =>
    ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
  document.elementFromPoint = () => null;
  // jsdom has no object URLs.
  URL.createObjectURL = () => 'blob:https://app/uploaded';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  cleanup();
  created.mockClear();
  vi.mocked(showToast).mockClear();
});

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const doc: ChapterContent = {
  blocks: [
    { id: 's1', type: 'header', data: { text: 'Hlavice', level: 1 } },
    { id: 'p1', type: 'paragraph', data: { text: 'Velký chocholík leží laterálně.' } },
  ],
};

function mount(props: Partial<ContentEditorProps> = {}, strict = false) {
  const ref = createRef<ContentEditorHandle>();
  const onChange = vi.fn();
  const onAreaLinkRequest = vi.fn();
  const onError = vi.fn();
  const element = (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TiptapEditor
          ref={ref}
          initial={doc}
          label="Obsah kapitoly"
          onChange={onChange}
          onAreaLinkRequest={onAreaLinkRequest}
          onError={onError}
          byPart={false}
          onByPartChange={() => undefined}
          onPartChange={() => undefined}
          {...props}
        />
      </QueryClientProvider>
    </I18nextProvider>
  );
  render(strict ? <StrictMode>{element}</StrictMode> : element);
  return { ref, onChange, onAreaLinkRequest, onError };
}

const ready = () => waitFor(() => expect(document.querySelector('[data-editor-ready="true"]')).not.toBeNull());
/** A menu item's text without its shortcut "(Ctrl+…)" (M3-14 NIT 2: the area link shows it in its label). */
const menuItemName = (el: Element) => (el.textContent ?? '').replace(/ \(Ctrl\+[^)]*\)$/, '');
const tiptap = () => (document.querySelector('.ProseMirror') as HTMLElement & { editor: Editor }).editor;
/** Selects `text` inside the document (first occurrence). */
function select(text: string) {
  const editor = tiptap();
  let from = -1;
  editor.state.doc.descendants((node, pos) => {
    if (from < 0 && node.isText && node.text!.includes(text)) from = pos + node.text!.indexOf(text);
  });
  act(() => {
    editor.commands.setTextSelection({ from, to: from + text.length });
  });
}
/**
 * Presses Ctrl+Shift+A in the editor (Mod = Cmd on macOS, Ctrl elsewhere; jsdom is not a Mac). Returns false when the
 * editor took the key (default prevented).
 */
function pressAreaShortcut() {
  let notPrevented = true;
  act(() => {
    notPrevented = tiptap().view.dom.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'A',
        code: 'KeyA',
        // eslint-disable-next-line @typescript-eslint/no-deprecated -- the editor's keymap reads it, as from a real key
        keyCode: 65,
        shiftKey: true,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  return notPrevented;
}
// While a menu is open React Aria hides everything outside it (aria-hidden): `hidden` keeps the row reachable then.
const tool = (name: string) =>
  within(screen.getByRole('toolbar', { hidden: true })).getByRole('button', { name, hidden: true });
/** Tiptap's focus command moves the focus on a later animation frame; a menu opened before that loses its focus. */
const frames = async () => {
  for (let i = 0; i < 2; i++) await act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
};
/** Waits until no menu is open (React Aria closes and returns the focus on a later frame), then opens one. */
async function openMenu(u: ReturnType<typeof userEvent.setup>, menu: string) {
  await frames();
  await waitFor(() => expect(screen.queryByRole('menu', { hidden: true })).toBeNull(), { timeout: 5000 });
  await u.click(tool(menu));
  return screen.findByRole('menu', { hidden: true }, { timeout: 5000 });
}
/** Closes an open menu by pressing outside it (jsdom keeps the focus where it was, so Escape would not reach it). */
const closeMenu = (u: ReturnType<typeof userEvent.setup>) => u.click(document.body);
/** Opens a toolbar menu ("Vložit", "Úpravy tabulky", "Další") and chooses an item (its name may end in "(zapnuto)"). */
async function choose(u: ReturnType<typeof userEvent.setup>, menu: string, item: string) {
  await openMenu(u, menu);
  await u.click(await screen.findByRole('menuitem', { hidden: true, name: new RegExp(`^${item}`) }));
}

describe('Tiptap adapter', () => {
  it('#631: reading an untouched document reports no change', async () => {
    const { ref, onChange } = mount();
    await waitFor(() => expect(ref.current).not.toBeNull());
    await screen.findByRole('textbox');
    await act(async () => void (await ref.current!.save()));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('StrictMode starts exactly one editor, labelled as a multi-line text box, without a runtime <style>', async () => {
    mount({}, true);
    await ready();
    expect(created).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll('.ProseMirror')).toHaveLength(1);
    const box = screen.getByRole('textbox', { name: 'Obsah kapitoly' });
    expect(box.getAttribute('aria-multiline')).toBe('true');
    // injectCSS: false (the strict CSP refuses inline <style>).
    expect(document.querySelectorAll('style')).toHaveLength(0);
    // The page has one h1: content headings are role="heading" one level down (H1 of the chapter → level 2).
    expect(document.querySelectorAll('.ProseMirror h1, .ProseMirror h2, .ProseMirror h3')).toHaveLength(0);
    expect(screen.getByRole('heading', { level: 2, name: 'Hlavice' })).toBeTruthy();
  });

  it('bold from the toolbar, saved as block JSON with ids', async () => {
    const { ref } = mount();
    await ready();
    select('chocholík');
    await userEvent.setup().click(tool(t('editor.toolbar.bold')));
    const saved = await ref.current!.save();
    expect(saved.blocks.map((b) => b.id)).toEqual(['s1', 'p1']);
    expect(saved.blocks[1]).toMatchObject({ data: { text: 'Velký <b>chocholík</b> leží laterálně.' } });
    expect(tool(t('editor.toolbar.bold')).getAttribute('aria-pressed')).toBe('true');
  });

  it('the block type select turns a paragraph into a level-1 heading (a new subchapter)', async () => {
    const { ref } = mount();
    await ready();
    act(() => ref.current!.focusBlock('p1'));
    await userEvent.setup().selectOptions(screen.getByLabelText(t('editor.toolbar.blockType')), '1');
    const saved = await ref.current!.save();
    expect(saved.blocks[1]).toMatchObject({ id: 'p1', type: 'header', data: { level: 1 } });
  });

  it('a link takes only http(s), mailto and relative URLs (R33: no javascript:, no //host)', async () => {
    const { ref } = mount();
    await ready();
    select('laterálně');
    const u = userEvent.setup();
    await u.click(tool(t('editor.toolbar.link')));
    const dialog = await screen.findByRole('dialog', { name: t('editor.link.title') });
    const url = within(dialog).getByRole('textbox', { name: new RegExp(t('editor.link.url')) });
    await u.type(url, 'javascript:alert(1)');
    await u.click(within(dialog).getByRole('button', { name: t('editor.link.confirm') }));
    expect(within(dialog).getByText(t('editor.link.invalid'))).toBeTruthy();
    // No scheme, but another server (#373).
    await u.clear(url);
    await u.type(url, '//evil.example');
    await u.click(within(dialog).getByRole('button', { name: t('editor.link.confirm') }));
    expect(within(dialog).getByText(t('editor.link.invalid'))).toBeTruthy();
    await u.clear(url);
    await u.type(url, 'https://example.org/x');
    await u.click(within(dialog).getByRole('button', { name: t('editor.link.confirm') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((await ref.current!.save()).blocks[1]).toMatchObject({
      data: { text: 'Velký chocholík leží <a href="https://example.org/x">laterálně</a>.' },
    });
  });

  it('the area link: Ctrl/Cmd+Shift+A asks the page, insertAreaLink marks the selection', async () => {
    const { ref, onAreaLinkRequest } = mount();
    await ready();
    select('chocholík');
    pressAreaShortcut();
    // Mod = Cmd on macOS, Ctrl elsewhere (jsdom is not a Mac).
    await waitFor(() => expect(onAreaLinkRequest).toHaveBeenCalledWith(null));
    act(() => ref.current!.insertAreaLink({ modelId: 'femur', textureId: 'mask', areaId: 'a-choch' }));
    expect((await ref.current!.save()).blocks[1]).toMatchObject({
      data: {
        text: 'Velký <mark class="texture-link" data-model-id="femur" data-texture-id="mask" data-area-id="a-choch">chocholík</mark> leží laterálně.',
      },
    });
    // The caret inside the link: "Vložit" shows it on and offers to remove it; asking again sends the link.
    select('chocholík');
    const u = userEvent.setup();
    await openMenu(u, t('editor.toolbar.insert'));
    expect(
      screen.getByRole('menuitem', {
        hidden: true,
        name: `${t('editor.toolbar.areaLink')} (${t('editor.toolbar.on')}) (Ctrl+Shift+A)`,
      }),
    ).toBeTruthy();
    expect(screen.getByRole('menuitem', { hidden: true, name: t('editor.toolbar.areaUnlink') })).toBeTruthy();
    await closeMenu(u);
    await choose(u, t('editor.toolbar.insert'), t('editor.toolbar.areaLink'));
    expect(onAreaLinkRequest).toHaveBeenLastCalledWith({ modelId: 'femur', textureId: 'mask', areaId: 'a-choch' });
  });

  describe('the area link needs a selection or the caret in a link, as the menu item (#390)', () => {
    const area = { modelId: 'femur', textureId: 'mask', areaId: 'a-choch' };
    /** Types `text` the way the keyboard does: the stored marks of the caret go onto it. */
    const typeText = (text: string) =>
      act(() => {
        const editor = tiptap();
        editor.view.dispatch(editor.state.tr.insertText(text));
      });

    it('Ctrl/Cmd+Shift+A with the caret outside a link and nothing selected does not open the dialog, it says why', async () => {
      const { ref, onAreaLinkRequest } = mount();
      await ready();
      // Where "Kontrola" → "Přejít" leaves the caret: the start of the paragraph.
      act(() => ref.current!.focusBlock('p1'));
      const before = tiptap().state.doc.toJSON();
      const notPrevented = pressAreaShortcut();
      expect(onAreaLinkRequest).not.toHaveBeenCalled();
      expect(showToast).toHaveBeenCalledTimes(1);
      expect(showToast).toHaveBeenCalledWith({ tone: 'info', title: t('editor.areaLinkNeedsSelection') });
      // The shortcut is the editor's: the browser's own Ctrl+Shift+A does not run either.
      expect(notPrevented).toBe(false);
      expect(tiptap().state.doc.toJSON()).toEqual(before);
      expect(tiptap().state.storedMarks ?? []).toEqual([]);
    });

    it('pressed again while the hint is still shown, no second hint queues up (DEVCR MINOR 1)', async () => {
      const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
      try {
        const { ref, onAreaLinkRequest } = mount();
        await ready();
        act(() => ref.current!.focusBlock('p1'));
        // Held down: the key repeats.
        for (let i = 0; i < 5; i++) pressAreaShortcut();
        expect(showToast).toHaveBeenCalledTimes(1);
        now.mockReturnValue(1_000_000 + SUCCESS_TIMEOUT_MS - 1);
        pressAreaShortcut();
        expect(showToast).toHaveBeenCalledTimes(1);
        // The hint has closed by now: the next press says it again.
        now.mockReturnValue(1_000_000 + SUCCESS_TIMEOUT_MS);
        pressAreaShortcut();
        expect(showToast).toHaveBeenCalledTimes(2);
        expect(onAreaLinkRequest).not.toHaveBeenCalled();
      } finally {
        now.mockRestore();
      }
    });

    it('insertAreaLink with nothing selected outside a link changes nothing and the next typed text is no link', async () => {
      const { ref } = mount();
      await ready();
      act(() => ref.current!.focusBlock('p1'));
      act(() => ref.current!.insertAreaLink(area));
      expect(tiptap().state.storedMarks ?? []).toEqual([]);
      typeText('Xy');
      const saved = (await ref.current!.save()).blocks[1];
      expect(saved).toMatchObject({ data: { text: 'XyVelký chocholík leží laterálně.' } });
      expect(JSON.stringify(saved)).not.toContain('texture-link');
    });

    it('the caret in an existing link (nothing selected): the shortcut asks with that link and the choice changes it', async () => {
      const { ref, onAreaLinkRequest } = mount({
        initial: {
          blocks: [
            {
              id: 'p1',
              type: 'paragraph',
              data: {
                text: 'Velký <mark class="texture-link" data-model-id="femur" data-texture-id="mask" data-area-id="a-choch">chocholík</mark> leží.',
              },
            },
          ],
        },
      });
      await ready();
      select('choch');
      act(() => {
        const editor = tiptap();
        editor.commands.setTextSelection(editor.state.selection.to);
      });
      expect(tiptap().state.selection.empty).toBe(true);
      pressAreaShortcut();
      await waitFor(() => expect(onAreaLinkRequest).toHaveBeenCalledWith(area));
      expect(showToast).not.toHaveBeenCalled();
      act(() => ref.current!.insertAreaLink({ ...area, areaId: 'a-hlava' }));
      expect((await ref.current!.save()).blocks[0]).toMatchObject({
        data: {
          text: 'Velký <mark class="texture-link" data-model-id="femur" data-texture-id="mask" data-area-id="a-hlava">chocholík</mark> leží.',
        },
      });
    });
  });

  describe('focusBlock with a broken area link of a Kontrola finding selects that link, so the shortcut fixes it (#390, CH-039)', () => {
    const link = (areaId: string, text: string) =>
      `<mark class="texture-link" data-model-id="femur" data-texture-id="mask" data-area-id="${areaId}">${text}</mark>`;
    const ref_ = (areaId: string) => ({ modelId: 'femur', textureId: 'mask', areaId });
    const selected = () => {
      const { from, to } = tiptap().state.selection;
      return { from, to, text: tiptap().state.doc.textBetween(from, to) };
    };
    const texts = async (ref: ReturnType<typeof mount>['ref']) =>
      (await ref.current!.save()).blocks.map((b) => (b.data as { text: string }).text);

    it('the link with that text and area in that block; another area or text leaves only the caret at its start', async () => {
      const { ref, onAreaLinkRequest } = mount({
        initial: {
          blocks: [
            { id: 'p0', type: 'paragraph', data: { text: `Jinde ${link('a-gone', 'chocholík')}.` } },
            {
              id: 'p1',
              type: 'paragraph',
              data: { text: `${link('a-hlava', 'Hlavice')} a <b>velký</b> ${link('a-gone', 'chocholík')}.` },
            },
          ],
        },
      });
      await ready();
      const p1Start = tiptap().state.doc.child(0).nodeSize + 1;
      // Another area, or no such text: only the caret at the start of the block, as before.
      act(() => ref.current!.focusBlock('p1', { text: 'chocholík', area: { ...ref_('a-gone'), modelId: 'tibia' } }));
      expect(selected()).toMatchObject({ from: p1Start, to: p1Start });
      act(() => ref.current!.focusBlock('p1', { text: 'Hlavice', area: ref_('a-gone') }));
      expect(selected()).toMatchObject({ from: p1Start, to: p1Start });
      // The finding's link: the one in its block (the same text elsewhere is another finding).
      act(() => ref.current!.focusBlock('p1', { text: 'chocholík', area: ref_('a-gone') }));
      expect(selected().text).toBe('chocholík');
      expect(selected().from).toBeGreaterThan(p1Start);
      pressAreaShortcut();
      await waitFor(() => expect(onAreaLinkRequest).toHaveBeenCalledWith(ref_('a-gone')));
      act(() => ref.current!.insertAreaLink(ref_('a-choch')));
      expect(await texts(ref)).toEqual([
        `Jinde ${link('a-gone', 'chocholík')}.`,
        `${link('a-hlava', 'Hlavice')} a <b>velký</b> ${link('a-choch', 'chocholík')}.`,
      ]);
    });

    it('a valid link with the same text before the broken one in the block is not selected (DEVCR MAJOR 1)', async () => {
      const { ref, onAreaLinkRequest } = mount({
        initial: {
          blocks: [
            {
              id: 'p1',
              type: 'paragraph',
              data: { text: `${link('a-ok', 'chocholík')} a ${link('a-gone', 'chocholík')}.` },
            },
          ],
        },
      });
      await ready();
      act(() => ref.current!.focusBlock('p1', { text: 'chocholík', area: ref_('a-gone') }));
      expect(selected()).toMatchObject({ text: 'chocholík', from: 13 });
      pressAreaShortcut();
      await waitFor(() => expect(onAreaLinkRequest).toHaveBeenCalledWith(ref_('a-gone')));
    });

    it('a link with the same area id on another texture, first in the block, is not selected (DEVCR R2-1)', async () => {
      const other = `<mark class="texture-link" data-model-id="femur" data-texture-id="bones" data-area-id="a-gone">chocholík</mark>`;
      const { ref, onAreaLinkRequest } = mount({
        initial: {
          blocks: [{ id: 'p1', type: 'paragraph', data: { text: `${other} a ${link('a-gone', 'chocholík')}.` } }],
        },
      });
      await ready();
      act(() => ref.current!.focusBlock('p1', { text: 'chocholík', area: ref_('a-gone') }));
      expect(selected()).toMatchObject({ text: 'chocholík', from: 13 });
      pressAreaShortcut();
      await waitFor(() => expect(onAreaLinkRequest).toHaveBeenCalledWith(ref_('a-gone')));
    });

    it('a link with bold inside, stored in parts after an edit: "Přejít" on either part selects the whole link (QA F1)', async () => {
      const { ref, onAreaLinkRequest } = mount({
        initial: {
          blocks: [{ id: 'p1', type: 'paragraph', data: { text: `Viz ${link('a-gone', 'svalový <b>úpon</b>')}.` } }],
        },
      });
      await ready();
      // Before an edit Kontrola names the link whole.
      act(() => ref.current!.focusBlock('p1', { text: 'svalový úpon', area: ref_('a-gone') }));
      expect(selected().text).toBe('svalový úpon');
      // Any edit: the editor stores the link as two marks, so Kontrola names "svalový" and "úpon" apart.
      act(() => {
        const editor = tiptap();
        editor.view.dispatch(editor.state.tr.insertText('Tady. ', 1));
      });
      const split = (areaId: string) => `Tady. Viz ${link(areaId, 'svalový ')}<b>${link(areaId, 'úpon')}</b>.`;
      expect(await texts(ref)).toEqual([split('a-gone')]);
      for (const text of ['úpon', 'svalový']) {
        act(() => ref.current!.focusBlock('p1', { text, area: ref_('a-gone') }));
        expect(selected().text).toBe('svalový úpon');
      }
      pressAreaShortcut();
      await waitFor(() => expect(onAreaLinkRequest).toHaveBeenCalledWith(ref_('a-gone')));
      // One fix clears both parts (both findings).
      act(() => ref.current!.insertAreaLink(ref_('a-choch')));
      expect(await texts(ref)).toEqual([split('a-choch')]);
    });

    it('two broken links with the same text in one block: fixed one after the other (DEVCR MAJOR 1)', async () => {
      const { ref } = mount({
        initial: {
          blocks: [
            {
              id: 'p1',
              type: 'paragraph',
              data: { text: `${link('a-gone', 'chocholík')} a ${link('a-gone', 'chocholík')}.` },
            },
          ],
        },
      });
      await ready();
      act(() => ref.current!.focusBlock('p1', { text: 'chocholík', area: ref_('a-gone') }));
      expect(selected()).toMatchObject({ text: 'chocholík', from: 1 });
      act(() => ref.current!.insertAreaLink(ref_('a-choch')));
      // The fixed one no longer matches: "Přejít" on the remaining finding reaches the second.
      act(() => ref.current!.focusBlock('p1', { text: 'chocholík', area: ref_('a-gone') }));
      expect(selected()).toMatchObject({ text: 'chocholík', from: 13 });
      act(() => ref.current!.insertAreaLink(ref_('a-choch')));
      expect(await texts(ref)).toEqual([`${link('a-choch', 'chocholík')} a ${link('a-choch', 'chocholík')}.`]);
    });
  });

  describe('pictures (R58, CH-033)', () => {
    const IMAGE_ID = '665f1c2ab4a3e21f9c0d1e7a';
    const stored = (imageId = IMAGE_ID) => ({
      imageId,
      contentType: 'image/png',
      width: 1,
      height: 1,
      bytes: 8,
      blob: new Blob([new Uint8Array(8)], { type: 'image/png' }),
    });
    const png = (name = 'r.png') =>
      new File([Uint8Array.from(atob(PNG.split(',')[1]!), (c) => c.charCodeAt(0))], name, { type: 'image/png' });
    async function openImageDialog(u: ReturnType<typeof userEvent.setup>) {
      await choose(u, t('editor.toolbar.insert'), t('editor.toolbar.image'));
      return screen.findByRole('dialog', { name: t('editor.image.title') });
    }
    const insertButton = (dialog: HTMLElement) =>
      within(dialog).getByRole('button', { name: t('editor.image.insert') });
    const altField = (dialog: HTMLElement) =>
      within(dialog).getByRole('textbox', { name: new RegExp(t('editor.image.alt')) });

    it('CH-033: a chosen file is shrunk and uploaded with progress, needs its alt text, and is saved as an id (#49)', async () => {
      let report!: (percent: number) => void;
      let finish!: (value: ReturnType<typeof stored>) => void;
      store.storeImage.mockImplementation(
        (_file: File, options: { onProgress: (percent: number) => void }) =>
          new Promise((resolve) => {
            report = options.onProgress;
            finish = resolve;
          }),
      );
      const { ref } = mount();
      await ready();
      act(() => ref.current!.focusBlock('p1'));
      const u = userEvent.setup();
      const dialog = await openImageDialog(u);
      const file = png();
      await u.upload(within(dialog).getByLabelText(t('editor.image.file')), file);
      expect(store.storeImage.mock.calls[0]![0]).toBe(file);
      act(() => report(40));
      expect(within(dialog).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('40');
      // Still uploading: inserting says why it waits.
      await u.click(insertButton(dialog));
      expect(within(dialog).getByText(t('editor.image.stillUploading'))).toBeTruthy();
      await act(async () => finish(stored()));
      expect(await within(dialog).findByText(t('editor.image.done', { name: 'r.png' }))).toBeTruthy();
      // The alt text is required.
      await u.click(insertButton(dialog));
      expect(within(dialog).getByText(t('editor.image.altMissing'))).toBeTruthy();
      expect(screen.getByRole('dialog')).toBeTruthy();
      await u.type(altField(dialog), 'Řez <mozkem>');
      await u.click(insertButton(dialog));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      const saved = await ref.current!.save();
      expect(saved.blocks.find((b) => b.type === 'image')).toMatchObject({
        type: 'image',
        data: { alt: 'Řez <mozkem>', file: { imageId: IMAGE_ID } },
      });
      // No data URL travels with the save any more.
      expect(JSON.stringify(saved)).not.toContain('data:image');
    });

    it('CH-069: the origin of the picture is written in its dialog, closed by default, and undone in one step', async () => {
      store.storeImage.mockResolvedValue(stored());
      const { ref } = mount();
      await ready();
      act(() => ref.current!.focusBlock('p1'));
      const u = userEvent.setup();
      const dialog = await openImageDialog(u);
      await u.upload(within(dialog).getByLabelText(t('editor.image.file')), png());
      const more = within(dialog).getByText(i18n.t('common:origin.title'));
      expect(more.closest('details')!.open).toBe(false);
      await u.click(more);
      await u.type(within(dialog).getByRole('textbox', { name: i18n.t('common:origin.author') }), ' Jan ');
      await u.selectOptions(within(dialog).getByRole('combobox', { name: i18n.t('common:origin.licence') }), 'CC0 1.0');
      await u.type(altField(dialog), 'x');
      await u.click(insertButton(dialog));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      const picture = async () => (await ref.current!.save()).blocks.find((b) => b.type === 'image');
      expect((await picture())!.data).toMatchObject({ credit: { author: 'Jan', license: 'CC0 1.0' } });
    });

    it('CH-069: editing the text of a picture keeps its origin', async () => {
      const credit = { author: 'Jan', source: 'Atlas', license: 'CC0 1.0' };
      const { ref } = mount({
        initial: {
          blocks: [
            ...doc.blocks,
            { id: 'i1', type: 'image', data: { file: { url: PNG }, alt: 'x', caption: '', credit } },
          ],
        },
      });
      await ready();
      act(() => ref.current!.focusBlock('i1'));
      const u = userEvent.setup();
      await choose(u, t('editor.toolbar.insert'), t('editor.toolbar.imageEdit'));
      const dialog = await screen.findByRole('dialog', { name: t('editor.image.editTitle') });
      await u.type(altField(dialog), 'y');
      await u.click(within(dialog).getByRole('button', { name: t('editor.image.save') }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      const saved = await ref.current!.save();
      expect(saved.blocks.find((b) => b.type === 'image')!.data).toMatchObject({ alt: 'xy', credit });
    });

    it('CH-033: every way an upload fails is told in words and keeps the picture out of the text', async () => {
      const { ref } = mount();
      await ready();
      act(() => ref.current!.focusBlock('p1'));
      const u = userEvent.setup();
      const failures: [unknown, string][] = [
        [new ImageProblem('tooLarge'), t('editor.image.error.tooLarge')],
        [new ImageProblem('type'), t('editor.image.error.type')],
        [new UploadInterruptedError(), t('editor.image.error.interrupted')],
        [new ApiError({ type: 'x', title: 'x', status: 413, code: 'FILE_TOO_LARGE' }), t('editor.image.error.payload')],
        [
          new ApiError({
            type: 'x',
            title: 'x',
            status: 422,
            code: 'IMAGE_TOO_LARGE',
            params: { maxWidth: 8192, maxHeight: 8192 },
          }),
          'Obrázek má příliš velké rozměry. Nahrát lze obrázek nejvýš 8192 × 8192 px.',
        ],
        [
          new ApiError({ type: 'x', title: 'x', status: 422, code: 'MALWARE_DETECTED' }),
          'Soubor obsahuje škodlivý kód, proto byl smazán. Nahrajte jinou, čistou verzi souboru.',
        ],
        [
          new ApiError({ type: 'x', title: 'x', status: 503, code: 'SERVICE_UNAVAILABLE' }),
          'Služba je dočasně nedostupná. Zkuste to prosím za chvíli znovu.',
        ],
      ];
      for (const [error, text] of failures) {
        store.storeImage.mockRejectedValueOnce(error);
        const dialog = await openImageDialog(u);
        await u.upload(within(dialog).getByLabelText(t('editor.image.file')), png());
        expect((await within(dialog).findByRole('alert')).textContent).toBe(text);
        await u.type(altField(dialog), 'x');
        await u.click(insertButton(dialog));
        // Nothing was stored: the dialog stays and the document has no picture.
        expect(screen.getByRole('dialog')).toBeTruthy();
        await u.click(within(dialog).getByRole('button', { name: t('editor.image.cancel') }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      }
      expect((await ref.current!.save()).blocks.some((b) => b.type === 'image')).toBe(false);
    });

    it('CH-033: a failed upload can be tried again with the same file, without choosing it again', async () => {
      store.storeImage.mockRejectedValueOnce(new UploadInterruptedError()).mockResolvedValueOnce(stored());
      mount();
      await ready();
      const u = userEvent.setup();
      const dialog = await openImageDialog(u);
      await u.upload(within(dialog).getByLabelText(t('editor.image.file')), png());
      await u.click(await within(dialog).findByRole('button', { name: t('editor.image.retry') }));
      expect(await within(dialog).findByText(t('editor.image.done', { name: 'r.png' }))).toBeTruthy();
      expect(store.storeImage).toHaveBeenCalledTimes(2);
      expect(store.storeImage.mock.calls[1]![0]).toBe(store.storeImage.mock.calls[0]![0]);
    });

    describe('#443 the keyboard after "Zkusit znovu" of an upload', () => {
      /** The dialog after a first upload that broke off, with the focus on its "Zkusit znovu"; the next upload is held. */
      async function failedUpload() {
        let finish!: (value: ReturnType<typeof stored>) => void;
        let refuse!: (error: unknown) => void;
        store.storeImage.mockRejectedValueOnce(new UploadInterruptedError()).mockImplementationOnce(
          () =>
            new Promise((resolve, reject) => {
              finish = resolve;
              refuse = reject;
            }),
        );
        mount();
        await ready();
        const u = userEvent.setup();
        const dialog = await openImageDialog(u);
        await u.upload(within(dialog).getByLabelText(t('editor.image.file')), png());
        const retry = await within(dialog).findByRole('button', { name: t('editor.image.retry') });
        retry.focus();
        // Enter on the focused button, in one step: where the focus is right after the press, before React Aria's dialog
        // (in jsdom, a frame later) would move a lost focus to its first field by itself.
        act(() => {
          fireEvent.keyDown(retry, { key: 'Enter' });
          fireEvent.keyUp(retry, { key: 'Enter' });
        });
        const afterPress = document.activeElement;
        await waitFor(() => expect(store.storeImage).toHaveBeenCalledTimes(2));
        return {
          dialog,
          afterPress,
          finish: (v: ReturnType<typeof stored>) => finish(v),
          refuse: (e: unknown) => refuse(e),
        };
      }

      it('while it uploads and once it is stored, the keyboard is on the file field (the retry gave way to progress)', async () => {
        const { dialog, afterPress, finish } = await failedUpload();
        const field = within(dialog).getByLabelText(t('editor.image.file'));
        expect(within(dialog).queryByRole('button', { name: t('editor.image.retry') })).toBeNull();
        expect(afterPress).toBe(field);
        expect(document.activeElement).toBe(field);
        await act(async () => finish(stored()));
        expect(await within(dialog).findByText(t('editor.image.done', { name: 'r.png' }))).toBeTruthy();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(document.activeElement).toBe(field);
      });

      it('a user who moved on while it uploaded keeps the focus when it fails again', async () => {
        const { dialog, refuse } = await failedUpload();
        const alt = altField(dialog);
        alt.focus();
        await act(async () => refuse(new UploadInterruptedError()));
        expect(await within(dialog).findByRole('button', { name: t('editor.image.retry') })).toBeTruthy();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(document.activeElement).toBe(alt);
      });

      it('an upload that breaks off again puts the keyboard on the new "Zkusit znovu"', async () => {
        const { dialog, refuse } = await failedUpload();
        await act(async () => refuse(new UploadInterruptedError()));
        const again = await within(dialog).findByRole('button', { name: t('editor.image.retry') });
        await waitFor(() => expect(document.activeElement).toBe(again));
      });
    });

    it("CH-033: the blob: URLs of the editor's pictures are revoked when it goes, and an uploaded one nobody inserted at once", async () => {
      const revoked: string[] = [];
      URL.revokeObjectURL = (url: string) => void revoked.push(url);
      let n = 0;
      URL.createObjectURL = () => `blob:https://app/u${(n += 1)}`;
      store.storeImage.mockResolvedValue(stored());
      const { ref } = mount();
      await ready();
      act(() => ref.current!.focusBlock('p1'));
      const u = userEvent.setup();
      // Uploaded, then cancelled: that URL goes at once.
      let dialog = await openImageDialog(u);
      await u.upload(within(dialog).getByLabelText(t('editor.image.file')), png());
      await within(dialog).findByText(t('editor.image.done', { name: 'r.png' }));
      await u.click(within(dialog).getByRole('button', { name: t('editor.image.cancel') }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(revoked).toEqual(['blob:https://app/u1']);
      // Uploaded and inserted: it lives as long as the editor.
      dialog = await openImageDialog(u);
      await u.upload(within(dialog).getByLabelText(t('editor.image.file')), png());
      await within(dialog).findByText(t('editor.image.done', { name: 'r.png' }));
      await u.type(altField(dialog), 'Řez');
      await u.click(insertButton(dialog));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(revoked).toEqual(['blob:https://app/u1']);
      cleanup();
      expect(revoked).toEqual(['blob:https://app/u1', 'blob:https://app/u2']);
      URL.createObjectURL = () => 'blob:https://app/uploaded';
      URL.revokeObjectURL = () => undefined;
    });

    it('CH-033: a screenshot pasted without text opens the dialog with the picture already uploading', async () => {
      store.storeImage.mockResolvedValue(stored());
      mount();
      await ready();
      const file = png();
      fireEvent.paste(document.querySelector('.ProseMirror')!, {
        clipboardData: { files: [file], types: ['Files'], getData: () => '' },
      });
      const dialog = await screen.findByRole('dialog', { name: t('editor.image.title') });
      expect(store.storeImage.mock.calls[0]![0]).toBe(file);
      expect(await within(dialog).findByText(t('editor.image.done', { name: 'r.png' }))).toBeTruthy();
    });

    it('CH-034: a paste that has text (Word puts its rendered picture next to its HTML) is the text, not the picture', async () => {
      mount();
      await ready();
      fireEvent.paste(document.querySelector('.ProseMirror')!, {
        clipboardData: {
          files: [png()],
          types: ['Files', 'text/html'],
          getData: (type: string) => (type === 'text/html' ? '<p>Z Wordu</p>' : type === 'text/plain' ? 'Z Wordu' : ''),
        },
      });
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(store.storeImage).not.toHaveBeenCalled();
    });

    it('#234: "Copy image" from a web page (HTML with only the picture, plus the file) keeps the picture', async () => {
      store.storeImage.mockResolvedValue(stored());
      mount();
      await ready();
      const file = png();
      fireEvent.paste(document.querySelector('.ProseMirror')!, {
        clipboardData: {
          files: [file],
          types: ['Files', 'text/html'],
          getData: (type: string) =>
            type === 'text/html' ? '<meta charset="utf-8"><img src="https://example.org/femur.png" alt="Femur">' : '',
        },
      });
      const dialog = await screen.findByRole('dialog', { name: t('editor.image.title') });
      expect(store.storeImage.mock.calls[0]![0]).toBe(file);
      expect(await within(dialog).findByText(t('editor.image.done', { name: 'r.png' }))).toBeTruthy();
    });

    it('#234: several pictures dropped at once: each gets its dialog in turn and all are uploaded', async () => {
      store.storeImage.mockResolvedValue(stored());
      mount();
      await ready();
      const { view } = tiptap();
      const files = [png('a.png'), png('b.png'), png('c.png')];
      const event = new Event('drop', { cancelable: true }) as DragEvent;
      Object.defineProperty(event, 'dataTransfer', { value: { files } });
      expect(view.someProp('handleDrop', (f) => f(view, event, null as never, false))).toBe(true);
      const user = userEvent.setup();
      for (const file of files) {
        // Each picture's own dialog, uploaded and waiting for its alt text.
        await screen.findByText(t('editor.image.done', { name: file.name }));
        const dialog = screen.getByRole('dialog', { name: t('editor.image.title') });
        await user.type(altField(dialog), `Popis ${file.name}`);
        await user.click(insertButton(dialog));
      }
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(store.storeImage.mock.calls.map((c) => (c[0] as File).name)).toEqual(['a.png', 'b.png', 'c.png']);
      expect(tiptap().getHTML().match(/<img /g)).toHaveLength(3);
    });

    it('#234: cancelling a picture of several stops the rest', async () => {
      store.storeImage.mockResolvedValue(stored());
      mount();
      await ready();
      const { view } = tiptap();
      const event = new Event('drop', { cancelable: true }) as DragEvent;
      Object.defineProperty(event, 'dataTransfer', { value: { files: [png('a.png'), png('b.png')] } });
      view.someProp('handleDrop', (f) => f(view, event, null as never, false));
      const dialog = await screen.findByRole('dialog', { name: t('editor.image.title') });
      await userEvent.setup().click(within(dialog).getByRole('button', { name: t('editor.image.cancel') }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(store.storeImage.mock.calls.map((c) => (c[0] as File).name)).toEqual(['a.png']);
    });

    it('CH-033: a picture file dropped on the text goes to the dialog; other drops are left to the editor', async () => {
      store.storeImage.mockResolvedValue(stored());
      mount();
      await ready();
      const { view } = tiptap();
      const drop = (files: File[]) => {
        const event = new Event('drop', { cancelable: true }) as DragEvent;
        Object.defineProperty(event, 'dataTransfer', { value: { files } });
        return view.someProp('handleDrop', (f) => f(view, event, null as never, false));
      };
      expect(drop([new File(['x'], 'a.txt', { type: 'text/plain' })])).toBeFalsy();
      expect(drop([png()])).toBe(true);
      expect(await screen.findByRole('dialog', { name: t('editor.image.title') })).toBeTruthy();
    });

    it('CH-033: a pasted picture that is a data URL is uploaded, holds the id afterwards, and save waits for it', async () => {
      let finish!: (value: ReturnType<typeof stored>) => void;
      store.storeImage.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
      const { ref } = mount();
      await ready();
      act(() => ref.current!.focusBlock('p1'));
      act(() => {
        tiptap().commands.insertContent(`<img src="${PNG}" alt="Vložený">`);
      });
      await waitFor(() => expect(store.storeImage).toHaveBeenCalledOnce());
      // The shrunk-and-uploaded file is the pasted picture's bytes.
      const sent = store.storeImage.mock.calls[0]![0] as Blob;
      expect([sent.type, sent.size]).toEqual(['image/png', 68]);
      // Saving while it uploads waits for the id: no data URL is ever in the saved document.
      let saved: ChapterContent | undefined;
      const saving = ref.current!.save().then((content) => (saved = content));
      await act(async () => undefined);
      expect(saved).toBeUndefined();
      await act(async () => finish(stored()));
      await saving;
      expect(saved!.blocks.find((b) => b.type === 'image')).toMatchObject({
        data: { alt: 'Vložený', file: { imageId: IMAGE_ID } },
      });
      expect(JSON.stringify(saved)).not.toContain('data:image');
    });

    it('CH-033: the same pasted picture twice is uploaded once; a picture that cannot be stored is taken out and reported', async () => {
      store.storeImage.mockResolvedValueOnce(stored());
      const { ref } = mount();
      await ready();
      act(() => ref.current!.focusBlock('p1'));
      act(() => {
        tiptap().commands.insertContent(`<img src="${PNG}" alt="a"><img src="${PNG}" alt="b">`);
      });
      const first = await ref.current!.save();
      expect(store.storeImage).toHaveBeenCalledOnce();
      expect(first.blocks.filter((b) => b.type === 'image')).toHaveLength(2);
      // A different one that the server refuses: gone from the text, and the teacher is told.
      store.storeImage.mockRejectedValueOnce(
        new ApiError({ type: 'x', title: 'x', status: 422, code: 'MALWARE_DETECTED' }),
      );
      act(() => {
        tiptap().commands.insertContent(`<img src="${PNG.replace('AAAAAQ', 'AAAAAg')}" alt="c">`);
      });
      const second = await ref.current!.save();
      expect(second.blocks.filter((b) => b.type === 'image')).toHaveLength(2);
      // The page asks for this count to tell a picture lost while its save waited.
      expect(ref.current!.lostPictures()).toBe(1);
      expect(await screen.findByText(t('editor.imageFailed.title', { count: 1 }))).toBeTruthy();
      expect(screen.getByText(/škodlivý kód/)).toBeTruthy();
    });
  });

  describe('internal links (R59, CH-035)', () => {
    const page = (elements: { id: string; name: string }[]) => ({
      elements,
      page: 0,
      size: 20,
      totalElements: elements.length,
      totalPages: 1,
    });
    async function openLinkDialog(u: ReturnType<typeof userEvent.setup>) {
      await u.click(tool(t('editor.toolbar.link')));
      return screen.findByRole('dialog', { name: t('editor.link.title') });
    }

    it('CH-035: the "V aplikaci" tab chooses a chapter, a model or a quiz and writes a relative address', async () => {
      lists.chapters.mockResolvedValue(
        page([
          { id: 'ch-1', name: 'Stehenní kost' },
          { id: 'ch-2', name: 'Pánev' },
        ]),
      );
      lists.models.mockResolvedValue(page([{ id: 'm-1', name: 'Femur' }]));
      lists.quizzes.mockResolvedValue(page([{ id: 'q-1', name: 'Kvíz o stehnu' }]));
      const { ref } = mount();
      await ready();
      select('chocholík');
      const u = userEvent.setup();
      const dialog = await openLinkDialog(u);
      await u.click(within(dialog).getByRole('tab', { name: t('editor.link.tabs.app') }));
      await u.click(await within(dialog).findByRole('button', { name: 'Pánev' }));
      expect(within(dialog).getByText(t('editor.link.app.chosen', { name: 'Pánev' }))).toBeTruthy();
      await u.click(within(dialog).getByRole('button', { name: t('editor.link.confirm') }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(JSON.stringify(await ref.current!.save())).toContain('<a href=\\"/chapters/ch-2\\">chocholík</a>');
      // A model next: the kind select swaps the list.
      select('Velký');
      const again = await openLinkDialog(u);
      await u.click(within(again).getByRole('tab', { name: t('editor.link.tabs.app') }));
      await u.click(within(again).getByRole('button', { name: new RegExp(t('editor.link.app.kind')) }));
      await u.click(await screen.findByRole('option', { name: t('editor.link.app.kinds.model') }));
      await u.click(await within(again).findByRole('button', { name: 'Femur' }));
      await u.click(within(again).getByRole('button', { name: t('editor.link.confirm') }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(JSON.stringify(await ref.current!.save())).toContain('<a href=\\"/models/m-1\\">Velký</a>');
    });

    it('CH-035: confirming "V aplikaci" without a target asks for one; an existing internal link opens on that tab', async () => {
      lists.chapters.mockResolvedValue(page([{ id: 'ch-1', name: 'Pánev' }]));
      const { ref } = mount({
        initial: {
          blocks: [{ id: 'p1', type: 'paragraph', data: { text: 'Viz <a href="/chapters/ch-1">kapitola</a>.' } }],
        },
      });
      await ready();
      const u = userEvent.setup();
      select('kapitola');
      const existing = await openLinkDialog(u);
      expect(within(existing).getByRole('tab', { name: t('editor.link.tabs.app'), selected: true })).toBeTruthy();
      await u.click(within(existing).getByRole('button', { name: t('editor.link.cancel') }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      select('Viz');
      const dialog = await openLinkDialog(u);
      await u.click(within(dialog).getByRole('tab', { name: t('editor.link.tabs.app') }));
      await u.click(within(dialog).getByRole('button', { name: t('editor.link.confirm') }));
      expect(within(dialog).getByText(t('editor.link.app.required'))).toBeTruthy();
      expect(screen.getByRole('dialog')).toBeTruthy();
      expect(JSON.stringify(await ref.current!.save())).not.toContain('Viz</a>');
    });
  });

  it('typing reports the document to the page; undo takes it back', async () => {
    const { ref, onChange } = mount();
    await ready();
    act(() => ref.current!.focusBlock('p1'));
    act(() => {
      tiptap().commands.insertContent(' Nový text');
    });
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(JSON.stringify(onChange.mock.lastCall![0])).toContain('Nový text');
    await userEvent.setup().click(tool(t('editor.toolbar.undo')));
    expect(JSON.stringify(await ref.current!.save())).not.toContain('Nový text');
  });

  it('a table comes with its caption, which goes back into table.data.caption', async () => {
    const { ref } = mount();
    await ready();
    act(() => ref.current!.focusBlock('p1'));
    await choose(userEvent.setup(), t('editor.toolbar.insert'), t('editor.toolbar.table'));
    act(() => {
      const editor = tiptap();
      let captionPos = -1;
      editor.state.doc.forEach((node, offset) => {
        if (node.type.name === 'caption') captionPos = offset;
      });
      editor
        .chain()
        .setTextSelection(captionPos + 1)
        .insertContent('Úpony')
        .run();
    });
    const table = (await ref.current!.save()).blocks.find((b) => b.type === 'table');
    expect(table).toMatchObject({ type: 'table', data: { withHeadings: true, caption: 'Úpony' } });
    // Inside the table the toolbar offers its row and column tools.
    act(() => {
      const editor = tiptap();
      let cellPos = -1;
      editor.state.doc.descendants((node, pos) => {
        if (cellPos < 0 && node.type.name === 'tableHeader') cellPos = pos;
      });
      editor.commands.setTextSelection(cellPos + 2);
    });
    const u = userEvent.setup();
    await choose(u, t('editor.toolbar.tableTools'), t('editor.toolbar.rowAdd'));
    expect(tiptap().state.doc.firstChild).not.toBeNull();
    expect(document.querySelectorAll('.ProseMirror tr')).toHaveLength(4);
    // "Vložit" does not offer a table inside a table.
    await openMenu(u, t('editor.toolbar.insert'));
    const insertTable = screen.getByRole('menuitem', { hidden: true, name: t('editor.toolbar.table') });
    expect(insertTable.getAttribute('aria-disabled')).toBe('true');
  });

  it('a pasted image from anywhere but a data URL is left out; a data URL image is kept and uploaded (DEVCR MINOR 2)', async () => {
    const { ref } = mount();
    await ready();
    act(() => ref.current!.focusBlock('p1'));
    act(() => {
      tiptap().commands.insertContent(
        '<img src="https://evil.example/t.png" alt="a"><img src="javascript:alert(1)" alt="b"><img src="x.png" alt="c">',
      );
    });
    expect(document.querySelectorAll('.ProseMirror img')).toHaveLength(0);
    store.storeImage.mockResolvedValue({
      imageId: '665f1c2ab4a3e21f9c0d1e7a',
      blob: new Blob([new Uint8Array(8)], { type: 'image/png' }),
    });
    act(() => {
      tiptap().commands.insertContent(`<img src="${PNG}" alt="d">`);
    });
    expect(document.querySelectorAll('.ProseMirror img')).toHaveLength(1);
    expect((await ref.current!.save()).blocks.filter((b) => b.type === 'image')).toHaveLength(1);
  });

  it('a pasted area link with garbage attributes is not kept and the teacher is told (DEVCR MINOR 5)', async () => {
    const { ref } = mount();
    await ready();
    act(() => ref.current!.focusBlock('p1'));
    act(() => {
      tiptap().commands.insertContent(
        '<mark class="texture-link" data-model-id="x&quot;><img" data-texture-id="t" data-color="red">Kost</mark> ' +
          '<mark class="texture-link" data-model-id="femur" data-texture-id="mask" data-area-id="a-hlav">Hlava</mark>',
      );
    });
    const notice = await screen.findByText(t('editor.areaDropped.text').split('{texts}')[0]!, { exact: false });
    expect(notice.textContent).toContain('„Kost“');
    const saved = JSON.stringify(await ref.current!.save());
    expect(saved).toContain('Kost');
    expect(saved).toContain('data-area-id=\\"a-hlav\\">Hlava');
    expect(saved.match(/texture-link/g)).toHaveLength(1);
    await userEvent.setup().click(screen.getByRole('button', { name: t('editor.areaDropped.dismiss') }));
    expect(screen.queryByText('„Kost“', { exact: false })).toBeNull();
  });

  it('the block type select changes the block without taking the focus away (arrow keys keep stepping)', async () => {
    const { ref } = mount();
    await ready();
    // Tiptap's focus command moves the focus on a later animation frame: frames pass after each step before looking.
    act(() => ref.current!.focusBlock('p1'));
    await frames();
    const select = screen.getByLabelText(t('editor.toolbar.blockType'));
    act(() => select.focus());
    fireEvent.change(select, { target: { value: '3' } });
    await frames();
    expect(document.activeElement).toBe(select);
    expect((await ref.current!.save()).blocks[1]).toMatchObject({ id: 'p1', type: 'header', data: { level: 3 } });
  });

  it('the toolbar is one Tab stop; arrow keys, Home and End move between its items (APG toolbar)', async () => {
    mount();
    await ready();
    const toolbar = screen.getByRole('toolbar');
    const tabbable = () =>
      [...toolbar.querySelectorAll<HTMLElement>('select, button')].filter(
        (el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled,
      );
    expect(tabbable()).toHaveLength(1);
    const select = screen.getByLabelText(t('editor.toolbar.blockType'));
    act(() => select.focus());
    fireEvent.keyDown(select, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tool(t('editor.toolbar.bold')));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(select);
    fireEvent.keyDown(select, { key: 'End' });
    const last = document.activeElement as HTMLElement;
    expect(last.tagName).toBe('BUTTON');
    // The item last focused is the one Tab stop.
    await waitFor(() => expect(tabbable()).toEqual([last]));
    fireEvent.keyDown(last, { key: 'Home' });
    expect(document.activeElement).toBe(select);
  });

  it('icon buttons: the Czech name is in aria-label, nothing is drawn as text, the formats say whether they are on', async () => {
    mount();
    await ready();
    const toolbar = screen.getByRole('toolbar', { name: t('editor.toolbar.label') });
    const names = [
      'undo',
      'redo',
      'bold',
      'italic',
      'underline',
      'strike',
      'code',
      'link',
      'bulletList',
      'orderedList',
    ];
    for (const name of names) {
      const button = tool(t(`editor.toolbar.${name}`));
      expect(button.textContent).toBe('');
      expect(button.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    }
    // Toggles carry aria-pressed from the start; undo and redo are plain buttons.
    expect(tool(t('editor.toolbar.bold')).getAttribute('aria-pressed')).toBe('false');
    expect(tool(t('editor.toolbar.undo')).hasAttribute('aria-pressed')).toBe(false);
    expect(tool(t('editor.toolbar.bold')).getAttribute('aria-keyshortcuts')).toBe('Control+B Meta+B');
    // No text styling tools (M2: chapters have no font, size, colour or alignment).
    expect(within(toolbar).queryAllByRole('combobox')).toHaveLength(1);
    // The pressed state follows the caret.
    select('chocholík');
    await userEvent.setup().click(tool(t('editor.toolbar.italic')));
    expect(tool(t('editor.toolbar.italic')).getAttribute('aria-pressed')).toBe('true');
    expect(tool(t('editor.toolbar.bold')).getAttribute('aria-pressed')).toBe('false');
    // Groups are told apart by dividers: history · block type · formats · lists · "Vložit".
    expect(within(toolbar).getAllByRole('separator')).toHaveLength(4);
  });

  it('a tooltip with the name and the shortcut shows on hover and on keyboard focus, and Escape dismisses it', async () => {
    mount();
    await ready();
    const u = userEvent.setup();
    expect(screen.queryByRole('tooltip')).toBeNull();
    await u.hover(tool(t('editor.toolbar.bold')));
    expect(screen.getByRole('tooltip').textContent).toBe(`${t('editor.toolbar.bold')} (Ctrl+B)`);
    await u.unhover(tool(t('editor.toolbar.bold')));
    expect(screen.queryByRole('tooltip')).toBeNull();
    // A keyboard user: arrow from the block type select to the first format.
    act(() => screen.getByLabelText(t('editor.toolbar.blockType')).focus());
    await u.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(tool(t('editor.toolbar.bold')));
    expect(screen.getByRole('tooltip').textContent).toContain('Ctrl+B');
    await u.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).toBeNull();
    // A button without a shortcut has just its name.
    await u.hover(tool(t('editor.toolbar.link')));
    expect(screen.getByRole('tooltip').textContent).toBe(t('editor.toolbar.link'));
    // The tooltip describes its button (M3-14 NIT 1), and only while it is shown.
    expect(tool(t('editor.toolbar.link')).getAttribute('aria-describedby')).toBe(screen.getByRole('tooltip').id);
    await u.unhover(tool(t('editor.toolbar.link')));
    expect(tool(t('editor.toolbar.link')).hasAttribute('aria-describedby')).toBe(false);
  });

  it('M3-14 NIT 3: when the web fonts arrive the row is measured again (a wider font must not leave it overflowing)', async () => {
    let fontsLoaded: () => void = () => undefined;
    const fontsReady = new Promise<void>((resolve) => (fontsLoaded = resolve));
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: fontsReady } });
    let wide = false;
    const isBar = (el: Element) => el.classList.contains('mish-editor-toolbar');
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get(this: HTMLElement) {
        return isBar(this) ? 1000 : 0;
      },
    });
    // The same row, measured with the late font: each button got wider, the row did not.
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
      configurable: true,
      get(this: HTMLElement) {
        return isBar(this) ? this.querySelectorAll('.mish-editor-tool').length * (wide ? 90 : 44) + 300 : 0;
      },
    });
    try {
      mount();
      await ready();
      const toolbar = screen.getByRole('toolbar');
      expect(toolbar.querySelectorAll('.mish-editor-tool')).toHaveLength(10);
      wide = true;
      await act(async () => fontsLoaded());
      await waitFor(() => expect(within(toolbar).getByRole('button', { name: t('editor.toolbar.more') })).toBeTruthy());
      expect(toolbar.querySelectorAll('.mish-editor-tool').length).toBeLessThanOrEqual(7);
    } finally {
      delete (document as { fonts?: unknown }).fonts;
      delete (HTMLElement.prototype as { clientWidth?: unknown }).clientWidth;
      delete (HTMLElement.prototype as { scrollWidth?: unknown }).scrollWidth;
    }
  });

  it('"Vložit" holds the table, image, code block, quote and area link; a code block and a quote are commands too', async () => {
    mount();
    await ready();
    const u = userEvent.setup();
    act(() => {
      tiptap().commands.focus();
    });
    await openMenu(u, t('editor.toolbar.insert'));
    const items = screen.getAllByRole('menuitem', { hidden: true }).map(menuItemName);
    expect(items).toEqual(
      ['table', 'image', 'codeBlock', 'quote', 'areaLinkNeedsText'].map((name) => t(`editor.toolbar.${name}`)),
    );
    // The area link's shortcut (bound in extensions.ts) is part of its label and name (M3-14 NIT 2), so the visible
    // text and the accessible name stay one text (axe label-content-name-mismatch).
    const areaLink = screen.getByRole('menuitem', {
      hidden: true,
      name: `${t('editor.toolbar.areaLinkNeedsText')} (Ctrl+Shift+A)`,
    });
    // The area link needs a selection.
    expect(areaLink.getAttribute('aria-disabled')).toBe('true');
    await closeMenu(u);
    await choose(u, t('editor.toolbar.insert'), t('editor.toolbar.quote'));
    expect(tiptap().isActive('blockquote')).toBe(true);
    await choose(u, t('editor.toolbar.insert'), t('editor.toolbar.codeBlock'));
    expect(tiptap().isActive('codeBlock')).toBe(true);
    // Chosen, the entry says it is on.
    await openMenu(u, t('editor.toolbar.insert'));
    expect(
      screen.getByRole('menuitem', {
        hidden: true,
        name: `${t('editor.toolbar.codeBlock')} (${t('editor.toolbar.on')})`,
      }),
    ).toBeTruthy();
  });

  it('too narrow: the last buttons move into "Další" instead of wrapping, and come back when there is room', async () => {
    // jsdom has no layout: a row is as wide as its icon buttons (44 px) plus 300 px for the rest; the room is ours.
    let room = 1000;
    const observers: ((entries: unknown[]) => void)[] = [];
    const resized = () => observers.forEach((callback) => callback([]));
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: (entries: unknown[]) => void) {
          observers.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const isBar = (el: Element) => el.classList.contains('mish-editor-toolbar');
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get(this: HTMLElement) {
        return isBar(this) ? room : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
      configurable: true,
      get(this: HTMLElement) {
        return isBar(this) ? this.querySelectorAll('.mish-editor-tool').length * 44 + 300 : 0;
      },
    });
    try {
      const { ref } = mount();
      await ready();
      const toolbar = screen.getByRole('toolbar');
      expect(within(toolbar).queryByRole('button', { name: t('editor.toolbar.more') })).toBeNull();
      room = 560; // 300 + 5 × 44 = 520 fits, 6 buttons do not; code, strike, undo, redo and numbering leave first
      act(() => resized());
      await waitFor(() => expect(within(toolbar).queryByRole('button', { name: t('editor.toolbar.code') })).toBeNull());
      expect(toolbar.querySelectorAll('.mish-editor-tool')).toHaveLength(5);
      for (const name of ['bold', 'italic', 'underline', 'link', 'bulletList'])
        expect(tool(t(`editor.toolbar.${name}`))).toBeTruthy();
      // What moved is in "Další", in the row's order, and works from there.
      const u = userEvent.setup();
      await openMenu(u, t('editor.toolbar.more'));
      expect(screen.getAllByRole('menuitem', { hidden: true }).map(menuItemName)).toEqual([
        ...['undo', 'redo', 'strike', 'code', 'orderedList'].map((name) => t(`editor.toolbar.${name}`)),
      ]);
      await closeMenu(u);
      act(() => ref.current!.focusBlock('p1'));
      select('chocholík');
      await choose(u, t('editor.toolbar.more'), t('editor.toolbar.orderedList'));
      expect(tiptap().isActive('orderedList')).toBe(true);
      // The overflow entry shows the state the button would.
      await openMenu(u, t('editor.toolbar.more'));
      expect(
        screen.getByRole('menuitem', {
          hidden: true,
          name: `${t('editor.toolbar.orderedList')} (${t('editor.toolbar.on')})`,
        }),
      ).toBeTruthy();
      await closeMenu(u);
      // Room again: everything is back in the row and "Další" is gone.
      room = 1000;
      act(() => resized());
      await waitFor(() => expect(tool(t('editor.toolbar.code'))).toBeTruthy());
      expect(within(toolbar).queryByRole('button', { name: t('editor.toolbar.more') })).toBeNull();
      expect(toolbar.querySelectorAll('.mish-editor-tool')).toHaveLength(10);
    } finally {
      vi.unstubAllGlobals();
      delete (HTMLElement.prototype as { clientWidth?: unknown }).clientWidth;
      delete (HTMLElement.prototype as { scrollWidth?: unknown }).scrollWidth;
    }
  });

  it('#917: where only the table tools have to fold, "Další" is shown in and out of a table alike', async () => {
    // jsdom has no layout: icons 44 px, "Úpravy tabulky" 130 px, "Další" 60 px, the rest 300 px. In 840 px the ten
    // icons with the table tools' button are too wide (870), with "Další" in its place they fit (800).
    const isBar = (el: Element) => el.classList.contains('mish-editor-toolbar');
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get(this: HTMLElement) {
        return isBar(this) ? 840 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
      configurable: true,
      get(this: HTMLElement) {
        if (!isBar(this)) return 0;
        const has = (id: string) => (this.querySelector(`[data-tool-wrap="${id}"]`) ? 1 : 0);
        return (
          this.querySelectorAll('.mish-editor-tool').length * 44 + 300 + has('tableTools') * 130 + has('more') * 60
        );
      },
    });
    try {
      mount();
      await ready();
      const toolbar = screen.getByRole('toolbar');
      const row = () =>
        [...toolbar.querySelectorAll('select, button')]
          .filter((el) => !el.closest('[inert]'))
          .map((el) => el.getAttribute('aria-label') ?? el.textContent);
      const outside = row();
      expect(within(toolbar).getByRole('button', { name: t('editor.toolbar.more') })).toBeTruthy();
      act(() => void tiptap().commands.insertTable({ rows: 2, cols: 2 }));
      expect(row()).toEqual(outside);
    } finally {
      delete (HTMLElement.prototype as { clientWidth?: unknown }).clientWidth;
      delete (HTMLElement.prototype as { scrollWidth?: unknown }).scrollWidth;
    }
  });

  it('the roving Tab stop follows the focus onto the menu triggers; a menu gives the focus back on Escape', async () => {
    mount();
    await ready();
    const toolbar = screen.getByRole('toolbar');
    const u = userEvent.setup();
    act(() => tool(t('editor.toolbar.italic')).focus());
    const stops = () => [...toolbar.querySelectorAll<HTMLElement>('select, button')].filter((el) => el.tabIndex === 0);
    expect(stops()).toEqual([tool(t('editor.toolbar.italic'))]);
    await u.keyboard('{End}');
    expect(document.activeElement).toBe(tool(t('editor.toolbar.insert')));
    expect(stops()).toEqual([tool(t('editor.toolbar.insert'))]);
    // Enter on a menu trigger opens the menu with the focus on its first item; Escape closes it and gives the focus back.
    await u.keyboard('{Enter}');
    const first = await screen.findByRole('menuitem', { hidden: true, name: t('editor.toolbar.table') });
    await waitFor(() => expect(document.activeElement).toBe(first));
    await u.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu', { hidden: true })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(tool(t('editor.toolbar.insert'))));
  });
});

describe('#756: flush', () => {
  it('reports a change that is still waiting at once, and only once', async () => {
    const { ref, onChange } = mount();
    await ready();
    act(() => ref.current!.flush());
    expect(onChange).not.toHaveBeenCalled();
    act(() => void tiptap().commands.insertContent('Nově '));
    expect(onChange).not.toHaveBeenCalled();
    act(() => ref.current!.flush());
    expect(onChange).toHaveBeenCalledOnce();
    expect(JSON.stringify(onChange.mock.calls[0]![0])).toContain('Nově ');
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(onChange).toHaveBeenCalledOnce();
  });
});

describe('#756: a change not reported yet', () => {
  it('is announced at once, and reported when the page is being left', async () => {
    const onPending = vi.fn();
    const { onChange } = mount({ onPending });
    await ready();
    act(() => void tiptap().commands.insertContent('Nově '));
    expect(onPending).toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    act(() => void window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
    expect(onChange).toHaveBeenCalledOnce();
  });
});

describe('the place a finding leads to, and what cannot be used', () => {
  const cell = (type: 'tableHeader' | 'tableCell') => ({ type, content: [{ type: 'paragraph' }] });
  /** A table without a row of headings, after a line of text. */
  const table: ChapterContent = {
    blocks: [
      { id: 'p1', type: 'paragraph', data: { text: 'Text.' } },
      {
        id: 't1',
        type: 'table',
        data: {
          withHeadings: false,
          content: [
            ['a', 'b'],
            ['c', 'd'],
          ],
        },
      },
    ],
  };

  it('"Přejít" at a table puts the caret in its first cell, so "Řádek záhlaví" works', async () => {
    const { ref } = mount({ initial: table });
    await ready();
    act(() => ref.current!.focusBlock('t1'));
    const { $from } = tiptap().state.selection;
    expect($from.parent.isTextblock).toBe(true);
    expect($from.node(-1).type.name).toBe(cell('tableCell').type);
    await frames();
    expect(document.activeElement).toBe(tiptap().view.dom);
    await choose(userEvent.setup(), t('editor.toolbar.tableTools'), t('editor.toolbar.headerRow'));
    expect((await ref.current!.save()).blocks[1]).toMatchObject({ data: { withHeadings: true } });
  });

  it('"Oblast modelu" says why it cannot be used, and drops the reason once text is selected', async () => {
    mount();
    await ready();
    const u = userEvent.setup();
    await openMenu(u, t('editor.toolbar.insert'));
    const grey = screen.getByRole('menuitem', {
      hidden: true,
      name: `${t('editor.toolbar.areaLinkNeedsText')} (Ctrl+Shift+A)`,
    });
    expect(grey.getAttribute('aria-disabled')).toBe('true');
    await closeMenu(u);
    select('chocholík');
    await openMenu(u, t('editor.toolbar.insert'));
    expect(
      screen.getByRole('menuitem', { hidden: true, name: `${t('editor.toolbar.areaLink')} (Ctrl+Shift+A)` }),
    ).toBeTruthy();
  });
});
