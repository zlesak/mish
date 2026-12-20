// #449: a narrow bar without a "Filtry" panel (a student's course listing: search and sorting only) cannot move the
// sorting into a panel. Its row wraps instead, so the search keeps a usable width on a phone; bars with a panel (and
// the #448 addon bars) keep their layout.
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FilterBar } from '../../../src/patterns/FilterBar/FilterBar';
import styles from '../../../src/patterns/FilterBar/FilterBar.module.css';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function mount(width: number, withPanel: boolean) {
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
      label="Filtry kurzů"
      search={{ label: 'Hledat', value: '', onChange: () => undefined }}
      sort={{
        label: 'Řadit',
        options: [{ id: 'name', label: 'Podle názvu' }],
        value: 'name',
        onChange: () => undefined,
      }}
      {...(withPanel
        ? { panel: { buttonLabel: 'Filtry', activeCount: 0, activeCountLabel: (n: number) => `${n}`, children: null } }
        : {})}
      resultCount="3"
    />,
  );
  return screen.getByRole('searchbox', { name: 'Hledat' }).parentElement!.parentElement!;
}

describe('FilterBar without a panel on a narrow bar (#449)', () => {
  it('keeps the sorting in the bar (there is no panel to move it to) and marks the row to wrap', () => {
    const row = mount(320, false);
    expect(row.className).toContain(styles.rowNoPanel);
    const sort = screen.getByRole('combobox', { name: 'Řadit' });
    expect(row.contains(sort)).toBe(true);
    expect(screen.queryByRole('button', { name: 'Filtry' })).toBeNull();
  });

  it('a bar with a panel is not marked: its sorting moves into the panel as before', () => {
    const row = mount(320, true);
    expect(row.className).not.toContain(styles.rowNoPanel);
    expect(row.contains(screen.getByRole('combobox', { name: 'Řadit', hidden: true }))).toBe(false);
  });
});

// jsdom has no layout: the wrap rule is checked in the stylesheet (comments stripped first).
const css = fs
  .readFileSync(path.join(import.meta.dirname, '../../../src/patterns/FilterBar/FilterBar.module.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const narrowRules = (() => {
  const match = /@container\s*\(width < 40rem\)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/.exec(css);
  return [...(match?.[1] ?? '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, declarations]) => ({
    selector: selector!.trim(),
    declarations: declarations!.replace(/\s+/g, ' ').trim(),
  }));
})();

describe('FilterBar without a panel, stylesheet (#449)', () => {
  it('under 40 rem its row wraps: the search on the first line, the sorting below at full width', () => {
    expect(narrowRules).toEqual(
      expect.arrayContaining([
        { selector: '.rowNoPanel', declarations: 'flex-wrap: wrap;' },
        { selector: '.rowNoPanel > .search', declarations: 'flex-basis: 100%;' },
        { selector: '.rowNoPanel > .end', declarations: 'flex: 1 1 100%;' },
      ]),
    );
  });

  it('the plain narrow row still does not wrap (bars with a panel keep one row)', () => {
    expect(narrowRules).toEqual(expect.arrayContaining([{ selector: '.row', declarations: 'flex-wrap: nowrap;' }]));
  });
});
