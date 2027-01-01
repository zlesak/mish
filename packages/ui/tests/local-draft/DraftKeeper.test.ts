import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DraftKeeper,
  draftOwner,
  NOTHING_SHOWN,
  type DraftInputs,
  type DraftPeers,
  type DraftShown,
} from '../../src/local-draft/DraftKeeper';
import { createMemoryStore, type DraftStore } from '../../src/local-draft/store';

// The keeper alone: storage, clock, the other editors and the signed-in user are given to it.

type Body = { text: string };
const START: Body = { text: '' };
let time = 0;

function editor(store: DraftStore, peers: DraftPeers = new Set()) {
  let shown: DraftShown = NOTHING_SHOWN;
  const restored: Body[] = [];
  const keeper = new DraftKeeper<Body>({ store, peers, page: 'p', onShow: (next) => (shown = next) });
  let inputs: DraftInputs<Body> = {
    sub: 'u1',
    kind: 'quiz',
    start: START,
    current: START,
    dirty: false,
    onRestore: (body) => void restored.push(body),
    now: () => ++time,
  };
  const render = async (change: Partial<DraftInputs<Body>> = {}) => {
    inputs = { ...inputs, ...change };
    keeper.update(inputs);
    await vi.advanceTimersByTimeAsync(0);
  };
  return {
    keeper,
    restored,
    render,
    open: async (change?: Partial<DraftInputs<Body>>) => {
      keeper.connect();
      await render(change);
    },
    type: (text: string) => render({ current: { text }, dirty: true }),
    owner: () => draftOwner(inputs),
    shown: () => shown,
  };
}

const due = () => vi.advanceTimersByTimeAsync(5000);
const texts = (store: ReturnType<typeof createMemoryStore>) =>
  [...store.data].map(([at, r]) => [at, (r.body as Body).text]);

beforeEach(() => {
  time = 1_000;
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('DraftKeeper', () => {
  it('writes what is due once, and what is not written yet when the page may go or the editor is left', async () => {
    const store = createMemoryStore();
    const put = vi.spyOn(store, 'put');
    const a = editor(store);
    await a.open();
    await a.type('a');
    await a.type('ab');
    await due();
    expect(put).toHaveBeenCalledTimes(1);
    a.keeper.leaving();
    expect(put).toHaveBeenCalledTimes(1);
    await a.type('abc');
    a.keeper.leaving();
    expect(put).toHaveBeenCalledTimes(2);
    await a.type('abcd');
    a.keeper.disconnect();
    await due();
    expect(texts(store)).toEqual([['u1:quiz:new', 'abcd']]);
  });

  it('keeps nothing for nobody, and does not touch the earlier user’s record when another signs in', async () => {
    const store = createMemoryStore();
    const a = editor(store);
    await a.open({ sub: undefined });
    await a.type('a');
    await due();
    expect(store.data.size).toBe(0);
    await a.render({ sub: 'u1' });
    await a.type('b');
    await due();
    await a.render({ sub: 'u2' });
    await a.type('c');
    await due();
    expect(texts(store)).toEqual([
      ['u1:quiz:new', 'b'],
      ['u2:quiz:new', 'c'],
    ]);
  });

  it('is told by the editors it shares, and only by them, that an offered record is gone', async () => {
    const store = createMemoryStore();
    const peers: DraftPeers = new Set();
    const first = editor(store, peers);
    await first.open();
    await first.type('a');
    await due();
    const same = editor(store, peers);
    const other = editor(store);
    await same.open();
    await other.open();
    expect(same.shown().offers).toHaveLength(1);
    expect(other.shown().offers).toHaveLength(1);
    first.keeper.clear(first.owner(), true);
    await vi.advanceTimersByTimeAsync(0);
    expect(same.shown().offers).toHaveLength(0);
    expect(other.shown().offers).toHaveLength(1);
    // Restoring what is no longer stored brings it back under the key.
    other.keeper.restore(other.owner(), other.shown().offers[0]);
    await vi.advanceTimersByTimeAsync(0);
    expect(other.restored).toEqual([{ text: 'a' }]);
    expect(texts(store)).toEqual([['u1:quiz:new', 'a']]);
  });

  it('writes nothing after a save, whatever is typed or asked', async () => {
    const store = createMemoryStore();
    const a = editor(store);
    await a.open();
    await a.type('a');
    a.keeper.clear(a.owner(), false);
    await a.type('ab');
    a.keeper.writeNow(a.owner(), { text: 'abc' });
    expect(await a.keeper.keep(a.owner())).toBe(false);
    a.keeper.disconnect();
    await due();
    expect(store.data.size).toBe(0);
  });

  it('writes nothing after a save, also when a new server version or the item’s id arrives', async () => {
    const store = createMemoryStore();
    const a = editor(store);
    await a.open();
    await a.type('a');
    a.keeper.clear(a.owner(), false);
    await a.render({ id: 'c1', server: { version: 1, updated: null } });
    await a.render({ server: { version: 2, updated: null } });
    await due();
    expect(store.data.size).toBe(0);
  });

  it('does not write over a record it could not set aside', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = createMemoryStore();
    await store.put('u1:quiz:new', { baseVersion: null, savedAt: 500, body: { text: 'older' } });
    // Read and decided, then refused: no room for the write.
    store.change = async (keys, decide) => {
      decide(keys.map((key) => store.data.get(key)));
      throw new Error('quota');
    };
    const a = editor(store);
    await a.open();
    await a.type('typed');
    await due();
    a.keeper.leaving();
    expect(texts(store)).toEqual([['u1:quiz:new', 'older']]);
  });

  it('sets a record written since it was read aside under its own time', async () => {
    const store = createMemoryStore();
    const key = 'u1:quiz:new';
    await store.put(key, { baseVersion: null, savedAt: 500, body: { text: 'read' } });
    const get = store.get;
    // Another window writes right after this one has looked.
    store.get = async (at) => {
      const found = await get(at);
      await store.put(key, { baseVersion: null, savedAt: 600, body: { text: 'written since' } });
      return found;
    };
    await editor(store).open();
    expect(texts(store)).toEqual([[`${key}~600`, 'written since']]);
  });

  it('without a storage it does nothing and shows nothing', async () => {
    const onShow = vi.fn();
    const keeper = new DraftKeeper<Body>({ store: undefined, onShow });
    keeper.connect();
    keeper.update({ sub: 'u1', kind: 'quiz', start: START, current: { text: 'a' }, dirty: true, onRestore: vi.fn() });
    const owner = { sub: 'u1', key: 'u1:quiz:new' };
    expect(await keeper.keep(owner)).toBe(false);
    keeper.restore(owner, undefined);
    keeper.clear(owner, true);
    keeper.disconnect();
    expect(onShow).not.toHaveBeenCalled();
  });
});
