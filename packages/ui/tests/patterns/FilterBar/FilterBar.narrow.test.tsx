// On a narrow bar (under 40 rem) the row keeps the search and the filter icon; the quick switch and the sorting are on
// top of the open panel. A wide bar keeps them in the row.
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FilterBar } from '../../../src/patterns/FilterBar/FilterBar';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount(width: number) {
  class Observer {
    constructor(private readonly callback: () => void) {}
    observe() {
      this.callback();
    }
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', Observer);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width } as DOMRect);
  render(
    <FilterBar
      label="Filtry"
      search={{ label: 'Hledat', placeholder: 'Hledat', value: '', onChange: () => undefined }}
      scope={{
        label: 'Rozsah',
        options: [
          { id: 'all', label: 'Vše' },
          { id: 'mine', label: 'Moje' },
        ],
        value: 'all',
        onChange: () => undefined,
      }}
      sort={{
        label: 'Řadit',
        options: [{ id: 'name', label: 'Podle názvu' }],
        value: 'name',
        onChange: () => undefined,
      }}
      panel={{
        buttonLabel: 'Filtry',
        activeCount: 0,
        activeCountLabel: (n) => `${n}`,
        children: <p>pole</p>,
      }}
      resultCount="3"
    />,
  );
}

describe('FilterBar on a narrow bar', () => {
  it('moves the quick switch and the sorting into the panel', async () => {
    mount(360);
    const panel = document.querySelector<HTMLElement>('[id$="-panel"]')!;
    expect(within(panel).getByRole('group', { name: 'Rozsah', hidden: true })).toBeTruthy();
    expect(within(panel).getByRole('combobox', { name: 'Řadit', hidden: true })).toBeTruthy();
    expect(screen.getAllByRole('group', { name: 'Rozsah', hidden: true })).toHaveLength(1);
    // The icon button keeps its name for assistive technology.
    await userEvent.click(screen.getByRole('button', { name: 'Filtry' }));
    expect(screen.getByRole('button', { name: 'Vše' })).toBeTruthy();
  });

  it('keeps them in the row on a wide bar', () => {
    mount(900);
    const panel = document.querySelector<HTMLElement>('[id$="-panel"]')!;
    expect(within(panel).queryByRole('group', { name: 'Rozsah', hidden: true })).toBeNull();
    expect(screen.getByRole('group', { name: 'Rozsah' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Řadit' })).toBeTruthy();
  });
});
