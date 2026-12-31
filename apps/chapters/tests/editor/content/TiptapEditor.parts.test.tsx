// @vitest-environment jsdom
// "By subchapter" as the author sees it (CH-060): the choice of the two ways, the list, Previous/Next and the notices.
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef, useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Editor } from '@tiptap/core';
import type { ChapterContent } from '@mish/content';
import { showToast } from '@mish/ui/toast';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { loadI18n } from '../../render';
import type { ContentEditorHandle } from '../../../src/editor/adapter';

vi.mock('@mish/ui/toast', async (original) => ({ ...(await original<object>()), showToast: vi.fn() }));

const { TiptapEditor } = await import('../../../src/editor/content/TiptapEditor');
await import('../../../src/editor/content/Dialogs');

let i18n: I18n;
beforeAll(async () => {
  i18n = await loadI18n();
  // jsdom has no layout.
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () =>
    ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
  document.elementFromPoint = () => null;
  window.scrollBy = () => undefined;
});
afterEach(cleanup);

const doc: ChapterContent = {
  blocks: [
    { id: 'i', type: 'paragraph', data: { text: 'Uvodni veta' } },
    { id: 'a', type: 'header', data: { text: 'Alfa', level: 1 } },
    { id: 'a1', type: 'paragraph', data: { text: 'prvni' } },
    { id: 'b', type: 'header', data: { text: 'Beta', level: 1 } },
  ],
};

function mount(start = true) {
  const ref = createRef<ContentEditorHandle>();
  const onPartChange = vi.fn();
  const onByPartChange = vi.fn();
  function Page() {
    const [byPart, setByPart] = useState(start);
    return (
      <TiptapEditor
        ref={ref}
        initial={doc}
        label="Obsah kapitoly"
        onChange={() => undefined}
        onAreaLinkRequest={() => undefined}
        onError={() => undefined}
        byPart={byPart}
        onByPartChange={(next) => {
          onByPartChange(next);
          setByPart(next);
        }}
        onPartChange={onPartChange}
        aside={<p>vedle</p>}
      />
    );
  }
  render(
    <I18nextProvider i18n={i18n}>
      <Page />
    </I18nextProvider>,
  );
  return { ref, onPartChange, onByPartChange };
}

const ready = () => waitFor(() => expect(document.querySelector('[data-editor-ready="true"]')).not.toBeNull());
const tiptap = () => (document.querySelector('.ProseMirror') as HTMLElement & { editor: Editor }).editor;
const shown = () =>
  [...document.querySelector('.ProseMirror')!.children]
    .filter((el) => !el.hasAttribute('hidden'))
    .map((el) => el.textContent);
const list = () => within(screen.getByRole('navigation', { name: 'Podkapitoly' }));
const button = (name: string | RegExp) => screen.getByRole('button', { name });

describe('editing by subchapter', () => {
  it('starts with the introduction, its list and what stands beside', async () => {
    const { onPartChange } = mount();
    await ready();
    // The list is drawn a render after the editor says it is ready.
    await waitFor(() => expect(onPartChange).toHaveBeenLastCalledWith(''));
    expect(shown()).toEqual(['Uvodni veta']);
    expect(list().getByRole('button', { name: 'Úvod kapitoly', current: true })).toBeDefined();
    expect(list().getByRole('button', { name: '1. Alfa' })).toBeDefined();
    expect(screen.getByText('vedle')).toBeDefined();
  });

  it('switches between the two ways from the choice and from the toolbar, keeping the document', async () => {
    const user = userEvent.setup();
    const { onByPartChange } = mount(false);
    await ready();
    expect(screen.queryByRole('navigation', { name: 'Podkapitoly' })).toBeNull();
    expect(screen.queryByText('vedle')).toBeNull();
    act(() => {
      tiptap().commands.insertContentAt(tiptap().state.doc.content.size - 1, ' dal');
    });
    await user.click(screen.getAllByRole('button', { name: 'Po podkapitolách' })[0]!);
    expect(onByPartChange).toHaveBeenLastCalledWith(true);
    // The caret was in Beta: it is the one shown.
    act(() => {
      tiptap().commands.focus();
    });
    expect(shown()).toHaveLength(1);
    await user.click(button('Celá kapitola'));
    expect(shown()).toEqual(['Uvodni veta', 'Alfa', 'prvni', 'Beta dal']);
  });

  it('walks with Previous and Next and opens one from the list', async () => {
    const user = userEvent.setup();
    const { onPartChange } = mount();
    await ready();
    expect(button('Předchozí').hasAttribute('disabled')).toBe(true);
    await user.click(button('Další: 1. Alfa'));
    expect(shown()).toEqual(['Alfa', 'prvni']);
    expect(onPartChange).toHaveBeenLastCalledWith('a');
    await user.click(list().getByRole('button', { name: '2. Beta' }));
    expect(shown()).toEqual(['Beta']);
    expect(button('Další').hasAttribute('disabled')).toBe(true);
    await user.click(button('Předchozí: 1. Alfa'));
    expect(shown()).toEqual(['Alfa', 'prvni']);
  });

  it('asks before deleting a subchapter with text and takes the deletion back', async () => {
    const user = userEvent.setup();
    mount();
    await ready();
    await user.click(list().getByRole('button', { name: '1. Alfa' }));
    await user.click(button('Smazat: 1. Alfa'));
    const dialog = await screen.findByRole('dialog', { name: 'Smazat podkapitolu?' });
    await user.click(within(dialog).getByRole('button', { name: 'Smazat podkapitolu' }));
    expect(screen.getByRole('status').textContent).toContain('Smazáno: 1. Alfa');
    expect(shown()).toEqual(['Uvodni veta']);
    await user.click(button('Vrátit zpět'));
    expect(shown()).toEqual(['Alfa', 'prvni']);
  });

  it('deletes a subchapter with a name only at once', async () => {
    const user = userEvent.setup();
    mount();
    await ready();
    await user.click(list().getByRole('button', { name: '2. Beta' }));
    await user.click(button('Smazat: 2. Beta'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Smazáno: 2. Beta');
  });

  it('adds, moves and renames from the list, and says what a new heading did', async () => {
    const user = userEvent.setup();
    mount();
    await ready();
    await user.click(list().getByRole('button', { name: '2. Beta' }));
    await user.click(button('Posunout nahoru: 2. Beta'));
    expect(list().getByRole('button', { name: '1. Beta' }).getAttribute('aria-current')).toBe('true');
    expect(screen.getByRole('status').textContent).toBe('Přesunuto: 1. Beta');
    await user.click(button('Přejmenovat: 1. Beta'));
    const { from, to } = tiptap().state.selection;
    expect(tiptap().state.doc.textBetween(from, to)).toBe('Beta');
    await user.click(button('Přidat podkapitolu'));
    expect(list().getByRole('button', { name: /^2\. / })).toBeDefined();
    act(() => {
      tiptap().commands.insertContent('Gama');
    });
    expect(list().getByRole('button', { name: '2. Gama', current: true })).toBeDefined();
    // A heading typed inside it starts the next one.
    act(() => {
      tiptap().commands.focus(tiptap().state.selection.$from.after() + 1);
      tiptap().commands.setHeading({ level: 1 });
    });
    expect(screen.getByRole('status').textContent).toBe('Začala nová podkapitola.');
  });

  it('opens the subchapter of a block asked for', async () => {
    const { ref } = mount();
    await ready();
    act(() => ref.current!.focusBlock('a1'));
    expect(shown()).toEqual(['Alfa', 'prvni']);
    act(() => ref.current!.showBlock('b'));
    expect(shown()).toEqual(['Beta']);
    act(() => ref.current!.showBlock(''));
    expect(shown()).toEqual(['Uvodni veta']);
  });

  it('keeps the keyboard on the way back after deleting, and says what it refuses', async () => {
    const user = userEvent.setup();
    mount();
    await ready();
    await user.click(list().getByRole('button', { name: '2. Beta' }));
    await user.click(list().getByRole('button', { name: /^Smazat: / }));
    await waitFor(() => expect(document.activeElement).toBe(button('Vrátit zpět')));
    act(() => {
      tiptap().commands.setTextSelection(tiptap().state.doc.content.size - 1);
      tiptap().commands.joinForward();
      tiptap().commands.focus('start');
    });
    await user.click(list().getByRole('button', { name: '1. Alfa' }));
    act(() => {
      tiptap().commands.setTextSelection(tiptap().state.selection.$from.start());
      tiptap().commands.joinBackward();
    });
    expect(showToast).toHaveBeenCalledWith({ tone: 'info', title: expect.stringContaining('mimo zobrazenou část') });
  });

  it('puts a table from the menu under the heading the caret is in', async () => {
    const user = userEvent.setup();
    mount();
    await ready();
    await user.click(list().getByRole('button', { name: '1. Alfa' }));
    act(() => {
      tiptap().commands.focus();
    });
    await user.click(button(/^Vložit/));
    await user.click(await screen.findByRole('menuitem', { hidden: true, name: /^Tabulka/ }));
    const texts = tiptap().state.doc.content.content.map((node) => node.type.name);
    expect(texts.slice(1, 4)).toEqual(['heading', 'table', 'caption']);
  });
});
