import { describe, expect, it } from 'vitest';
import { parseFilters, writeFilters } from '@mish/ui/filter-bar';
import { filterSchema, listParams, pageOf, rememberScope, rememberedScope, SCOPE_STORAGE_KEY } from './filters';

const values = (query: string) => parseFilters(filterSchema, new URLSearchParams(query));
const teacher = { userId: 'alice-sub', isTeacher: true };
const student = { userId: 'bart-sub', isTeacher: false };

describe('models listing filters (#91)', () => {
  it('the plain listing: first page, sorted by name, nothing else', () => {
    expect(listParams(values(''), teacher)).toEqual({ page: 0, size: 20, sortBy: 'name', sortDir: 'asc' });
  });

  it('Moje = owner is me; Moje koncepty = my drafts (#57)', () => {
    expect(listParams(values('rozsah=mine'), teacher)).toMatchObject({ ownerId: 'alice-sub' });
    expect(listParams(values('rozsah=mine'), teacher).state).toBeUndefined();
    expect(listParams(values('rozsah=mine-drafts&stav=published'), teacher)).toMatchObject({
      ownerId: 'alice-sub',
      state: 'draft',
    });
  });

  it('a student never sends the teacher-only filters (scope, state, usage, dates), even from a shared link', () => {
    const params = listParams(values('rozsah=mine&stav=draft&pouziti=used&hledat=femur&od=2026-03-01'), student);
    expect(params).toEqual({ page: 0, size: 20, sortBy: 'name', sortDir: 'asc', searchText: 'femur' });
  });

  it('Použití → inUse, Autor → creatorId, search trimmed, newest first', () => {
    expect(listParams(values('pouziti=unused&autor=dana-sub&hledat=%20femur%20&razeni=updated'), teacher)).toEqual({
      page: 0,
      size: 20,
      sortBy: 'updated',
      sortDir: 'desc',
      searchText: 'femur',
      creatorId: ['dana-sub'],
      inUse: false,
    });
  });

  it('SRC-021 (#253): several authors are a repeated creatorId; Stav with both ticks is no filter', () => {
    expect(listParams(values('autor=a&autor=d&stav=published'), teacher)).toMatchObject({
      creatorId: ['a', 'd'],
      state: 'published',
    });
    expect(listParams(values('stav=published&stav=draft'), teacher)).not.toHaveProperty('state');
  });

  it('Upraveno od–do: local days of Europe/Prague → inclusive UTC instants (R11)', () => {
    expect(listParams(values('od=2026-03-01&do=2026-03-01'), teacher, 'Europe/Prague')).toMatchObject({
      updatedFrom: '2026-02-28T23:00:00.000Z',
      updatedTo: '2026-03-01T22:59:59.999Z',
    });
  });

  it('page from the URL is 1-based; garbage is page 1', () => {
    expect(pageOf({ strana: '3' })).toBe(3);
    expect(listParams(values('strana=3'), teacher).page).toBe(2);
    for (const bad of ['0', '-1', '1.5', 'x', '']) expect(pageOf({ strana: bad })).toBe(1);
  });

  it('the plain listing has a clean URL; unknown parameters are kept', () => {
    const next = writeFilters(filterSchema, { rozsah: 'all', razeni: 'name', hledat: '' }, new URLSearchParams('x=1'));
    expect(next.toString()).toBe('x=1');
  });

  it('the scope choice is remembered on the device; blocked storage is not an error', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    };
    expect(rememberedScope(storage)).toBeUndefined();
    rememberScope(storage, 'mine-drafts');
    expect(store.get(SCOPE_STORAGE_KEY)).toBe('mine-drafts');
    expect(rememberedScope(storage)).toBe('mine-drafts');
    store.set(SCOPE_STORAGE_KEY, 'everything');
    expect(rememberedScope(storage)).toBeUndefined();
    const blocked = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('SecurityError');
      },
    };
    expect(rememberedScope(blocked)).toBeUndefined();
    expect(() => rememberScope(blocked, 'mine')).not.toThrow();
  });
});
