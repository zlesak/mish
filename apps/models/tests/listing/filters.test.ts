import { describe, expect, it } from 'vitest';
import { parseFilters, writeFilters } from '@mish/ui/filter-bar';
import {
  filterSchema,
  listParams,
  pageOf,
  rememberScope,
  rememberedScope,
  SCOPE_STORAGE_KEY,
} from '../../src/listing/filters';

const values = (query: string) => parseFilters(filterSchema, new URLSearchParams(query));
const teacher = { userId: 'alice-sub', isTeacher: true };
const student = { userId: 'bart-sub', isTeacher: false };

describe('models listing filters (#91)', () => {
  it('the plain listing: first page, sorted by name, nothing else', () => {
    expect(listParams(values(''), teacher)).toEqual({ page: 0, size: 20, sortBy: 'name', sortDir: 'asc' });
  });

  it('#409: searchText is never over the API limit of 200; a longer text is cut after its last whole word', () => {
    const long = `${'a'.repeat(150)} ${'b'.repeat(49)} ccc`;
    expect(listParams(values(new URLSearchParams({ q: long }).toString()), teacher).searchText).toBe(
      `${'a'.repeat(150)} ${'b'.repeat(49)}`,
    );
    expect(listParams(values(`q=${'x'.repeat(200)}`), teacher).searchText).toHaveLength(200);
  });

  it('Moje = owner is me; Moje koncepty = my drafts (#57)', () => {
    expect(listParams(values('scope=mine'), teacher)).toMatchObject({ ownerId: 'alice-sub' });
    expect(listParams(values('scope=mine'), teacher).state).toBeUndefined();
    expect(listParams(values('scope=mine-drafts&state=published'), teacher)).toMatchObject({
      ownerId: 'alice-sub',
      state: 'draft',
    });
  });

  it('a student never sends the teacher-only filters (scope, state, usage, dates), even from a shared link', () => {
    const params = listParams(values('scope=mine&state=draft&usage=used&q=femur&from=2026-03-01'), student);
    expect(params).toEqual({ page: 0, size: 20, sortBy: 'name', sortDir: 'asc', searchText: 'femur' });
  });

  it('Použití → inUse, Autor → creatorId, search trimmed, newest first', () => {
    expect(listParams(values('usage=unused&author=dana-sub&q=%20femur%20&sort=updated'), teacher)).toEqual({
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
    expect(listParams(values('author=a&author=d&state=published'), teacher)).toMatchObject({
      creatorId: ['a', 'd'],
      state: 'published',
    });
    expect(listParams(values('state=published&state=draft'), teacher)).not.toHaveProperty('state');
  });

  it('Upraveno od–do: local days of Europe/Prague → inclusive UTC instants (R11)', () => {
    expect(listParams(values('from=2026-03-01&to=2026-03-01'), teacher, 'Europe/Prague')).toMatchObject({
      updatedFrom: '2026-02-28T23:00:00.000Z',
      updatedTo: '2026-03-01T22:59:59.999Z',
    });
  });

  it('page from the URL is 1-based; garbage is page 1', () => {
    expect(pageOf({ page: '3' })).toBe(3);
    expect(listParams(values('page=3'), teacher).page).toBe(2);
    for (const bad of ['0', '-1', '1.5', 'x', '']) expect(pageOf({ page: bad })).toBe(1);
  });

  it('the plain listing has a clean URL; unknown parameters are kept', () => {
    const next = writeFilters(filterSchema, { scope: 'all', sort: 'name', q: '' }, new URLSearchParams('x=1'));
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
