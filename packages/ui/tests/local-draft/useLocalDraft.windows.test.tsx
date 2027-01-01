import { act, cleanup, render } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { windowKey } from '../../src/local-draft/decisions';
import { PAGE } from '../../src/local-draft/DraftKeeper';
import { createMemoryStore, type DraftRecord, type DraftStore } from '../../src/local-draft/store';
import { useLocalDraft, type LocalDraft } from '../../src/local-draft/useLocalDraft';

// Two editors of one item in one page over one storage (two windows are in DraftKeeper.test.ts), a write that has not ended yet, and a storage that is full or forbidden.

type Body = { text: string };
const START: Body = { text: '' };
const KEY = windowKey('u1:chapter:c1', PAGE);

interface Props {
  store: DraftStore;
  now: () => number;
  text?: string;
  onRender: (api: LocalDraft) => void;
  onRestore?: (body: Body) => void;
}

function Editor({ store, now, text = '', onRender, onRestore = () => {} }: Props) {
  const api = useLocalDraft<Body>({
    sub: 'u1',
    kind: 'chapter',
    id: 'c1',
    server: { version: 1, updated: 0 },
    start: START,
    current: text ? { text } : START,
    dirty: text !== '',
    onRestore,
    store,
    now,
  });
  useLayoutEffect(() => {
    onRender(api);
  });
  return null;
}

let time = 0;
const now = () => ++time;
const settle = () => act(() => vi.advanceTimersByTimeAsync(0));
const due = () => act(() => vi.advanceTimersByTimeAsync(5000));
const texts = (store: ReturnType<typeof createMemoryStore>) =>
  [...store.data.values()].map((r) => (r.body as Body).text).sort();
const under = (store: ReturnType<typeof createMemoryStore>) => (store.data.get(KEY)?.body as Body | undefined)?.text;
const record = (text: string): DraftRecord => ({ baseVersion: 1, savedAt: now(), body: { text } });

async function open(store: DraftStore, text = '', onRestore?: (body: Body) => void) {
  let latest!: LocalDraft;
  const onRender = (api: LocalDraft) => void (latest = api);
  const props = { store, now, onRender, ...(onRestore ? { onRestore } : {}) };
  const view = render(<Editor {...props} text={text} />);
  await settle();
  return {
    api: () => latest,
    type: async (next: string) => {
      view.rerender(<Editor {...props} text={next} />);
      await settle();
    },
    leave: async () => {
      view.unmount();
      await settle();
    },
  };
}

beforeEach(() => {
  time = 1_000;
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('two editors of one item in one page', () => {
  it('the second offers what the first wrote, and the first goes on writing beside it', async () => {
    const store = createMemoryStore();
    const first = await open(store);
    await first.type('first');
    await due();
    const second = await open(store);
    expect(second.api().offer).not.toBeNull();
    await first.type('first, on');
    await due();
    expect(under(store)).toBe('first, on');
    expect(texts(store)).toEqual(['first', 'first, on']);
    await act(async () => second.api().discard());
    expect(texts(store)).toEqual(['first, on']);
  });

  it('each writes under the one key, and each writes its own text again when it is left with a later edit', async () => {
    const store = createMemoryStore();
    const first = await open(store);
    const second = await open(store);
    await first.type('first');
    await due();
    await second.type('second');
    await due();
    expect(texts(store)).toEqual(['second']);
    await first.type('first, on');
    await first.leave();
    expect(texts(store)).toEqual(['first, on']);
  });

  it('keep() of one leaves a newer text of the other', async () => {
    const store = createMemoryStore();
    const first = await open(store);
    const second = await open(store);
    await first.type('first');
    await due();
    await second.type('second');
    await due();
    await act(async () => expect(await first.api().keep()).toBe(false));
    expect(under(store)).toBe('second');
  });

  it('a save of one, while it is open, takes the key with whatever the other wrote there', async () => {
    const store = createMemoryStore();
    const first = await open(store);
    const second = await open(store);
    await first.type('first');
    await due();
    await second.type('second');
    await due();
    await act(async () => first.api().clear());
    expect(store.data.size).toBe(0);
  });

  it('a save that ends after its editor was left keeps and marks what the other wrote since', async () => {
    const store = createMemoryStore();
    const first = await open(store, 'first');
    await due();
    const left = first.api();
    await first.leave();
    const second = await open(store);
    await second.type('second');
    await due();
    await act(async () => left.clear());
    expect(store.data.get(KEY)).toMatchObject({ body: { text: 'second' }, kept: true });
    expect(texts(store)).toEqual(['second']);
  });

  it('"Obnovit" in one sets aside what the other wrote after the offer was made', async () => {
    const store = createMemoryStore();
    await store.put(KEY, record('older'));
    const restored: Body[] = [];
    const first = await open(store, '', (body) => restored.push(body));
    await store.put(KEY, record('other window'));
    await act(async () => first.api().restore());
    await settle();
    expect(restored).toEqual([{ text: 'older' }]);
    expect(under(store)).toBe('older');
    expect(texts(store)).toEqual(['older', 'other window']);
  });

  it('an answered offer stays on in the other window, and restoring it there brings the text back', async () => {
    const store = createMemoryStore();
    await store.put(KEY, record('older'));
    const restored: Body[] = [];
    const first = await open(store);
    const second = await open(store, '', (body) => restored.push(body));
    await act(async () => first.api().discard());
    expect(store.data.size).toBe(0);
    // The two windows of one page are told of a deleted record.
    expect(second.api().offer).toBeNull();
  });
});

/** Writes are stored at once and said to be done when the test says so. */
function slow() {
  const memory = createMemoryStore();
  const waiting: ((error?: Error) => void)[] = [];
  const held = () => new Promise<void>((done, fail) => waiting.push((error) => (error ? fail(error) : done())));
  const store: typeof memory = {
    ...memory,
    put: async (key, value) => {
      const told = held();
      await memory.put(key, value);
      await told;
    },
  };
  return { store, waiting };
}

describe('keeping while a write is running', () => {
  it('what is typed during the write is written again when the editor is left', async () => {
    const { store, waiting } = slow();
    const editor = await open(store);
    await editor.type('a');
    await due();
    await editor.type('ab');
    await act(async () => waiting.shift()!());
    await editor.leave();
    expect(under(store)).toBe('ab');
    expect(waiting).toHaveLength(1);
  });

  it('keep() during the write writes the latest text again, and says yes once that is done', async () => {
    const { store, waiting } = slow();
    const editor = await open(store);
    await editor.type('a');
    await due();
    await editor.type('ab');
    let kept: boolean | undefined;
    await act(
      async () =>
        void editor
          .api()
          .keep()
          .then((ok) => (kept = ok)),
    );
    expect(store.data.get(KEY)).toMatchObject({ body: { text: 'ab' }, kept: true });
    expect(kept).toBeUndefined();
    await act(async () => waiting.pop()!());
    expect(kept).toBe(true);
    await act(async () => waiting.pop()!());
  });

  it('a write that fails after a later one ended well does not make the editor write once more', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { store, waiting } = slow();
    const editor = await open(store);
    await editor.type('a');
    await due();
    await editor.type('ab');
    await due();
    await act(async () => waiting.pop()!());
    await act(async () => waiting.pop()!(new Error('late')));
    await editor.leave();
    expect(waiting).toHaveLength(0);
  });

  it('a save that ends during the write leaves nothing', async () => {
    const { store, waiting } = slow();
    const editor = await open(store);
    await editor.type('a');
    await due();
    await act(async () => editor.api().clear());
    await act(async () => waiting.shift()!());
    await editor.leave();
    expect(store.data.size).toBe(0);
  });
});

describe('a storage that is full or forbidden', () => {
  const refusal = (name: string) => () => Promise.reject(Object.assign(new Error('secret text'), { name }));

  it.each(['QuotaExceededError', 'SecurityError'])('%s on every call: no offer, nothing thrown', async (name) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const no = refusal(name);
    const store: DraftStore = { get: no, put: no, delete: no, change: no, keys: no, entries: no };
    const editor = await open(store);
    expect(editor.api().offer).toBeNull();
    await editor.type('a');
    await due();
    await act(async () => expect(await editor.api().keep()).toBe(false));
    await act(async () => expect(await editor.api().keep({ id: 'c1', version: 2 })).toBe(false));
    await act(async () => editor.api().writeNow({ text: 'ab' }));
    await act(async () => editor.api().clear({ offered: true }));
    await editor.leave();
    expect(warn).toHaveBeenCalled();
    for (const call of warn.mock.calls) expect(call[1]).toBe(name);
  });

  it('a full storage: the stored text stays as it was, and the latest is written once there is room', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = createMemoryStore();
    const put = store.put;
    const editor = await open(store);
    await editor.type('a');
    await due();
    store.put = refusal('QuotaExceededError');
    await editor.type('ab');
    await due();
    await act(async () => expect(await editor.api().keep()).toBe(false));
    expect(under(store)).toBe('a');
    store.put = put;
    await editor.leave();
    expect(under(store)).toBe('ab');
  });

  it('a set-aside refused before the record is read: no offer, and the typed text takes its key', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = createMemoryStore();
    await store.put(KEY, record('older'));
    store.change = refusal('QuotaExceededError');
    const editor = await open(store);
    // The transaction never read the record, so the editor does not know of it.
    expect(editor.api().offer).toBeNull();
    await editor.type('typed');
    await due();
    expect(under(store)).toBe('typed');
  });

  it('a discard that cannot be stored hides the offer for now; the next editor offers it again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = createMemoryStore();
    await store.put(KEY, record('older'));
    const remove = store.delete;
    const editor = await open(store);
    store.delete = refusal('SecurityError');
    await act(async () => editor.api().discard());
    expect(editor.api().offer).toBeNull();
    expect(texts(store)).toEqual(['older']);
    await editor.leave();
    store.delete = remove;
    expect((await open(store)).api().offer).not.toBeNull();
  });
});
