// #448: a listing may put a small control right after the search field, in the same row (the chapters' "i v obsahu").
// Without it the row is the search, the quick switch and the end controls, as before.
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { FilterBar } from './FilterBar';

afterEach(cleanup);

const bar = (searchAddon?: ReactNode) => (
  <FilterBar
    label="Filtry kapitol"
    search={{ label: 'Hledat', value: '', onChange: () => {} }}
    sort={{ label: 'Řadit', options: [{ id: 'name', label: 'Podle názvu' }], value: 'name', onChange: () => {} }}
    resultCount="3"
    {...(searchAddon === undefined ? {} : { searchAddon })}
  />
);

describe('FilterBar searchAddon (#448)', () => {
  it('renders the addon in the search row, right after the search field', () => {
    render(bar(<input type="checkbox" aria-label="Hledat i v obsahu kapitol" />));
    const search = screen.getByRole('searchbox', { name: 'Hledat' });
    const addon = screen.getByRole('checkbox', { name: 'Hledat i v obsahu kapitol' });
    const searchBox = search.parentElement!;
    const row = searchBox.parentElement!;
    expect(row.contains(addon)).toBe(true);
    // The next element of the row after the search box holds the addon.
    expect(searchBox.nextElementSibling?.contains(addon)).toBe(true);
    // In the tab order it comes right after the search field, before the sorting.
    const order = [...row.querySelectorAll('input, select, button')];
    expect(order.indexOf(addon)).toBe(order.indexOf(search) + 1);
  });

  it('renders nothing extra without it', () => {
    render(bar());
    const searchBox = screen.getByRole('searchbox', { name: 'Hledat' }).parentElement!;
    const row = searchBox.parentElement!;
    expect(row.children).toHaveLength(2);
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
});

// jsdom has no layout: the wrap rule is checked in the stylesheet (comments stripped first).
const css = fs
  .readFileSync(path.join(import.meta.dirname, 'FilterBar.module.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const containerBlocks = [...css.matchAll(/@container\s*\(([^)]*)\)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)].map(
  ([, condition, body]) => ({
    condition: condition!.trim(),
    rules: [...body!.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, declarations]) => ({
      selector: selector!.trim(),
      declarations: declarations!.replace(/\s+/g, ' ').trim(),
    })),
  }),
);

describe('FilterBar searchAddon stylesheet (#448)', () => {
  it('under 28 rem a bar with an addon wraps: the search takes the whole first line', () => {
    const block = containerBlocks.find((b) => b.condition === 'width < 28rem');
    expect(block, 'an @container (width < 28rem) block').toBeTruthy();
    expect(block!.rules).toEqual([
      { selector: '.row:has(> .searchAddon)', declarations: 'flex-wrap: wrap;' },
      { selector: '.row:has(> .searchAddon) > .search', declarations: 'flex-basis: 100%;' },
    ]);
  });

  it("the wrap is the addon's only: no other rule outside :has(> .searchAddon) changes .row or .search for it", () => {
    const addonRules = containerBlocks.flatMap((b) => b.rules).filter((r) => r.selector.includes('searchAddon'));
    expect(addonRules.every((r) => r.selector.startsWith('.row:has(> .searchAddon)'))).toBe(true);
  });
});
