import { describe, expect, it } from 'vitest';
import {
  createMemoryStore,
  draftKey,
  isOutdated,
  MAX_DRAFT_AGE_MS,
  purgeDrafts,
  shouldOffer,
  type DraftRecord,
} from './store';

const rec = (savedAt: number, baseVersion: number | null = 1, body: unknown = { a: 1 }): DraftRecord => ({
  baseVersion,
  savedAt,
  body,
});

describe('draftKey', () => {
  it('NAV-007: is user, kind and entity (or "new")', () => {
    expect(draftKey('u1', 'chapter', 'c9')).toBe('u1:chapter:c9');
    expect(draftKey('u1', 'quiz')).toBe('u1:quiz:new');
  });
  it('NAV-007: refuses a key without the user id', () => {
    expect(() => draftKey(undefined, 'quiz')).toThrow();
    expect(() => draftKey('', 'quiz')).toThrow();
  });
});

describe('shouldOffer', () => {
  const server = { version: 3, updated: 1000 };
  it('NAV-007: offers a local version newer than the server one', () => {
    expect(shouldOffer({ record: rec(2000, 2), server, sameAsStart: false })).toBe(true);
  });
  it('NAV-007: does not offer an older local version, whatever it contains', () => {
    expect(shouldOffer({ record: rec(500, 2), server, sameAsStart: false })).toBe(false);
  });
  it('NAV-007: offers an older record that started from the version the server still has', () => {
    expect(shouldOffer({ record: rec(500, 3), server, sameAsStart: false })).toBe(true);
  });
  it('NAV-007: offers when the server gives no update time', () => {
    expect(shouldOffer({ record: rec(500, 1), server: { version: 3, updated: null }, sameAsStart: false })).toBe(true);
  });
  it('NAV-007: never offers a record equal to what the editor starts with', () => {
    expect(shouldOffer({ record: rec(2000, 3), server, sameAsStart: true })).toBe(false);
  });
  it('NAV-007: offers any record for a new entity', () => {
    expect(shouldOffer({ record: rec(1, null), sameAsStart: false })).toBe(true);
  });
});

describe('isOutdated', () => {
  it('NAV-007: warns when the server version is past the draft base', () => {
    expect(isOutdated(rec(1, 2), { version: 3 })).toBe(true);
    expect(isOutdated(rec(1, 3), { version: 3 })).toBe(false);
    expect(isOutdated(rec(1, null))).toBe(false);
  });
});

describe('purgeDrafts', () => {
  it('NAV-007: drops records older than seven days and records of other users', async () => {
    const now = 10 * MAX_DRAFT_AGE_MS;
    const store = createMemoryStore();
    await store.put('u1:chapter:new', rec(now - 1000));
    await store.put('u1:quiz:q1', rec(now - MAX_DRAFT_AGE_MS - 1));
    await store.put('u2:chapter:new', rec(now - 1000));
    await purgeDrafts(store, { sub: 'u1', now });
    expect(await store.keys()).toEqual(['u1:chapter:new']);
  });
  it('does not throw when the store fails', async () => {
    const broken = { ...createMemoryStore(), entries: () => Promise.reject(new Error('x')) };
    await expect(purgeDrafts(broken, { sub: 'u1', now: 1 })).resolves.toBeUndefined();
  });
});
