// @vitest-environment jsdom
// The Tiptap adapter (adapter.ts) in a DOM: one editor under StrictMode, the toolbar's R33 tools, the link URL check,
// the image with a required alt, the area link (shortcut and insert), focusBlock and the change notifications.
// Selections are set through the editor Tiptap hangs on its DOM node (`.ProseMirror.editor`): jsdom has no layout to
// drag a selection with.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef, StrictMode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Editor } from '@tiptap/core';
import type { ChapterContent } from '@mish/content';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { loadI18n } from '../../test/render';
import type { ContentEditorHandle, ContentEditorProps } from '../adapter';

const created = vi.fn();
vi.mock('./createEditor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./createEditor')>();
  return {
    createChapterEditor: (options: Parameters<typeof actual.createChapterEditor>[0]) => {
      created();
      return actual.createChapterEditor(options);
    },
  };
});
const { TiptapEditor } = await import('./TiptapEditor');
// The toolbar menus load their code on the first press (the editor route's first-load budget): preload the chunk, so a
// loaded runner does not stretch the first findBy past its timeout (CONTEXT lesson).
await import('@mish/ui/menu');

let i18n: I18n;
const t = (key: string) => i18n.t(`chapters:${key}`);
beforeAll(async () => {
  i18n = await loadI18n();
  // jsdom has no layout: ProseMirror's scrollIntoView asks for rectangles.
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () =>
    ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
  document.elementFromPoint = () => null;
});
afterEach(() => {
  cleanup();
  created.mockClear();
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
      <TiptapEditor
        ref={ref}
        initial={doc}
        label="Obsah kapitoly"
        onChange={onChange}
        onAreaLinkRequest={onAreaLinkRequest}
        onError={onError}
        {...props}
      />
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

  it('a link takes only http(s), mailto and relative URLs (R33: no javascript:)', async () => {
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
    act(() => {
      tiptap().view.dom.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'A',
          code: 'KeyA',
          keyCode: 65,
          shiftKey: true,
          ctrlKey: true,
          bubbles: true,
        }),
      );
    });
    // Mod = Cmd on macOS, Ctrl elsewhere (jsdom is not a Mac).
    await waitFor(() => expect(onAreaLinkRequest).toHaveBeenCalledWith(null));
    act(() => ref.current!.insertAreaLink({ modelId: 'femur', textureId: 'mask', color: '#ff0000' }));
    expect((await ref.current!.save()).blocks[1]).toMatchObject({
      data: {
        text: 'Velký <mark class="texture-link" data-model-id="femur" data-texture-id="mask" data-color="#ff0000">chocholík</mark> leží laterálně.',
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
    expect(onAreaLinkRequest).toHaveBeenLastCalledWith({ modelId: 'femur', textureId: 'mask', color: '#ff0000' });
  });

  it('an image needs its text for screen readers before it can be inserted (#49)', async () => {
    const { ref } = mount();
    await ready();
    act(() => ref.current!.focusBlock('p1'));
    const u = userEvent.setup();
    await choose(u, t('editor.toolbar.insert'), t('editor.toolbar.image'));
    const dialog = await screen.findByRole('dialog', { name: t('editor.image.title') });
    const png = Uint8Array.from(
      atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='),
      (c) => c.charCodeAt(0),
    );
    await u.upload(
      within(dialog).getByLabelText(t('editor.image.file')),
      new File([png], 'r.png', { type: 'image/png' }),
    );
    await u.click(within(dialog).getByRole('button', { name: t('editor.image.insert') }));
    expect(within(dialog).getByText(t('editor.image.altMissing'))).toBeTruthy();
    await u.type(within(dialog).getByRole('textbox', { name: new RegExp(t('editor.image.alt')) }), 'Řez <mozkem>');
    await u.click(within(dialog).getByRole('button', { name: t('editor.image.insert') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const image = (await ref.current!.save()).blocks.find((b) => b.type === 'image');
    expect(image).toMatchObject({
      type: 'image',
      data: { alt: 'Řez <mozkem>', file: { url: expect.stringMatching(/^data:image\/png;base64,/) } },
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

  it('a pasted image from anywhere but a data URL is left out; a data URL image is kept (DEVCR MINOR 2)', async () => {
    const { ref } = mount();
    await ready();
    act(() => ref.current!.focusBlock('p1'));
    act(() => {
      tiptap().commands.insertContent(
        '<img src="https://evil.example/t.png" alt="a"><img src="javascript:alert(1)" alt="b"><img src="x.png" alt="c">',
      );
    });
    expect(document.querySelectorAll('.ProseMirror img')).toHaveLength(0);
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
          '<mark class="texture-link" data-model-id="femur" data-texture-id="mask" data-color="#00ff00">Hlava</mark>',
      );
    });
    const notice = await screen.findByText(t('editor.areaDropped.text').split('{texts}')[0]!, { exact: false });
    expect(notice.textContent).toContain('„Kost“');
    const saved = JSON.stringify(await ref.current!.save());
    expect(saved).toContain('Kost');
    expect(saved).toContain('data-color=\\"#00ff00\\">Hlava');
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
    act(() => tiptap().commands.focus());
    await openMenu(u, t('editor.toolbar.insert'));
    const items = screen.getAllByRole('menuitem', { hidden: true }).map(menuItemName);
    expect(items).toEqual(
      ['table', 'image', 'codeBlock', 'quote', 'areaLink'].map((name) => t(`editor.toolbar.${name}`)),
    );
    // The area link's shortcut (bound in extensions.ts) is part of its label and name (M3-14 NIT 2), so the visible
    // text and the accessible name stay one text (axe label-content-name-mismatch).
    const areaLink = screen.getByRole('menuitem', {
      hidden: true,
      name: `${t('editor.toolbar.areaLink')} (Ctrl+Shift+A)`,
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
      room = 560; // 300 + 5 × 44 = 520 fits, 6 buttons do not; undo, redo, lists and the link leave first
      act(() => resized());
      await waitFor(() => expect(within(toolbar).queryByRole('button', { name: t('editor.toolbar.undo') })).toBeNull());
      expect(toolbar.querySelectorAll('.mish-editor-tool')).toHaveLength(5);
      for (const name of ['bold', 'italic', 'underline', 'strike', 'code'])
        expect(tool(t(`editor.toolbar.${name}`))).toBeTruthy();
      // What moved is in "Další", in the row's order, and works from there.
      const u = userEvent.setup();
      await openMenu(u, t('editor.toolbar.more'));
      expect(screen.getAllByRole('menuitem', { hidden: true }).map(menuItemName)).toEqual(
        ['undo', 'redo', 'link', 'bulletList', 'orderedList'].map((name) => t(`editor.toolbar.${name}`)),
      );
      await closeMenu(u);
      act(() => ref.current!.focusBlock('p1'));
      select('chocholík');
      await choose(u, t('editor.toolbar.more'), t('editor.toolbar.bulletList'));
      expect(tiptap().isActive('bulletList')).toBe(true);
      // The overflow entry shows the state the button would.
      await openMenu(u, t('editor.toolbar.more'));
      expect(
        screen.getByRole('menuitem', {
          hidden: true,
          name: `${t('editor.toolbar.bulletList')} (${t('editor.toolbar.on')})`,
        }),
      ).toBeTruthy();
      await closeMenu(u);
      // Room again: everything is back in the row and "Další" is gone.
      room = 1000;
      act(() => resized());
      await waitFor(() => expect(tool(t('editor.toolbar.undo'))).toBeTruthy());
      expect(within(toolbar).queryByRole('button', { name: t('editor.toolbar.more') })).toBeNull();
      expect(toolbar.querySelectorAll('.mish-editor-tool')).toHaveLength(10);
    } finally {
      vi.unstubAllGlobals();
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
