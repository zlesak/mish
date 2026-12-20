// #91: listing filters in the URL in both directions, Back restores the filter, unknown parameters are ignored,
// typing in the search box is one history entry; the date filter converts local days to UTC (R11).
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { countActive, parseFilters, toUtcDayRange, writeFilters } from '../../../src/patterns/FilterBar/filterState';
import { useBrowserSearchParams, useFilterState } from '../../../src/patterns/FilterBar/useFilterState';

const schema = {
  q: { kind: 'text' },
  scope: { kind: 'enum', values: ['all', 'mine', 'mine-drafts'], defaultValue: 'all' },
  author: { kind: 'value' },
  from: { kind: 'day' },
  to: { kind: 'day' },
  sort: { kind: 'enum', values: ['updated', 'name'], defaultValue: 'updated' },
} as const;

describe('parseFilters / writeFilters', () => {
  it('reads the URL, ignoring unknown parameters and invalid values', () => {
    const params = new URLSearchParams('q=femur&scope=mine&utm=x&sort=bogus&from=2026-02-30&to=2026-03-01');
    expect(parseFilters(schema, params)).toEqual({
      q: 'femur',
      scope: 'mine',
      author: '',
      from: '',
      to: '2026-03-01',
      sort: 'updated',
    });
  });

  it('writes only set, non-default values and keeps parameters it does not own', () => {
    const next = writeFilters(schema, { q: 'kost', scope: 'all', author: '' }, new URLSearchParams('author=a1&page=3'));
    expect(next.toString()).toBe('page=3&q=kost');
  });

  it('round-trips state → URL → state', () => {
    const values = {
      q: 'pánev',
      scope: 'mine-drafts',
      author: 'u-7',
      from: '2026-01-01',
      to: '',
      sort: 'name',
    } as const;
    expect(parseFilters(schema, writeFilters(schema, values, new URLSearchParams()))).toEqual(values);
  });

  it('counts active fields', () => {
    const values = parseFilters(schema, new URLSearchParams('author=u&from=2026-01-01'));
    expect(countActive(schema, values, ['scope', 'author', 'from', 'to'])).toBe(2);
  });
});

describe('toUtcDayRange (R11, I18N-006)', () => {
  it('1. 3. 2026 in Europe/Prague starts at 2026-02-28T23:00:00Z', () => {
    expect(toUtcDayRange('2026-03-01', '', 'Europe/Prague')).toEqual({ from: '2026-02-28T23:00:00.000Z' });
  });

  it('"to" ends with the last millisecond of the local day; empty days are left out', () => {
    expect(toUtcDayRange('', '2026-03-01', 'Europe/Prague')).toEqual({ to: '2026-03-01T22:59:59.999Z' });
    expect(toUtcDayRange('', '', 'Europe/Prague')).toEqual({});
  });
});

describe('useFilterState with the browser URL', () => {
  beforeEach(() => window.history.replaceState(null, '', '/models?story=1'));
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState(null, '', '/');
  });
  /** New history entries made through the adapter (history.length is not usable: Back in a test keeps forward entries). */
  const pushes = () => vi.spyOn(window.history, 'pushState');

  const setup = () =>
    renderHook(() => {
      const adapter = useBrowserSearchParams();
      return useFilterState(schema, adapter);
    });

  it('state → URL and URL → state', async () => {
    const { result } = setup();
    expect(result.current.values.scope).toBe('all');
    act(() => result.current.update({ scope: 'mine', author: 'u-1' }));
    expect(window.location.search).toBe('?story=1&scope=mine&author=u-1');

    act(() => {
      window.history.pushState(null, '', '/models?scope=mine-drafts&sort=name');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() =>
      expect(result.current.values).toMatchObject({ scope: 'mine-drafts', sort: 'name', author: '' }),
    );
  });

  it('Back restores the previous filter', async () => {
    const { result } = setup();
    act(() => result.current.update({ scope: 'mine' }));
    act(() => result.current.update({ from: '2026-03-01' }));
    expect(result.current.values).toMatchObject({ scope: 'mine', from: '2026-03-01' });

    act(() => window.history.back());
    await waitFor(() => expect(result.current.values).toMatchObject({ scope: 'mine', from: '' }));
    act(() => window.history.back());
    await waitFor(() => expect(result.current.values.scope).toBe('all'));
  });

  it('typing in the search box adds one history entry, not one per key', async () => {
    const { result } = setup();
    const pushed = pushes();
    for (const text of ['f', 'fe', 'fem', 'femu', 'femur'])
      act(() => result.current.update({ q: text }, { typing: true }));
    expect(result.current.values.q).toBe('femur');
    expect(pushed).toHaveBeenCalledTimes(1);

    // A choice after typing is its own entry; typing again starts a new one.
    act(() => result.current.update({ scope: 'mine' }));
    act(() => result.current.update({ q: 'femur k' }, { typing: true }));
    act(() => result.current.update({ q: 'femur ko' }, { typing: true }));
    expect(pushed).toHaveBeenCalledTimes(3);

    act(() => window.history.back());
    await waitFor(() => expect(result.current.values).toMatchObject({ q: 'femur', scope: 'mine' }));
    act(() => window.history.back());
    await waitFor(() => expect(result.current.values).toMatchObject({ q: 'femur', scope: 'all' }));
    act(() => window.history.back());
    await waitFor(() => expect(result.current.values.q).toBe(''));
  });

  it('changes made before the next render build on each other (a router may render later)', () => {
    const { result } = setup();
    const pushed = pushes();
    act(() => {
      result.current.update({ q: 'f' }, { typing: true });
      result.current.update({ q: 'fe' }, { typing: true });
      result.current.update({ scope: 'mine' });
    });
    expect(window.location.search).toBe('?story=1&q=fe&scope=mine');
    expect(pushed).toHaveBeenCalledTimes(2);
  });

  it('clear resets every field in one entry and keeps foreign parameters', () => {
    const { result } = setup();
    act(() => result.current.update({ q: 'x', scope: 'mine', from: '2026-01-02' }));
    const pushed = pushes();
    act(() => result.current.clear());
    expect(window.location.search).toBe('?story=1');
    expect(pushed).toHaveBeenCalledTimes(1);
    expect(result.current.activeCount(['scope', 'from'])).toBe(0);
  });
});
