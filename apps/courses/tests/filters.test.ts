import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseFilters } from '@mish/ui/filter-bar';
import { filterSchema, listParams, pageOf, rememberedScope, rememberScope, SCOPE_STORAGE_KEY } from '../src/filters';

const values = (query: string) => parseFilters(filterSchema, new URLSearchParams(query));
const teacher = { isTeacher: true, isAdmin: false };
const admin = { isTeacher: false, isAdmin: true };
const student = { isTeacher: false, isAdmin: false };

afterEach(() => vi.restoreAllMocks());

describe('listCourses query from the URL (#449)', () => {
  it('a student: "Moje kurzy" (visible=true, CRS-030), first page, by name', () => {
    expect(listParams(values(''), student)).toEqual({
      page: 0,
      size: 20,
      sortBy: 'name',
      sortDir: 'asc',
      visible: true,
    });
  });

  it('a teacher: her own courses by default (mine=true), all of them with scope=all', () => {
    expect(listParams(values(''), teacher)).toEqual({ page: 0, size: 20, sortBy: 'name', sortDir: 'asc', mine: true });
    expect(listParams(values('scope=all'), teacher)).not.toHaveProperty('mine');
    expect(listParams(values('scope=all'), teacher)).not.toHaveProperty('visible');
  });

  it('an admin: all courses, never mine (no scope, Q10 A), even with a teacher role or ?scope=mine', () => {
    expect(listParams(values('scope=mine'), admin)).toEqual({ page: 0, size: 20, sortBy: 'name', sortDir: 'asc' });
    expect(listParams(values(''), { isTeacher: true, isAdmin: true })).not.toHaveProperty('mine');
  });

  it('search text goes to searchText, trimmed; blank is no filter; never over the API limit (#391)', () => {
    expect(listParams(values('q=%20mozek%20'), student).searchText).toBe('mozek');
    expect(listParams(values('q=%20%20'), teacher)).not.toHaveProperty('searchText');
    const long = `${'a'.repeat(150)} ${'b'.repeat(49)} ccc`;
    expect(listParams(values(new URLSearchParams({ q: long }).toString()), student).searchText).toBe(
      `${'a'.repeat(150)} ${'b'.repeat(49)}`,
    );
  });

  it('Stav for staff: one tick is the state, both or an unknown value are no filter', () => {
    expect(listParams(values('state=draft'), teacher).state).toBe('draft');
    expect(listParams(values('state=published'), admin).state).toBe('published');
    expect(listParams(values('state=draft&state=published'), teacher)).not.toHaveProperty('state');
    expect(listParams(values('state=bogus'), admin)).not.toHaveProperty('state');
  });

  it("a student's request never carries scope or state (a shared teacher's link), only search and sort", () => {
    const params = listParams(values('scope=all&state=draft&q=mozek&sort=created'), student);
    expect(params).toEqual({
      page: 0,
      size: 20,
      sortBy: 'created',
      sortDir: 'desc',
      searchText: 'mozek',
      visible: true,
    });
  });

  it('sorting by a date is newest first; the page is 1-based in the URL and 0-based in the API', () => {
    expect(listParams(values('sort=updated&page=3'), teacher)).toMatchObject({
      sortBy: 'updated',
      sortDir: 'desc',
      page: 2,
    });
    expect(listParams(values('sort=bogus'), teacher)).toMatchObject({ sortBy: 'name', sortDir: 'asc' });
    expect(pageOf({ page: '0' })).toBe(1);
    expect(pageOf({ page: 'x' })).toBe(1);
  });
});

describe('remembered scope (as the chapters, #57)', () => {
  it('reads back what was stored under its own key; anything else or a blocked storage is no scope', () => {
    expect(SCOPE_STORAGE_KEY).toBe('mish.courses.scope');
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    rememberScope(storage, 'all');
    expect(store.get(SCOPE_STORAGE_KEY)).toBe('all');
    expect(rememberedScope(storage)).toBe('all');
    store.set(SCOPE_STORAGE_KEY, 'mine-drafts');
    expect(rememberedScope(storage)).toBeUndefined();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const blocked = {
      getItem: () => {
        throw new DOMException('denied', 'SecurityError');
      },
      setItem: () => {
        throw new DOMException('denied', 'QuotaExceededError');
      },
    };
    expect(rememberedScope(blocked)).toBeUndefined();
    expect(() => rememberScope(blocked, 'all')).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
