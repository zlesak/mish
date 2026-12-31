// @vitest-environment jsdom
// The toolbar in a table where the row is narrow (#917). jsdom has no layout: every item of the row is 50 px wide.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { EditorToolbar, type ToolbarMenuItem, type ToolbarTool } from '../../../src/editor/content/EditorToolbar';
import { loadI18n } from '../../render';

let i18n: I18n;
beforeAll(async () => {
  i18n = await loadI18n();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const tools: ToolbarTool[] = ['bold', 'italic'].map((id) => ({
  id,
  group: 'inline',
  label: id,
  icon: 'bold',
  onPress() {},
}));

/** A row `width` px wide, its items `text` px each: the names of its items, and a way to move the caret into a table and out. */
function row(width: number) {
  let text = 50;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.querySelectorAll('select, button').length * text;
  });
  const rowAdd = vi.fn();
  const toolbar = (inTable: boolean) => {
    const tableItems: ToolbarMenuItem[] = [{ id: 'rowAdd', label: 'Přidat řádek', hidden: !inTable, onPress: rowAdd }];
    return (
      <I18nextProvider i18n={i18n}>
        <EditorToolbar
          ready
          tools={tools}
          blockType={{ value: 'p', options: [], onChange() {} }}
          insertItems={[]}
          tableItems={tableItems}
        />
      </I18nextProvider>
    );
  };
  const view = render(toolbar(false));
  return {
    rowAdd,
    textSize: (px: number) => (text = px),
    enterTable: (inTable = true) => view.rerender(toolbar(inTable)),
    names: () =>
      [...screen.getByRole('toolbar').querySelectorAll('select, button')].map(
        (el) => el.getAttribute('aria-label') ?? el.textContent,
      ),
  };
}

it('#917: in a narrow row the table tools lead "Další" and the row stays as outside the table', async () => {
  const user = userEvent.setup();
  // Room for the block type, "Vložit" and "Další" only.
  const { names, enterTable, rowAdd } = row(150);
  const outside = names();
  expect(outside).toEqual(['Typ bloku', 'Vložit', 'Další']);

  enterTable();
  expect(names()).toEqual(outside);
  await user.click(screen.getByRole('button', { name: 'Další' }));
  const items = within(await screen.findByRole('menu')).getAllByRole('menuitem');
  expect(items.map((item) => item.textContent)).toEqual(['Přidat řádek', 'bold', 'italic']);
  await user.click(items[0]!);
  expect(rowAdd).toHaveBeenCalledOnce();

  enterTable(false);
  expect(names()).toEqual(outside);
});

it('#917: where the whole row fits, "Úpravy tabulky" has its own button, whose room is kept outside a table', () => {
  const { names, enterTable } = row(400);
  const kept = screen.getByText('Úpravy tabulky').closest('[data-tool-wrap]');
  expect(screen.queryByRole('button', { name: 'Úpravy tabulky' })).toBeNull();
  expect(kept?.hasAttribute('inert')).toBe(true);
  // The room is none of the row's items: End goes to "Vložit".
  screen.getByRole('button', { name: 'bold' }).focus();
  fireEvent.keyDown(screen.getByRole('toolbar'), { key: 'End' });
  expect(document.activeElement?.textContent).toBe('Vložit');

  enterTable();
  expect(screen.getByRole('button', { name: 'Úpravy tabulky' }).closest('[data-tool-wrap]')).toBe(kept);
  expect(names()).toEqual(['Typ bloku', 'bold', 'italic', 'Vložit', 'Úpravy tabulky']);
});

it('#917: where only the table tools do not fit, "Další" stands outside a table too and nothing moves', () => {
  // Room for everything but one of the five items.
  const { names, enterTable } = row(200);
  const outside = names();
  expect(outside).toEqual(['Typ bloku', 'bold', 'Vložit', 'Další']);
  enterTable();
  expect(names()).toEqual(outside);
});

it('#917: a change of the text size alone, seen in the words of its menus, is measured again', () => {
  let measured = () => {};
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        measured = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  let words = 66;
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => words);
  const { names, textSize } = row(200);
  act(() => measured());
  expect(names()).toEqual(['Typ bloku', 'bold', 'Vložit', 'Další']);
  textSize(62);
  words = 82;
  act(() => measured());
  expect(names()).toEqual(['Typ bloku', 'Vložit', 'Další']);
});
