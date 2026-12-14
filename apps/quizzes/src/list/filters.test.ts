import { describe, expect, it } from 'vitest';
import { parseFilters } from '@mish/ui/filter-bar';
import { filterSchema, listParams, pageOf, rememberedScope, rememberScope, SCOPE_STORAGE_KEY } from './filters';

const values = (query: string) => parseFilters(filterSchema, new URLSearchParams(query));
const teacher = { userId: 'alice-sub', isTeacher: true };
const student = { userId: 'bart-sub', isTeacher: false };
const admin = { userId: 'carol-sub', isTeacher: false, isAdmin: true };

describe('listQuizzes query from the URL (#91)', () => {
  it('defaults: first page, by name, nothing else', () => {
    expect(listParams(values(''), student)).toEqual({ page: 0, size: 20, sortBy: 'name', sortDir: 'asc' });
  });

  it('search text goes to searchText, trimmed; blank is no filter', () => {
    expect(listParams(values('hledat=%20femur%20'), student).searchText).toBe('femur');
    expect(listParams(values('hledat=%20%20'), student)).not.toHaveProperty('searchText');
  });

  it('Moje koncepty = my drafts; Moje = mine in any state', () => {
    expect(listParams(values('rozsah=mine-drafts&stav=published'), teacher)).toMatchObject({
      ownerId: 'alice-sub',
      state: 'draft',
    });
    const mine = listParams(values('rozsah=mine'), teacher);
    expect(mine.ownerId).toBe('alice-sub');
    expect(mine).not.toHaveProperty('state');
  });

  it("a student's request never carries scope, state or dates (D7, #253 compact), but authors and chapters", () => {
    const params = listParams(
      values('rozsah=mine&stav=draft&autor=alice-sub&kapitola=c1&od=2026-11-01'),
      student,
      'UTC',
    );
    expect(params).not.toHaveProperty('ownerId');
    expect(params).not.toHaveProperty('state');
    expect(params).not.toHaveProperty('updatedFrom');
    expect(params).toMatchObject({ creatorId: ['alice-sub'], chapterId: ['c1'] });
  });

  it('SRC-021 (#253): several authors and chapters are repeated parameters; Stav with both ticks is no filter', () => {
    expect(listParams(values('autor=a&autor=d&kapitola=c1&kapitola=c2&stav=draft'), admin)).toMatchObject({
      creatorId: ['a', 'd'],
      chapterId: ['c1', 'c2'],
      state: 'draft',
    });
    expect(listParams(values('stav=draft&stav=published'), teacher)).not.toHaveProperty('state');
  });

  it('NAV-010 (PV-8): ?problemy=1 is hasIssues=true for a teacher or an admin; a student never sends it', () => {
    expect(listParams(values('problemy=1'), teacher).hasIssues).toBe(true);
    expect(listParams(values('problemy=1&stav=draft'), admin)).toMatchObject({ hasIssues: true, state: 'draft' });
    expect(listParams(values('problemy=1'), student)).not.toHaveProperty('hasIssues');
    expect(listParams(values('problemy=0'), teacher)).not.toHaveProperty('hasIssues');
    expect(listParams(values(''), teacher)).not.toHaveProperty('hasIssues');
  });

  it('an admin may filter by state but has no Moje', () => {
    const params = listParams(values('rozsah=mine&stav=draft'), admin);
    expect(params.state).toBe('draft');
    expect(params).not.toHaveProperty('ownerId');
  });

  it('Upraveno od-do are the UTC bounds of the local days (R11)', () => {
    const params = listParams(values('od=2026-11-01&do=2026-11-02'), teacher, 'Europe/Prague');
    expect(params.updatedFrom).toBe('2026-10-31T23:00:00.000Z');
    expect(params.updatedTo).toBe('2026-11-02T22:59:59.999Z');
  });

  it('sorting by a date is newest first; the page is 1-based in the URL and 0-based in the API', () => {
    expect(listParams(values('razeni=updated&strana=3'), teacher)).toMatchObject({
      sortBy: 'updated',
      sortDir: 'desc',
      page: 2,
    });
    expect(pageOf({ strana: '0' })).toBe(1);
    expect(pageOf({ strana: 'x' })).toBe(1);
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
