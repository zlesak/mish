// @vitest-environment jsdom
// "By subchapter" as the author sees it (CH-060): the choice of the two ways, the list, Previous/Next and the notices.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
// The menu of a row loads on its first press; transforming it then could outlast the wait for its items.
await import('@mish/ui/menu');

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
afterEach(() => {
  cleanup();
  marked = {};
});

const doc: ChapterContent = {
  blocks: [
    { id: 'i', type: 'paragraph', data: { text: 'Uvodni veta' } },
    { id: 'a', type: 'header', data: { text: 'Alfa', level: 1 } },
    { id: 'a1', type: 'paragraph', data: { text: 'prvni' } },
    { id: 'b', type: 'header', data: { text: 'Beta', level: 1 } },
  ],
};

function mount(start = true) {
  startsByPart = start;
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
        head={<p>model kapitoly</p>}
        thumbs={new Map([['b', { modelId: 'femur' }]])}
        {...marked}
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

let startsByPart = false;
/** The marks of the list, for the test that looks at them: they are part of a row's name. */
let marked: { faulty?: Set<string>; warned?: Set<string> } = {};
const ready = async () => {
  await waitFor(() => expect(document.querySelector('[data-editor-ready="true"]')).not.toBeNull());
  // The list is a chunk of its own, loaded when it is first shown.
  if (startsByPart) await screen.findByRole('button', { name: '1. Alfa' });
};
const tiptap = () => (document.querySelector('.ProseMirror') as HTMLElement & { editor: Editor }).editor;
const shown = () =>
  [...document.querySelector('.ProseMirror')!.children]
    .filter((el) => !el.hasAttribute('hidden'))
    .map((el) => el.textContent);
const list = () => within(screen.getByRole('navigation', { name: 'Podkapitoly' }));
const button = (name: string | RegExp) => screen.getByRole('button', { name });
/** A step of a subchapter's menu. */
async function choose(user: ReturnType<typeof userEvent.setup>, row: string | RegExp, item: string | RegExp) {
  await user.click(list().getByRole('button', { name: typeof row === 'string' ? `Možnosti: ${row}` : row }));
  await user.click(await screen.findByRole('menuitem', { name: item }));
}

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

  it('switches between the two ways from the choice in the outline, keeping the document', async () => {
    const user = userEvent.setup();
    const { onByPartChange } = mount(false);
    await ready();
    // The outline stands in both ways of editing, with what belongs to the part the caret is in.
    expect(await screen.findByRole('navigation', { name: 'Podkapitoly' })).toBeDefined();
    expect(screen.getByText('vedle')).toBeDefined();
    act(() => {
      tiptap().commands.insertContentAt(tiptap().state.doc.content.size - 1, ' dal');
    });
    await user.click(button('Po podkapitolách'));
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
    await choose(user, '1. Alfa', 'Smazat podkapitolu');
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
    await choose(user, '2. Beta', 'Smazat podkapitolu');
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Smazáno'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Smazáno: 2. Beta');
  });

  it('adds, moves and renames from the list, and says what a new heading did', async () => {
    const user = userEvent.setup();
    mount();
    await ready();
    await user.click(list().getByRole('button', { name: '2. Beta' }));
    await choose(user, '2. Beta', /^Posunout nahoru/);
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Přesunuto: 1. Beta'));
    expect(list().getByRole('button', { name: '1. Beta' }).getAttribute('aria-current')).toBe('true');
    // The focus comes to the moved row a frame later and would close a menu opened before it.
    await waitFor(() => expect(document.activeElement).toBe(button('Možnosti: 1. Beta')));
    await choose(user, '1. Beta', 'Přejmenovat');
    await waitFor(() => expect(tiptap().state.selection.empty).toBe(false));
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

  const names = () =>
    list()
      .getAllByRole('button', { name: /^\d\. / })
      .map((b) => b.textContent);

  it('moves with Alt+arrows on the focused subchapter, keeps the keyboard on it and takes the move back', async () => {
    const user = userEvent.setup();
    mount();
    await ready();
    await user.click(list().getByRole('button', { name: '1. Alfa' }));
    const alfa = list().getByRole('button', { name: '1. Alfa' });
    await waitFor(() => expect(document.activeElement).toBe(alfa));
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
    expect(names()).toEqual(['1. Beta', '2. Alfa']);
    await waitFor(() => expect(document.activeElement).toBe(list().getByRole('button', { name: '2. Alfa' })));
    expect(screen.getByRole('status').textContent).toContain('Přesunuto: 2. Alfa');
    // Its text went with it and it stays the shown one.
    expect(shown()).toEqual(['Alfa', 'prvni']);
    await user.click(button('Vrátit zpět'));
    expect(names()).toEqual(['1. Alfa', '2. Beta']);
    expect(shown()).toEqual(['Alfa', 'prvni']);
    expect(screen.getByRole('status').textContent).toBe('Přesunuto: 1. Alfa');
    // At the end of the list the key does nothing.
    await user.click(list().getByRole('button', { name: '1. Alfa' }));
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}');
    expect(names()).toEqual(['1. Alfa', '2. Beta']);
  });

  it('moves and deletes one that is not shown without leaving the shown one', async () => {
    const user = userEvent.setup();
    mount();
    await ready();
    await user.click(list().getByRole('button', { name: '1. Alfa' }));
    await choose(user, '2. Beta', /^Posunout nahoru/);
    await waitFor(() => expect(names()).toEqual(['1. Beta', '2. Alfa']));
    expect(shown()).toEqual(['Alfa', 'prvni']);
    await waitFor(() => expect(document.activeElement).toBe(button('Možnosti: 1. Beta')));
    await choose(user, '1. Beta', 'Smazat podkapitolu');
    await waitFor(() => expect(names()).toEqual(['1. Alfa']));
    expect(shown()).toEqual(['Alfa', 'prvni']);
  });

  it('what is typed right after a move or a deletion is a step of its own', async () => {
    const user = userEvent.setup();
    mount();
    await ready();
    await user.click(list().getByRole('button', { name: '1. Alfa' }));
    await waitFor(() => expect(document.activeElement).toBe(list().getByRole('button', { name: '1. Alfa' })));
    const type = () =>
      act(() => {
        tiptap().commands.insertContent('x');
      });
    const undo = () =>
      act(() => {
        tiptap().commands.undo();
      });
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
    const moved = shown();
    type();
    expect(shown()).not.toEqual(moved);
    undo();
    expect(shown()).toEqual(moved);
    expect(names()).toEqual(['1. Beta', '2. Alfa']);
    await choose(user, '1. Beta', 'Smazat podkapitolu');
    await waitFor(() => expect(names()).toEqual(['1. Alfa']));
    type();
    undo();
    expect(shown()).toEqual(moved);
    expect(names()).toEqual(['1. Alfa']);
  });

  it('a move taken back opens the subchapter the words name', async () => {
    const user = userEvent.setup();
    mount();
    await ready();
    await user.click(list().getByRole('button', { name: '1. Alfa' }));
    await choose(user, '2. Beta', /^Posunout nahoru/);
    await waitFor(() => expect(names()).toEqual(['1. Beta', '2. Alfa']));
    expect(shown()).toEqual(['Alfa', 'prvni']);
    await user.click(button('Vrátit zpět'));
    expect(screen.getByRole('status').textContent).toBe('Přesunuto: 2. Beta');
    expect(shown()).toEqual(['Beta']);
  });

  it('is dragged by its grip to another place; Escape leaves it where it was', async () => {
    mount();
    await ready();
    await userEvent.click(list().getByRole('button', { name: '1. Alfa' }));
    const grips = () => [...document.querySelectorAll<HTMLElement>('[data-drag-handle]')];
    const boxes = () =>
      [...document.querySelectorAll<HTMLElement>('[data-part]')].forEach((row, i) => {
        row.getBoundingClientRect = () => new DOMRect(0, 100 + i * 50, 200, 40);
      });
    const drag = (y: number, end: () => void) => {
      boxes();
      fireEvent.pointerDown(grips()[0]!, { button: 0, pointerId: 1, clientY: 120 });
      fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, clientY: y });
      end();
    };
    act(() => drag(400, () => fireEvent.keyDown(window, { key: 'Escape' })));
    expect(names()).toEqual(['1. Alfa', '2. Beta']);
    act(() => drag(400, () => fireEvent.pointerUp(window, { pointerId: 1 })));
    expect(names()).toEqual(['1. Beta', '2. Alfa']);
    expect(document.querySelector('[data-drop], [data-dragging]')).toBeNull();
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
    await choose(user, /^Možnosti: 2/, 'Smazat podkapitolu');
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

describe('the outline of the chapter (CH-060)', () => {
  const row = (key: string) => document.querySelector<HTMLElement>(`.mish-parts-row[data-key="${key}"]`)!;
  const narrow = () =>
    vi.stubGlobal('matchMedia', (media: string) => ({
      media,
      matches: media === '(width < 64rem)',
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
  afterEach(() => vi.unstubAllGlobals());

  it('in the whole chapter lists the subchapters, with their pictures and what belongs to the caret', async () => {
    const user = userEvent.setup();
    mount(false);
    await ready();
    await screen.findByRole('navigation', { name: 'Podkapitoly' });
    expect(screen.getByRole('heading', { level: 2, name: 'Osnova' })).toBeDefined();
    expect(screen.getByText('model kapitoly')).toBeDefined();
    expect(row('b').querySelector('.mish-parts-thumb')).not.toBeNull();
    expect(row('a').querySelector('.mish-parts-thumb')).toBeNull();
    await user.click(list().getByRole('button', { name: '2. Beta' }));
    expect(within(row('b')).getByText('vedle')).toBeDefined();
    expect(shown()).toHaveLength(4);
  });

  it('marks what is broken, or else what has a warning, in words too', async () => {
    marked = { faulty: new Set(['a']), warned: new Set(['a', 'b']) };
    mount(false);
    await ready();
    await screen.findByRole('navigation', { name: 'Podkapitoly' });
    const marks = (key: string) =>
      within(row(key))
        .queryAllByRole('img')
        .map((el) => el.getAttribute('aria-label'));
    expect(marks('a')).toEqual(['Chyba']);
    expect(marks('b')).toEqual(['Upozornění']);
  });

  it.each([
    ['by subchapter', true],
    ['in the whole chapter', false],
  ])('takes a deletion back at the place of the deleted row, and a move at the moved one (%s)', async (_, start) => {
    const user = userEvent.setup();
    mount(start);
    await ready();
    await screen.findByRole('navigation', { name: 'Podkapitoly' });
    const inList = () => [...document.querySelectorAll('.mish-parts-list > li')];
    await choose(user, '1. Alfa', 'Smazat podkapitolu');
    const dialog = await screen.findByRole('dialog', { name: 'Smazat podkapitolu?' });
    await user.click(within(dialog).getByRole('button', { name: 'Smazat podkapitolu' }));
    // After the introduction, where Alfa was; the only way back, with the keyboard on it.
    const back = button('Vrátit zpět');
    expect(inList().findIndex((li) => li.contains(back))).toBe(1);
    await waitFor(() => expect(document.activeElement).toBe(back));
    expect(screen.getAllByRole('status').some((el) => el.textContent?.includes('Smazáno: 1. Alfa'))).toBe(true);
    await user.click(back);
    expect(list().getByRole('button', { name: '1. Alfa' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Vrátit zpět' })).toBeNull();

    await choose(user, '2. Beta', /^Posunout nahoru/);
    expect(await within(row('b')).findByRole('button', { name: 'Vrátit zpět' })).toBeDefined();
  });

  it.each([
    ['by subchapter', true],
    ['in the whole chapter', false],
  ])('stops saying a deletion or a move with the first change of the text (%s)', async (_, start) => {
    const user = userEvent.setup();
    mount(start);
    await ready();
    await screen.findByRole('navigation', { name: 'Podkapitoly' });
    const said = () =>
      screen
        .queryAllByRole('status')
        .map((el) => el.textContent)
        .join(' ');
    const type = () =>
      act(() => {
        tiptap().commands.insertContent('x');
      });
    await choose(user, '2. Beta', 'Smazat podkapitolu');
    expect(said()).toContain('Smazáno: 2. Beta');
    // Brought back by the keyboard, not by the offer.
    act(() => {
      tiptap().commands.undo();
    });
    expect(said()).not.toContain('Smazáno');
    expect(screen.queryByRole('button', { name: 'Vrátit zpět' })).toBeNull();

    await choose(user, '2. Beta', /^Posunout nahoru/);
    expect(said()).toContain('Přesunuto: 1. Beta');
    type();
    expect(said()).not.toContain('Přesunuto');
    expect(screen.queryByRole('button', { name: 'Vrátit zpět' })).toBeNull();

    // The typing went into the name of the moved one.
    await choose(user, /^Možnosti: 1\. /, /^Posunout dolů/);
    await user.click(button('Vrátit zpět'));
    expect(said()).toMatch(/Přesunuto: 1\. /);
    type();
    expect(said()).not.toContain('Přesunuto');
  });

  it('takes a move back at the moved row', async () => {
    const user = userEvent.setup();
    mount();
    await ready();
    await choose(user, '2. Beta', /Posunout nahoru/);
    await user.click(await within(row('b')).findByRole('button', { name: 'Vrátit zpět' }));
    expect(list().getByRole('button', { name: '2. Beta' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Vrátit zpět' })).toBeNull();
  });

  it('in a narrow window is a panel, which closes when a subchapter is opened, and the caret is in its text', async () => {
    narrow();
    const user = userEvent.setup();
    const { onPartChange } = mount();
    await waitFor(() => expect(document.querySelector('[data-outline-toggle]')).not.toBeNull());
    const toggle = document.querySelector<HTMLElement>('[data-outline-toggle]')!;
    expect(screen.queryByRole('navigation', { name: 'Podkapitoly' })).toBeNull();
    expect(screen.getByText('model kapitoly')).toBeDefined();
    await user.click(toggle);
    await screen.findByRole('dialog', { name: 'Osnova' });
    await user.click(list().getByRole('button', { name: '2. Beta' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(onPartChange).toHaveBeenLastCalledWith('b'));
    const text = tiptap().view.dom;
    await waitFor(() => expect(document.activeElement).toBe(text));
    // Beta has nothing under its heading: the caret stays at the end of its name.
    expect(tiptap().state.selection.$from.parent.textContent).toBe('Beta');
    // No phone keyboard by itself; a press in the text brings it.
    expect(text.getAttribute('inputmode')).toBe('none');
    fireEvent.pointerDown(text);
    expect(text.hasAttribute('inputmode')).toBe(false);
  });

  it('a subchapter chosen in the panel takes the caret to the start of its text', async () => {
    narrow();
    const user = userEvent.setup();
    mount();
    await waitFor(() => expect(document.querySelector('[data-outline-toggle]')).not.toBeNull());
    await user.click(document.querySelector<HTMLElement>('[data-outline-toggle]')!);
    await screen.findByRole('dialog', { name: 'Osnova' });
    await user.click(list().getByRole('button', { name: '1. Alfa' }));
    await waitFor(() => expect(document.activeElement).toBe(tiptap().view.dom));
    const { $from } = tiptap().state.selection;
    expect([$from.parent.textContent, $from.parentOffset]).toEqual(['prvni', 0]);
  });

  it('asked for in a wide window does not open by itself when the window gets narrow', async () => {
    let matches = false;
    const listeners = new Set<() => void>();
    vi.stubGlobal('matchMedia', (media: string) => ({
      media,
      get matches() {
        return matches && media === '(width < 64rem)';
      },
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    }));
    const { ref } = mount();
    await ready();
    act(() => ref.current!.showOutline());
    act(() => {
      matches = true;
      listeners.forEach((listener) => listener());
    });
    await waitFor(() => expect(document.querySelector('[data-outline-toggle]')).not.toBeNull());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens the panel of a narrow window when asked', async () => {
    narrow();
    const { ref } = mount();
    await waitFor(() => expect(document.querySelector('[data-outline-toggle]')).not.toBeNull());
    act(() => ref.current!.showOutline());
    expect(await screen.findByRole('dialog', { name: 'Osnova' })).toBeDefined();
  });
});
