// @vitest-environment jsdom
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { MemoryRouter, useLocation, useNavigationType } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FilterSchema } from '@mish/ui/filter-bar';
import { scopeMemory } from '../src/listing';
import { filterChips, useListing, useSeenAuthors } from '../src/useListing';

const schema = {
  q: { kind: 'text' },
  scope: { kind: 'enum', values: ['all', 'mine'], defaultValue: 'all' },
  author: { kind: 'values' },
  page: { kind: 'value' },
} as const satisfies FilterSchema;
const memory = scopeMemory('test', 'test.scope', ['all', 'mine'] as const);

function listing(url: string, enabled = true) {
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(MemoryRouter, { initialEntries: [url] }, children);
  return renderHook(
    () => ({
      list: useListing(schema, { path: '/things', scope: { enabled, ...memory } }),
      search: useLocation().search,
      navigation: useNavigationType(),
    }),
    { wrapper },
  ).result;
}

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

describe('useListing', () => {
  it('reads the page and links the others; the first page without a filter is the path itself', () => {
    const plain = listing('/things?page=3');
    expect(plain.current.list.page).toBe(3);
    expect(plain.current.list.pageHref(2)).toBe('?page=2');
    expect(plain.current.list.pageHref(1)).toBe('/things');
    cleanup();
    expect(listing('/things?q=a&page=3').current.list.pageHref(1)).toBe('?q=a');
  });

  it('a change goes back to the first page', () => {
    const result = listing('/things?page=3');
    act(() => result.current.list.update({ q: 'a' }));
    expect(result.current.search).toBe('?q=a');
  });

  it('applies the remembered scope once, in place of the entry, to a listing opened without one', () => {
    memory.rememberScope(localStorage, 'mine');
    const result = listing('/things');
    expect(result.current.search).toBe('?scope=mine');
    expect(result.current.navigation).toBe('REPLACE');
    act(() => result.current.list.setScope('all'));
    expect(result.current.search).toBe('');
    expect(memory.rememberedScope(localStorage)).toBe('all');
  });

  it('a remembered default leaves the address as it is, without a new entry', () => {
    memory.rememberScope(localStorage, 'all');
    const result = listing('/things');
    expect(result.current.search).toBe('');
    expect(result.current.navigation).toBe('POP');
  });

  it('leaves a scope of the URL and a viewer without the switch alone', () => {
    memory.rememberScope(localStorage, 'mine');
    expect(listing('/things?scope=all').current.search).toBe('?scope=all');
    cleanup();
    expect(listing('/things', false).current.search).toBe('');
  });

  it('says that a search over 200 characters is shortened, and nothing otherwise', () => {
    expect(listing('/things?q=a').current.list.searchNotice).toBeNull();
    cleanup();
    expect(listing(`/things?q=${'a'.repeat(201)}`).current.list.searchNotice).toContain('shortened');
  });
});

describe('useSeenAuthors', () => {
  type Item = { id?: string; name?: string | null };
  it('keeps the names of earlier answers and leaves out an element without an id or a name', () => {
    let seen: ReadonlyMap<string, string> = new Map();
    function Probe({ answer }: { answer: { elements: Item[] } | undefined }) {
      seen = useSeenAuthors(answer, (item) => [item.id, item.name]);
      return null;
    }
    const view = render(<Probe answer={undefined} />);
    expect(seen.size).toBe(0);
    view.rerender(<Probe answer={{ elements: [{ id: 'a', name: 'Alice' }, { id: 'n' }, { name: 'x' }] }} />);
    view.rerender(<Probe answer={{ elements: [{ id: 'b', name: 'Bart' }] }} />);
    view.rerender(<Probe answer={{} as { elements: Item[] }} />);
    expect([...seen]).toEqual([
      ['a', 'Alice'],
      ['b', 'Bart'],
    ]);
  });
});

describe('filterChips', () => {
  it('one chip per set criterion, one per value of a multi-value one, each removing only itself', () => {
    const update = vi.fn();
    const onRemove = vi.fn();
    const chips = filterChips<{ q: string; scope: string; author: readonly string[] }>(
      [
        { id: 'q', label: 'Search' },
        false,
        { id: 'scope', label: 'Mine', onRemove },
        { id: 'author', label: (id) => `Author ${id}` },
      ],
      { q: 'a', scope: 'mine', author: ['u1', 'u2'] },
      { update, removeLabel: (label) => `Remove ${label}` },
    );
    expect(chips.map((chip) => [chip.id, chip.label, chip.removeLabel])).toEqual([
      ['q', 'Search', 'Remove Search'],
      ['scope', 'Mine', 'Remove Mine'],
      ['author:u1', 'Author u1', 'Remove Author u1'],
      ['author:u2', 'Author u2', 'Remove Author u2'],
    ]);
    chips.forEach((chip) => chip.onRemove());
    expect(onRemove).toHaveBeenCalledOnce();
    expect(update.mock.calls).toEqual([[{ q: '' }], [{ author: ['u2'] }], [{ author: ['u1'] }]]);
  });
});

describe('useListing with an owner filter', () => {
  const owned = { ...schema, owner: { kind: 'values' } } as const satisfies FilterSchema;
  const list = (url: string) =>
    renderHook(
      () => ({
        list: useListing(owned, { path: '/things', scope: { enabled: true, ...memory } }),
        search: useLocation().search,
      }),
      {
        wrapper: ({ children }: { children: ReactNode }) =>
          createElement(MemoryRouter, { initialEntries: [url] }, children),
      },
    ).result;

  it('a chosen owner says whose: the scope reads as its default', () => {
    expect(list('/things?scope=mine&owner=dana').current.list.values.scope).toBe('all');
    cleanup();
    expect(list('/things?scope=mine').current.list.values.scope).toBe('mine');
  });

  it('choosing another scope drops the owner; the default one keeps it', () => {
    const result = list('/things?owner=dana');
    act(() => result.current.list.setScope('all'));
    expect(result.current.search).toBe('?owner=dana');
    act(() => result.current.list.setScope('mine'));
    expect(result.current.search).toBe('?scope=mine');
  });
});
