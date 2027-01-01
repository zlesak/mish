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

function editor(store: DraftStore, peers: DraftPeers = new Set(), page = 'p') {
  let shown: DraftShown = NOTHING_SHOWN;
  const restored: Body[] = [];
  const keeper = new DraftKeeper<Body>({ store, peers, page, onShow: (next) => (shown = next) });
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
    expect(texts(store)).toEqual([['u1:quiz:new~@p', 'abcd']]);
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
      ['u1:quiz:new~@p', 'b'],
      ['u2:quiz:new~@p', 'c'],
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
    expect(texts(store)).toEqual([['u1:quiz:new~@p', 'a']]);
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

  it.each([
    ['u1:quiz:new~@p', []],
    ['u1:quiz:new', [['u1:quiz:new~@p', 'typed']]],
  ])('does not write over a record it could not set aside (%s)', async (key, beside) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = createMemoryStore();
    await store.put(key, { baseVersion: null, savedAt: 500, body: { text: 'older' } });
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
    expect(texts(store)).toEqual([[key, 'older'], ...beside]);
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

/** Another window (a duplicated or reloaded tab too): a page load of its own over the same storage. */
const win = (store: DraftStore, page: string) => editor(store, new Set(), page);
const bodies = (store: ReturnType<typeof createMemoryStore>) =>
  [...store.data.values()].map((r) => (r.body as Body).text).sort();
const offered = (window: ReturnType<typeof editor>) => window.shown().offers.map((o) => (o.record.body as Body).text);
const OPENED = { id: 'c1', server: { version: 1, updated: 0 } };
const SAVED = { id: 'c1', server: { version: 2, updated: 1_000_000 } };

/** The editor's "Save": the text is sent, the answer comes, the draft is cleared. */
async function save(window: ReturnType<typeof editor>, text: string) {
  window.keeper.writeNow(window.owner(), { text });
  await vi.advanceTimersByTimeAsync(0);
  window.keeper.clear(window.owner(), false, true);
  await vi.advanceTimersByTimeAsync(0);
}

/** The item opened after a reload, as the server has it now. */
async function reopened(store: DraftStore, over: Partial<DraftInputs<Body>> = SAVED) {
  const window = win(store, `reload-${time}`);
  await window.open(over);
  return window;
}

describe('DraftKeeper: two windows over one item (#1080)', () => {
  async function two(store: DraftStore, over: Partial<DraftInputs<Body>> = OPENED) {
    const a = win(store, 'a');
    const b = win(store, 'b');
    await a.open(over);
    await b.open(over);
    return { a, b };
  }

  it('neither writes over the copy of the other, whoever writes last', async () => {
    const store = createMemoryStore();
    const { a, b } = await two(store);
    await a.type('A');
    await due();
    await b.type('B');
    await due();
    await a.type('A, on');
    a.keeper.leaving();
    await vi.advanceTimersByTimeAsync(0);
    expect(bodies(store)).toEqual(['A, on', 'B']);
    expect(offered(await reopened(store, OPENED))).toEqual(['A, on', 'B']);
  });

  it('a save keeps the text of the other, offered after a reload although the item changed since', async () => {
    const store = createMemoryStore();
    const { a, b } = await two(store);
    await b.type('B');
    await due();
    await a.type('A');
    await due();
    await save(a, 'A');
    expect(bodies(store)).toEqual(['B']);
    expect(offered(await reopened(store))).toEqual(['B']);
  });

  it('marks the other’s text when the save is sent: an editor that stays or is left clears nothing', async () => {
    const store = createMemoryStore();
    const { a, b } = await two(store);
    await b.type('B');
    await due();
    a.keeper.writeNow(a.owner(), { text: '' });
    await vi.advanceTimersByTimeAsync(0);
    expect(offered(await reopened(store))).toEqual(['B']);
  });

  it('a copy stored by the earlier version under the item’s key stays too, and is offered', async () => {
    const store = createMemoryStore();
    const a = win(store, 'a');
    await a.open(OPENED);
    await store.put('u1:quiz:c1', { baseVersion: 1, savedAt: 500, body: { text: 'earlier version' } });
    await a.type('A');
    await due();
    await save(a, 'A');
    expect(bodies(store)).toEqual(['earlier version']);
    expect(offered(await reopened(store))).toEqual(['earlier version']);
  });

  it('a copy that was never to be offered (older than the item) is not made one by a save', async () => {
    const store = createMemoryStore();
    const a = win(store, 'a');
    await a.open({ id: 'c1', server: { version: 3, updated: 900 } });
    await store.put('u1:quiz:c1', { baseVersion: 1, savedAt: 500, body: { text: 'stale' } });
    await a.type('A');
    await due();
    await save(a, 'A');
    expect(offered(await reopened(store))).toEqual([]);
  });

  it('a save removes a copy that holds the same text, as a reloaded tab’s own does', async () => {
    const store = createMemoryStore();
    const before = win(store, 'before');
    await before.open(OPENED);
    await before.type('mine');
    await due();
    // The reloaded tab: the copy is on offer, and the same text is typed again and saved.
    const after = win(store, 'after');
    await after.open(OPENED);
    await after.type('mine');
    await save(after, 'mine');
    expect(store.data.size).toBe(0);
    expect(offered(after)).toEqual([]);
  });

  it('a save removes what the window restored; a closed window’s answered copy is not offered again', async () => {
    const store = createMemoryStore();
    const closed = win(store, 'closed');
    await closed.open(OPENED);
    await closed.type('from the closed window');
    await due();
    closed.keeper.disconnect();
    const a = win(store, 'a');
    await a.open(OPENED);
    a.keeper.restore(a.owner(), a.shown().offers[0]);
    await vi.advanceTimersByTimeAsync(0);
    // The form starts again with the restored text, in a keeper of the same page.
    a.keeper.disconnect();
    const form = win(store, 'a');
    await form.open({ ...OPENED, offerEnabled: false, current: { text: 'from the closed window' }, dirty: true });
    await form.type('from the closed window, on');
    await due();
    await save(form, 'from the closed window, on');
    expect(store.data.size).toBe(0);
  });

  it('leaving without saving, and reverting every edit, remove only what the window wrote', async () => {
    const store = createMemoryStore();
    const { a, b } = await two(store);
    await b.type('B');
    await due();
    await a.type('A');
    await due();
    await a.render({ current: START, dirty: false });
    expect(bodies(store)).toEqual(['B']);
    await a.type('A again');
    await due();
    a.keeper.clear(a.owner(), false);
    await vi.advanceTimersByTimeAsync(0);
    expect(bodies(store)).toEqual(['B']);
    expect(store.data.get('u1:quiz:c1~@b')).not.toHaveProperty('kept');
  });

  it('leaving without saving after a save that did not work keeps the other’s equal copy', async () => {
    const store = createMemoryStore();
    const { a, b } = await two(store);
    await b.type('same');
    await due();
    await a.type('same');
    await due();
    // Sent, refused; then the person leaves.
    a.keeper.writeNow(a.owner(), { text: 'same' });
    await vi.advanceTimersByTimeAsync(0);
    a.keeper.clear(a.owner(), false);
    await vi.advanceTimersByTimeAsync(0);
    expect([...store.data.keys()]).toEqual(['u1:quiz:c1~@b']);
  });

  it('a confirmed replacement of the content, and an item that is gone, remove every copy', async () => {
    const store = createMemoryStore();
    const { a, b } = await two(store);
    await b.type('B');
    await due();
    await store.put('u1:quiz:c1', { baseVersion: 1, savedAt: 500, body: { text: 'earlier version' } });
    a.keeper.clear(a.owner(), true);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.data.size).toBe(0);
  });

  it.each(['the item got its id', 'saved'])(
    'two new items, the first one %s: the second’s text stays "new"',
    async (how) => {
      const store = createMemoryStore();
      const { a, b } = await two(store, {});
      await b.type('second item');
      await due();
      await a.type('first item');
      await due();
      a.keeper.writeNow(a.owner(), { text: 'first item' });
      await vi.advanceTimersByTimeAsync(0);
      if (how === 'saved') a.keeper.clear(a.owner(), false);
      else
        await a.render({ id: 'c1', server: { version: 1, updated: 0 }, current: { text: 'first item' }, dirty: false });
      await vi.advanceTimersByTimeAsync(0);
      expect(texts(store)).toEqual([['u1:quiz:new~@b', 'second item']]);
      expect(offered(await reopened(store))).toEqual([]);
      expect(offered(await reopened(store, {}))).toEqual(['second item']);
    },
  );

  it('what was typed during a create moves to the new item; the other new item’s text does not', async () => {
    const store = createMemoryStore();
    const { a, b } = await two(store, {});
    await a.type('first item');
    await due();
    await b.type('second item');
    await due();
    await a.type('first item, on');
    expect(await a.keeper.keep(a.owner(), { id: 'c1', version: 1 })).toBe(true);
    expect(offered(await reopened(store, OPENED))).toEqual(['first item, on']);
    expect(offered(await reopened(store, {}))).toContain('second item');
  });

  it('a storage that refuses to delete the record of "new" leaves no rejection unhandled', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = createMemoryStore();
    const a = win(store, 'a');
    await a.open();
    await a.type('a');
    await due();
    store.delete = () => Promise.reject(new Error('refused'));
    await a.render({ id: 'c1', server: { version: 1, updated: 0 }, dirty: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(warn).toHaveBeenCalledWith('Local draft: delete failed', 'Error');
  });
});
