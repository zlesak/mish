import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { MongoError, type ClientSession } from 'mongodb';
import { TransactionAbort } from '@mish/service-kit';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import type { ChapterDocument } from '../../../src/modules/chapters/chapter';
import { ChapterStore, type ChapterPool } from '../../../src/modules/chapters/chapter-store';
import { CHAPTER_VERSIONS_COLLECTION } from '../../../src/modules/chapters/versions/version';

// The writes of a chapter's version on a real replica set: what commits, and what a refused, concurrent, fenced or
// repeated transaction leaves behind.

let t: TestDatabase;
beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  for (const name of ['chapters', CHAPTER_VERSIONS_COLLECTION, 'other']) await t.db.createCollection(name);
});
afterAll(async () => t.close());
beforeEach(async () => {
  for (const name of ['chapters', CHAPTER_VERSIONS_COLLECTION, 'other']) await t.db.collection(name).deleteMany({});
});

const chapters = () => t.db.collection<ChapterDocument>('chapters');
const stored = () => chapters().findOne({ _id: 'x' });
const history = () => t.db.collection(CHAPTER_VERSIONS_COLLECTION).find().toArray();
const other = (session: ClientSession) => t.db.collection('other').insertOne({ at: 'write' }, { session });
const others = () => t.db.collection('other').countDocuments({});

const doc = (): ChapterDocument => {
  const at = new Date();
  return {
    _id: 'x',
    name: 'A',
    content: { blocks: [] },
    version: 1,
    accessGrants: [],
    creatorId: 'alice',
    created: at,
    updated: at,
  } as unknown as ChapterDocument;
};

const storeOf = (over: Partial<ChapterPool> = {}) =>
  new ChapterStore({ client: t.client, db: t.db, collection: chapters(), ...over });

/** A change of the name with a document beside it, as a caller's callback does. */
const rename = (store: ChapterStore, name: string) => async (session: ClientSession, before: ChapterDocument) => {
  const after = await store.set(session, before, { name });
  await other(session);
  return after;
};

const untouched = async () => {
  expect(await stored()).toMatchObject({ name: 'A', version: 1 });
  expect(await history()).toEqual([]);
  expect(await others()).toBe(0);
};

const tooLarge = {
  ok: false,
  error: {
    code: 'CONTENT_INVALID',
    errors: [{ pointer: '/content', code: 'CONTENT_INVALID', params: { reason: 'document-too-large' } }],
  },
};

const conflict = (currentVersion: number) => ({
  ok: false,
  error: { code: 'VERSION_CONFLICT', params: { currentVersion } },
});

describe('ChapterStore.write', () => {
  beforeEach(async () => {
    await chapters().insertOne(doc());
  });

  it('reads the chapter in its own transaction, after what the fence wrote there', async () => {
    const store = storeOf({
      fence: async (session) => void (await chapters().updateOne({ _id: 'x' }, { $set: { name: 'F' } }, { session })),
    });
    const seen: string[] = [];
    await store.write('x', 1, async (_, before) => {
      seen.push(before.name);
      return before;
    });
    expect(seen).toEqual(['F']);
  });

  it('writes version + 1 and the replaced state as a history record only for `history`', async () => {
    const store = storeOf();
    expect((await store.write('x', 1, rename(store, 'B'), { history: true })).ok).toBe(true);
    expect((await store.write('x', 2, rename(store, 'C'))).ok).toBe(true);
    expect(await stored()).toMatchObject({ name: 'C', version: 3 });
    expect((await history()).map((v) => [v['version'], v['name']])).toEqual([[1, 'A']]);
  });

  it('a stale version: VERSION_CONFLICT with the current one, the change is not run', async () => {
    const change = vi.fn();
    expect(await storeOf().write('x', 2, change, { history: true })).toEqual(conflict(1));
    expect(change).not.toHaveBeenCalled();
    await untouched();
  });

  it('a vanished chapter is NOT_FOUND; `check` comes before the version', async () => {
    const store = storeOf();
    const change = vi.fn();
    expect(await store.write('y', 1, change)).toEqual({ ok: false, error: { code: 'NOT_FOUND' } });
    const check = () => ({ code: 'NOT_PERMITTED' as const });
    expect(await store.write('x', 2, change, { check })).toEqual({ ok: false, error: { code: 'NOT_PERMITTED' } });
    expect(change).not.toHaveBeenCalled();
  });

  it('a `before` of another version writes nothing (`set` is conditional)', async () => {
    const store = storeOf();
    const res = await store.write('x', 1, (session, before) =>
      store.set(session, { ...before, version: 7 }, { name: 'B' }),
    );
    expect(res).toEqual(conflict(1));
    await untouched();
  });

  it('two writes at once over one version: one commits, the other is VERSION_CONFLICT, one history record', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let written!: () => void;
    const holding = new Promise<void>((resolve) => (written = resolve));
    const first = storeOf();
    const one = first.write(
      'x',
      1,
      async (session, before) => {
        const after = await rename(first, 'B')(session, before);
        written();
        await gate;
        return after;
      },
      { history: true },
    );
    await holding;
    const attempts = vi.fn(async () => {});
    const second = storeOf({ fence: attempts });
    const two = second.write('x', 1, rename(second, 'C'), { history: true });
    // Repeated while the first holds its writes: the conflict is real, not an order of calls.
    await vi.waitFor(() => expect(attempts.mock.calls.length).toBeGreaterThanOrEqual(2), { timeout: 30_000 });
    release();
    expect((await one).ok).toBe(true);
    expect(await two).toEqual(conflict(2));
    expect(await stored()).toMatchObject({ name: 'B', version: 2 });
    expect(await history()).toHaveLength(1);
    expect(await others()).toBe(1);
  });

  it('a lost fence: the error is thrown, the change is not run, nothing written', async () => {
    const store = storeOf({ fence: () => Promise.reject(new Error('lease lost')) });
    const change = vi.fn();
    await expect(store.write('x', 1, change, { history: true })).rejects.toThrow('lease lost');
    await expect(store.insert({ ...doc(), _id: 'y' }, change)).rejects.toThrow('lease lost');
    await expect(store.remove('x', 1, change)).rejects.toThrow('lease lost');
    expect(change).not.toHaveBeenCalled();
    expect(await chapters().countDocuments({})).toBe(1);
    await untouched();
  });

  it('a lease lost at `succeed` rolls back the version, the history record and the change’s documents', async () => {
    const store = storeOf({ succeed: () => Promise.reject(new Error('lease lost')) });
    await expect(store.write('x', 1, rename(store, 'B'), { history: true })).rejects.toThrow('lease lost');
    await untouched();
  });

  it('a repeated transaction runs fence and change again on the unchanged chapter and writes once', async () => {
    const fence = vi.fn(async () => {});
    const succeed = vi.fn(async () => {});
    const store = storeOf({ fence, succeed });
    const seen: number[] = [];
    const res = await store.write(
      'x',
      1,
      async (session, before) => {
        seen.push(before.version);
        const after = await rename(store, 'B')(session, before);
        if (seen.length === 1) {
          const transient = new MongoError('write conflict');
          transient.addErrorLabel('TransientTransactionError');
          throw transient;
        }
        return after;
      },
      { history: true },
    );
    expect(res.ok && res.value.version).toBe(2);
    expect(seen).toEqual([1, 1]);
    expect([fence.mock.calls.length, succeed.mock.calls.length]).toEqual([2, 1]);
    expect(await history()).toHaveLength(1);
    expect(await others()).toBe(1);
  });

  it.each([
    ['an abort', new TransactionAbort({ code: 'NOT_FOUND' })],
    ['another error', new Error('boom')],
  ])('%s after the write leaves neither a version nor a history record', async (_, thrown) => {
    const store = storeOf();
    const res = store.write(
      'x',
      1,
      async (session, before) => {
        await rename(store, 'B')(session, before);
        throw thrown;
      },
      { history: true },
    );
    if (thrown instanceof TransactionAbort) expect(await res).toEqual({ ok: false, error: { code: 'NOT_FOUND' } });
    else await expect(res).rejects.toBe(thrown);
    await untouched();
  });
});

describe('ChapterStore.insert and remove', () => {
  it('a lease lost at `succeed` rolls back the inserted chapter and the callback’s documents', async () => {
    const store = storeOf({ succeed: () => Promise.reject(new Error('lease lost')) });
    await expect(store.insert(doc(), async (session) => void (await other(session)))).rejects.toThrow('lease lost');
    expect([await stored(), await others()]).toEqual([null, 0]);
  });

  it('a chapter over the budget, still under Mongo’s limit, is refused by `insert` and by `set`', async () => {
    const store = storeOf();
    const content = { blocks: [], padding: 'x'.repeat(16 * 1024 * 1024 - 128 * 1024) } as never;
    const alongside = vi.fn();
    expect(await store.insert({ ...doc(), content }, alongside)).toEqual(tooLarge);
    expect(alongside).not.toHaveBeenCalled();
    expect(await stored()).toBeNull();
    await chapters().insertOne(doc());
    const res = await store.write('x', 1, (session, before) => store.set(session, before, { content }));
    expect(res).toEqual(tooLarge);
    await untouched();
  });

  it('a document Mongo refuses as too large, grown by the callback, is the same error and nothing stays', async () => {
    const half = 'x'.repeat(9 * 1024 * 1024);
    const res = await storeOf().insert(doc(), async (session) => {
      for (const field of ['a', 'b'])
        await chapters().updateOne({ _id: 'x' }, { $set: { [field]: half } }, { session });
    });
    expect(res).toEqual(tooLarge);
    expect(await stored()).toBeNull();
  });

  it('remove names the version its transaction reads', async () => {
    await chapters().insertOne(doc());
    const store = storeOf({
      fence: async (session) => void (await chapters().updateOne({ _id: 'x' }, { $set: { version: 5 } }, { session })),
    });
    expect(await store.remove('x', 1, vi.fn())).toEqual(conflict(5));
    await untouched();
  });

  it('insert commits the chapter with its callback; an abort there leaves neither', async () => {
    const store = storeOf();
    const refused = await store.insert(doc(), async (session) => {
      await other(session);
      throw new TransactionAbort({ code: 'NOT_FOUND' });
    });
    expect(refused.ok).toBe(false);
    expect([await stored(), await others()]).toEqual([null, 0]);
    expect((await store.insert(doc(), async (session) => void (await other(session)))).ok).toBe(true);
    expect([(await stored())?.version, await others()]).toEqual([1, 1]);
  });

  it('remove takes only the version the caller saw, and rolls back with its callback', async () => {
    await chapters().insertOne(doc());
    const store = storeOf();
    const alongside = vi.fn();
    expect(await store.remove('x', 2, alongside)).toEqual(conflict(1));
    expect(await store.remove('y', 1, alongside)).toEqual({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(alongside).not.toHaveBeenCalled();
    await expect(store.remove('x', 1, () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(await stored()).not.toBeNull();
    const removed = await store.remove('x', 1, alongside);
    expect(removed.ok && removed.value._id).toBe('x');
    expect(await stored()).toBeNull();
  });
});
