import { describe, expect, it, vi } from 'vitest';
import { isTourSeen, markTourSeen, readTourSeen, tourSeenKey } from '../../../src/patterns/Tour/seen';

function memory(): Storage {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
    clear: () => data.clear(),
    key: () => null,
    get length() {
      return data.size;
    },
  };
}

describe('tour seen state (#456)', () => {
  it('is kept per user id: one user seeing the tour does not hide it from another in the same browser', () => {
    const storage = memory();
    markTourSeen('alice', { intro: 1, teacher: 1 }, storage);
    expect(isTourSeen('alice', { intro: 1, teacher: 1 }, storage)).toBe(true);
    expect(isTourSeen('bart', { intro: 1, student: 1 }, storage)).toBe(false);
    expect(storage.getItem(tourSeenKey('alice'))).toBe('{"intro":1,"teacher":1}');
  });

  it('is kept per version: a raised version of one part offers the tour again', () => {
    const storage = memory();
    markTourSeen('alice', { intro: 1, teacher: 1 }, storage);
    expect(isTourSeen('alice', { intro: 1, teacher: 2 }, storage)).toBe(false);
    markTourSeen('alice', { intro: 1, teacher: 2 }, storage);
    expect(isTourSeen('alice', { intro: 1, teacher: 2 }, storage)).toBe(true);
    // An older build (a tab left open over a release) never lowers what was seen.
    markTourSeen('alice', { teacher: 1 }, storage);
    expect(readTourSeen('alice', storage)).toEqual({ intro: 1, teacher: 2 });
  });

  it('a part the user did not see (a new role) offers the tour again', () => {
    const storage = memory();
    markTourSeen('carol', { intro: 1, student: 1 }, storage);
    expect(isTourSeen('carol', { intro: 1, student: 1, admin: 1 }, storage)).toBe(false);
  });

  it('an unreadable value counts as nothing seen', () => {
    const storage = memory();
    storage.setItem(tourSeenKey('alice'), 'not json');
    expect(readTourSeen('alice', storage)).toEqual({});
    storage.setItem(tourSeenKey('alice'), '{"intro":"1","teacher":2}');
    expect(readTourSeen('alice', storage)).toEqual({ teacher: 2 });
    storage.setItem(tourSeenKey('alice'), '[1]');
    expect(readTourSeen('alice', storage)).toEqual({});
  });

  it('storage that throws (private mode, blocked site data) neither breaks the page nor remembers anything', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const broken = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw Object.assign(new Error('quota'), { name: 'QuotaExceededError' });
      },
    };
    expect(() => markTourSeen('alice', { intro: 1 }, broken)).not.toThrow();
    expect(isTourSeen('alice', { intro: 1 }, broken)).toBe(false);
    expect(isTourSeen('alice', { intro: 1 }, null)).toBe(false);
    expect(warn).toHaveBeenCalledWith('tour seen state not saved', 'QuotaExceededError');
    warn.mockRestore();
  });

  it('uses localStorage by default', () => {
    window.localStorage.clear();
    markTourSeen('erik', { intro: 1, student: 1 });
    expect(isTourSeen('erik', { intro: 1, student: 1 })).toBe(true);
    expect(window.localStorage.getItem('mish.tour-seen.erik')).toBe('{"intro":1,"student":1}');
    window.localStorage.clear();
  });
});
