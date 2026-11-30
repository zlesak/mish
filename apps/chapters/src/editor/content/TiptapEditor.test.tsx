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
const tool = (name: string) => within(screen.getByRole('toolbar')).getByRole('button', { name });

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
    // The caret inside the link: the toolbar shows it pressed and offers to remove it; asking again sends the link.
    select('chocholík');
    expect(tool(t('editor.toolbar.areaLink')).getAttribute('aria-pressed')).toBe('true');
    await userEvent.setup().click(tool(t('editor.toolbar.areaLink')));
    expect(onAreaLinkRequest).toHaveBeenLastCalledWith({ modelId: 'femur', textureId: 'mask', color: '#ff0000' });
  });

  it('an image needs its text for screen readers before it can be inserted (#49)', async () => {
    const { ref } = mount();
    await ready();
    act(() => ref.current!.focusBlock('p1'));
    const u = userEvent.setup();
    await u.click(tool(t('editor.toolbar.image')));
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
    await userEvent.setup().click(tool(t('editor.toolbar.table')));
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
    expect(tool(t('editor.toolbar.rowAdd'))).toBeTruthy();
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
    const frames = async () => {
      for (let i = 0; i < 2; i++) await act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
    };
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
});
