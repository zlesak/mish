import { describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  createdItem,
  isUnanswered,
  nextVersion,
  publishedAt,
  publishSaved,
  sameContent,
  sendCreate,
  sendSave,
  isServerFault,
  type LostSave,
  type OpenCreate,
} from '../src';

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

describe('publishedAt', () => {
  it.each([
    { version: 4, state: 'published', stored: true },
    { version: 5, state: 'published', stored: true },
    { version: 3, state: 'published', stored: false },
    { version: 6, state: 'published', stored: false },
    { version: 5, state: 'draft', stored: false },
    { version: 4, state: 'draft', stored: false },
  ])('a publish of 4, found $state at $version: $stored', ({ version, state, stored }) => {
    expect(publishedAt({ version, state }, 4)).toBe(stored);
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

  it('after a save over a later version that was not stored, it is that version, not the one opened with', async () => {
    const sent: LostSave<{ version: number; state: string }> = { version: 2, state: 'draft', holds: () => false };
    await expect(nextVersion(holds(2, 'draft'), 1, undefined, sent)).resolves.toBe(2);
    // A version read since then is newer still.
    await expect(nextVersion(holds(5, 'draft'), 5, undefined, sent)).resolves.toBe(5);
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

  it.each([
    { what: 'unchanged', found: held(3, 'old') },
    { what: 'unreadable', found: undefined },
  ])('a 500 of the server itself, found $what: unknown and said to be our fault (#723)', async ({ found }) => {
    const { result, current } = save(fail(refused(500, 'INTERNAL_ERROR')), found);
    const error = await result.catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'SAVE_UNKNOWN' });
    expect(isServerFault(error)).toBe(true);
    expect(current.current).toBe(sent);
  });

  it('a 500 after which what was sent is there is a done save', async () => {
    await expect(save(fail(refused(500, 'INTERNAL_ERROR')), held(4)).result).resolves.toEqual(held(4));
  });

  it.each([503, 504])('%i is an outage, not a fault of the server', async (status) => {
    const { result } = save(fail(refused(status, 'SERVICE_UNAVAILABLE')), held(3, 'old'));
    const error = await result.catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'NOT_SAVED' });
    expect(isServerFault(error)).toBe(false);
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

describe('sendCreate and createdItem (#646)', () => {
  const none = () => ({ current: undefined as OpenCreate<string> | undefined });
  const open = (sentAt = Date.now()) => ({ current: { body: 'first', key: 'k1', sentAt } as OpenCreate<string> });
  const answered = () => Promise.resolve('item');

  it('keeps a create open only while nothing is known about it', async () => {
    const ref = none();
    await expect(sendCreate(fail(lost), 'first', ref, answered)).rejects.toBe(lost);
    expect(ref.current).toMatchObject({ body: 'first' });
    const refusal = none();
    await expect(sendCreate(fail(refused(422, 'X')), 'first', refusal, answered)).rejects.toMatchObject({
      status: 422,
    });
    expect(refusal.current).toBeUndefined();
  });

  it('repeats the open create with its own key and body', async () => {
    const write = vi.fn<(body: string, key: string) => Promise<string>>(answered);
    await expect(sendCreate(write, 'second', open(), answered)).resolves.toEqual({
      created: 'item',
      body: 'first',
      repeated: true,
    });
    expect(write.mock.calls).toEqual([['first', 'k1']]);
  });

  it.each([400, 404, 409, 422])('sends the new body when the repeat is refused with %d', async (status) => {
    const write = vi
      .fn<(body: string, key: string) => Promise<string>>(answered)
      .mockRejectedValueOnce(refused(status, 'X'));
    await expect(sendCreate(write, 'second', open(), answered)).resolves.toMatchObject({
      body: 'second',
      repeated: false,
    });
    expect(write.mock.calls[1]![0]).toBe('second');
    expect(write.mock.calls[1]![1]).not.toBe('k1');
  });

  it.each([403, 429])('creates nothing when the repeat is answered %d', async (status) => {
    const write = vi.fn(fail(refused(status, 'X')));
    const ref = open();
    await expect(sendCreate(write, 'second', ref, answered)).rejects.toMatchObject({ code: 'CREATE_UNKNOWN' });
    expect(write).toHaveBeenCalledTimes(1);
    expect(ref.current?.key).toBe('k1');
  });

  it('passes on the end of the session and keeps the create open', async () => {
    const ref = open();
    await expect(sendCreate(fail(refused(401, 'UNAUTHENTICATED')), 'second', ref, answered)).rejects.toMatchObject({
      status: 401,
    });
    expect(ref.current?.key).toBe('k1');
  });

  it('creates nothing once the server may have forgotten the key', async () => {
    const write = vi.fn<(body: string, key: string) => Promise<string>>(answered);
    await expect(sendCreate(write, 'second', open(Date.now() - 24 * 3_600_000), answered)).rejects.toMatchObject({
      code: 'CREATE_STALE',
    });
    expect(write).not.toHaveBeenCalled();
  });

  it('reads the made item: found, deleted meanwhile, or not readable', async () => {
    const found = open();
    await expect(createdItem(found, answered)).resolves.toBe('item');
    expect(found.current).toBeUndefined();
    const gone = open();
    await expect(createdItem(gone, fail(refused(404, 'NOT_FOUND')))).rejects.toMatchObject({ code: 'CREATE_STALE' });
    expect(gone.current).toBeUndefined();
    const down = open();
    await expect(createdItem(down, fail(refused(403, 'FORBIDDEN')))).rejects.toMatchObject({ code: 'CREATE_UNKNOWN' });
    expect(down.current?.key).toBe('k1');
  });
});

// #737: the server knows the key wrote but has no stored answer: the 409 names what was made.
const answered = () => Promise.resolve('item');

describe('sendCreate: a repeat answered REQUEST_ALREADY_DONE (#737)', () => {
  const done = (params?: Record<string, unknown>) =>
    Object.assign(Object.create(ApiError.prototype), { status: 409, code: 'REQUEST_ALREADY_DONE', params });
  const open = () => ({ current: { body: 'first', key: 'k1', sentAt: Date.now() } as OpenCreate<string> | undefined });
  type Item = { id: string; version?: number };
  const read = vi.fn((id: string) => Promise.resolve<Item>({ id, version: 4 }));

  it('sends nothing further: it reads the made item, as version 1, and keeps the create open for the caller', async () => {
    const write = vi.fn<(body: string, key: string) => Promise<Item>>(fail(done({ id: 'made' })));
    const ref = open();
    await expect(sendCreate(write, 'second', ref, read)).resolves.toEqual({
      created: { id: 'made', version: 1 },
      body: 'first',
      repeated: true,
    });
    expect(write.mock.calls).toEqual([['first', 'k1']]);
    expect(ref.current?.key).toBe('k1');
  });

  it('the same when it answers the first send of a create', async () => {
    const write = vi.fn<(body: string, key: string) => Promise<Item>>(fail(done({ id: 'made' })));
    const ref = { current: undefined as OpenCreate<string> | undefined };
    await expect(sendCreate(write, 'first', ref, read)).resolves.toMatchObject({ repeated: true, body: 'first' });
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('the item deleted meanwhile is CREATE_STALE; one not readable keeps the create open', async () => {
    const write = vi.fn<(body: string, key: string) => Promise<string>>(fail(done({ id: 'made' })));
    const gone = open();
    await expect(sendCreate(write, 'second', gone, fail(refused(404, 'NOT_FOUND')))).rejects.toMatchObject({
      code: 'CREATE_STALE',
    });
    expect(gone.current).toBeUndefined();
    const down = open();
    await expect(sendCreate(write, 'second', down, fail(lost))).rejects.toMatchObject({ code: 'CREATE_UNKNOWN' });
    expect(down.current?.key).toBe('k1');
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('without an id it is said to the person, and nothing further is sent', async () => {
    const write = vi.fn<(body: string, key: string) => Promise<string>>(fail(done()));
    const ref = open();
    await expect(sendCreate(write, 'second', ref, answered)).rejects.toMatchObject({ code: 'REQUEST_ALREADY_DONE' });
    expect(write).toHaveBeenCalledTimes(1);
    expect(ref.current).toBeUndefined();
  });
});
