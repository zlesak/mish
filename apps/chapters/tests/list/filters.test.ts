import { describe, expect, it } from 'vitest';
import { parseFilters } from '@mish/ui/filter-bar';
import {
  filterSchema,
  listParams,
  pageOf,
  rememberedScope,
  rememberScope,
  SCOPE_STORAGE_KEY,
} from '../../src/list/filters';

const values = (query: string) => parseFilters(filterSchema, new URLSearchParams(query));
const teacher = { userId: 'alice-sub', isTeacher: true };
const student = { userId: 'bart-sub', isTeacher: false };

describe('listChapters query from the URL (#91)', () => {
  it('defaults: first page, by name, nothing else', () => {
    expect(listParams(values(''), student)).toEqual({ page: 0, size: 20, sortBy: 'name', sortDir: 'asc' });
  });

  it('search text goes to searchText (content search by M2-9), trimmed; blank is no filter', () => {
    expect(listParams(values('q=%20femur%20'), student).searchText).toBe('femur');
    expect(listParams(values('q=%20%20'), student)).not.toHaveProperty('searchText');
  });

  it('#391: searchText is never over the API limit of 200; a longer text is cut after its last whole word', () => {
    const long = `${'a'.repeat(150)} ${'b'.repeat(49)} ccc`;
    expect(listParams(values(new URLSearchParams({ q: long }).toString()), student).searchText).toBe(
      `${'a'.repeat(150)} ${'b'.repeat(49)}`,
    );
    expect(listParams(values(`q=${'x'.repeat(200)}`), student).searchText).toHaveLength(200);
  });

  it('Moje koncepty = my drafts; Moje = mine in any state', () => {
    expect(listParams(values('scope=mine-drafts&state=published'), teacher)).toMatchObject({
      ownerId: ['alice-sub'],
      state: 'draft',
    });
    const mine = listParams(values('scope=mine'), teacher);
    expect(mine.ownerId).toEqual(['alice-sub']);
    expect(mine).not.toHaveProperty('state');
    // A chosen owner says whose instead of "Moje".
    expect(listParams(values('scope=mine&owner=dana-sub'), teacher).ownerId).toEqual(['dana-sub']);
  });

  it("a student's request never carries scope, state or dates (D7, #253 compact), but authors and models", () => {
    const params = listParams(values('scope=mine&state=draft&owner=dana-sub&model=m1&from=2026-11-01'), student, 'UTC');
    expect(params).not.toHaveProperty('state');
    expect(params).not.toHaveProperty('updatedFrom');
    expect(params).toMatchObject({ ownerId: ['dana-sub'], modelId: ['m1'] });
  });

  it('NAV-010 (PV-8): ?issues=1 is hasIssues=true for a teacher or an admin; a student never sends it', () => {
    expect(listParams(values('issues=1'), teacher).hasIssues).toBe(true);
    expect(listParams(values('issues=1'), { userId: 'carol-sub', isTeacher: false, isAdmin: true }).hasIssues).toBe(
      true,
    );
    expect(listParams(values('issues=1'), student)).not.toHaveProperty('hasIssues');
    expect(listParams(values('issues=yes'), teacher)).not.toHaveProperty('hasIssues');
    expect(listParams(values(''), teacher)).not.toHaveProperty('hasIssues');
  });

  it('SRC-021 (#253): several authors and models are repeated parameters; Stav with both ticks is no filter', () => {
    const params = listParams(values('owner=a&owner=d&model=m1&model=m2&state=draft'), teacher);
    expect(params).toMatchObject({ ownerId: ['a', 'd'], modelId: ['m1', 'm2'], state: 'draft' });
    expect(listParams(values('state=draft&state=published'), teacher)).not.toHaveProperty('state');
    expect(listParams(values('state=bogus'), teacher)).not.toHaveProperty('state');
  });

  it('Upraveno od–do are the UTC bounds of the local days (R11)', () => {
    const params = listParams(values('from=2026-11-01&to=2026-11-02'), teacher, 'Europe/Prague');
    expect(params.updatedFrom).toBe('2026-10-31T23:00:00.000Z');
    expect(params.updatedTo).toBe('2026-11-02T22:59:59.999Z');
  });

  it('sorting by a date is newest first; the page is 1-based in the URL and 0-based in the API', () => {
    expect(listParams(values('sort=updated&page=3'), teacher)).toMatchObject({
      sortBy: 'updated',
      sortDir: 'desc',
      page: 2,
    });
    expect(pageOf({ page: '0' })).toBe(1);
    expect(pageOf({ page: 'x' })).toBe(1);
  });
});

describe('remembered scope (#57)', () => {
  it('reads back what was stored; anything else or a blocked storage is no scope', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    rememberScope(storage, 'mine');
    expect(store.get(SCOPE_STORAGE_KEY)).toBe('mine');
    expect(rememberedScope(storage)).toBe('mine');
    store.set(SCOPE_STORAGE_KEY, 'everything');
    expect(rememberedScope(storage)).toBeUndefined();
    const blocked = {
      getItem: () => {
        throw new DOMException('denied', 'SecurityError');
      },
    };
    expect(rememberedScope(blocked)).toBeUndefined();
  });
});
