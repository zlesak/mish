import { describe, expect, it, vi } from 'vitest';
import { ApiError, isUnanswered, nextVersion, publishSaved, sameContent, sendSave, type LostSave } from '../src';

const refused = (status: number, code: string) => Object.assign(Object.create(ApiError.prototype), { status, code });
const lost = new TypeError('Failed to fetch');
const fail = (error: unknown) => () => Promise.reject(error);
const holds = (version: number, state: string) => () => Promise.resolve({ version, state });

describe('publishSaved', () => {
  it('a publish that answered is published, without a read', async () => {
    const read = vi.fn(holds(4, 'draft'));
    await expect(publishSaved(() => Promise.resolve(), read, 4)).resolves.toBe('published');
    expect(read).not.toHaveBeenCalled();
  });

  it('a version conflict is a change by someone else', async () => {
    const read = vi.fn(holds(4, 'draft'));
    await expect(publishSaved(fail(refused(409, 'VERSION_CONFLICT')), read, 4)).resolves.toBe('changed');
    expect(read).not.toHaveBeenCalled();
  });

  it('a refusal is thrown', async () => {
    const error = refused(422, 'MODEL_NOT_PUBLISHED');
    await expect(publishSaved(fail(error), holds(9, 'published'), 4)).rejects.toBe(error);
  });

  it.each([
    { found: holds(5, 'published'), outcome: 'published' },
    { found: holds(4, 'published'), outcome: 'published' },
    { found: holds(6, 'published'), outcome: 'changed' },
    { found: holds(5, 'draft'), outcome: 'changed' },
    { found: fail(lost), outcome: 'unknown' },
  ])('without an answer the object is read: $outcome', async ({ found, outcome }) => {
    await expect(publishSaved(fail(lost), found, 4)).resolves.toBe(outcome);
  });

  it('a request stopped because someone else signed in is thrown, without a read as them', async () => {
    const error = Object.assign(new Error('x'), { name: 'SessionUserChangedError' });
    const read = vi.fn(holds(5, 'published'));
    await expect(publishSaved(fail(error), read, 4)).rejects.toBe(error);
    expect(read).not.toHaveBeenCalled();
  });

  it('without an answer, and still at the saved version as a draft, the failure is thrown', async () => {
    await expect(publishSaved(fail(lost), holds(4, 'draft'), 4)).rejects.toBe(lost);
  });

  it('no answer, a server error and 408 do not tell whether the request was done', () => {
    expect([lost, refused(503, 'X'), refused(408, 'X'), refused(409, 'X')].map(isUnanswered)).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });
});

describe('nextVersion', () => {
  it('is the version the editor opened with, without a read, when no publish is unknown', async () => {
    const read = vi.fn(holds(9, 'draft'));
    await expect(nextVersion(read, 3)).resolves.toBe(3);
    expect(read).not.toHaveBeenCalled();
  });

  it('after an unknown publish of version 4 it is 4 while the object is still that draft', async () => {
    await expect(nextVersion(holds(4, 'draft'), 3, 4)).resolves.toBe(4);
  });

  it.each([holds(5, 'published'), holds(4, 'published'), holds(5, 'draft'), holds(6, 'published')])(
    'refuses as a version conflict when the object is anything else',
    async (found) => {
      await expect(nextVersion(found, 3, 4)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    },
  );

  it('fails when the object cannot be read, so nothing is written', async () => {
    await expect(nextVersion(fail(lost), 3, 4)).rejects.toBe(lost);
  });
});

type Held = { version: number; state: string; name: string };
const held = (version: number, name = 'mine', state = 'draft'): Held => ({ version, state, name });
const sent: LostSave<Held> = { version: 3, state: 'draft', holds: (found) => found.name === 'mine' };

describe('sendSave (#583)', () => {
  const save = (write: () => Promise<Held>, found: Held | undefined) => {
    const current: { current: LostSave<Held> | undefined } = { current: undefined };
    const read = vi.fn(() => (found ? Promise.resolve(found) : Promise.reject(lost)));
    return { current, read, result: sendSave(write, read, sent, current) };
  };

  it('an answered save is not read back', async () => {
    const { read, result, current } = save(() => Promise.resolve(held(4)), undefined);
    await expect(result).resolves.toEqual(held(4));
    expect(read).not.toHaveBeenCalled();
    expect(current.current).toBeUndefined();
  });

  it('a refusal is thrown without a read', async () => {
    const error = refused(422, 'VALIDATION_FAILED');
    const { read, result, current } = save(fail(error), held(4));
    await expect(result).rejects.toBe(error);
    expect(read).not.toHaveBeenCalled();
    expect(current.current).toBeUndefined();
  });

  it('stored: what was sent, one version on and in the same state', async () => {
    const { result, current } = save(fail(lost), held(4));
    await expect(result).resolves.toEqual(held(4));
    expect(current.current).toBeUndefined();
  });

  it.each([
    { what: 'unchanged', found: held(3, 'old'), code: 'NOT_SAVED' },
    { what: 'with another text', found: held(4, 'theirs'), code: 'VERSION_CONFLICT' },
    { what: 'two versions on', found: held(5), code: 'VERSION_CONFLICT' },
    { what: 'in another state', found: held(4, 'mine', 'published'), code: 'VERSION_CONFLICT' },
    { what: 'unreadable', found: undefined, code: 'SAVE_UNKNOWN' },
  ])('found $what: $code, and what was sent is kept for the next write', async ({ found, code }) => {
    const { result, current } = save(fail(lost), found);
    await expect(result).rejects.toMatchObject({ code });
    expect(current.current).toBe(sent);
  });

  it('the next write reads first: a save stored later is written over, else the version is left to the server', async () => {
    const read = (found: Held) => () => Promise.resolve(found);
    await expect(nextVersion(read(held(4)), 3, undefined, sent)).resolves.toBe(4);
    await expect(nextVersion(read(held(3)), 3, undefined, sent)).resolves.toBe(3);
    await expect(nextVersion(read(held(4, 'theirs')), 3, undefined, sent)).resolves.toBe(3);
  });
});

describe('sameContent', () => {
  it('ignores the order of keys and the sizes of pictures, not the order of items', () => {
    expect(sameContent({ a: 1, b: { c: 2 } }, { b: { c: 2, width: 9, height: 9 }, a: 1 })).toBe(true);
    expect(sameContent({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
    expect(sameContent({ a: 'x' }, { a: 'y' })).toBe(false);
  });
});

describe('sendSave after the session ended (#616)', () => {
  const changed = Object.assign(new Error('other user'), { name: 'SessionUserChangedError' });
  const attempt = (write: unknown, read: () => Promise<Held>) => {
    const current: { current: LostSave<Held> | undefined } = { current: undefined };
    return { current, result: sendSave<Held>(fail(write), read, sent, current) };
  };

  it.each([
    { what: 'a 401', error: refused(401, 'UNAUTHENTICATED') },
    { what: 'another user', error: changed },
  ])('$what: nothing is read or guessed', async ({ error }) => {
    const read = vi.fn(() => Promise.resolve(held(4)));
    const { result, current } = attempt(error, read);
    await expect(result).rejects.toBe(error);
    expect(read).not.toHaveBeenCalled();
    expect(current.current).toBeUndefined();
  });

  it('the session ends before the read: its error, not "not known"', async () => {
    const { result } = attempt(lost, () => Promise.reject(changed));
    await expect(result).rejects.toBe(changed);
  });
});
