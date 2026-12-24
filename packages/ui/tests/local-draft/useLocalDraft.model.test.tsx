import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryStore, shouldOffer } from '../../src/local-draft/store';
import { useLocalDraft, type LocalDraft } from '../../src/local-draft/useLocalDraft';

// Random steps of two editors of one chapter over one store: the one that was left, whose save may end late and
// succeed, and the one open now. Whatever the order, a typed text is the server's, in the open form, or offered after a
// reload, unless the author saved it (and typed on in that form) or discarded it.

type Body = { text: string };
type Store = ReturnType<typeof createMemoryStore>;

const RUNS = 500;
const STEPS = 18;
// Typing, sending and answering come more often: a save that ends late needs all of them in one run.
const STEP_KINDS = 'type type type type leave open open restore discard send send answer answer reload'.split(' ');

/** mulberry32: the same steps every time. */
function random(seed: number) {
  let a = seed;
  return (n: number) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}

interface Form {
  body: Body;
  /** What the form started from; a form with something else is unsaved. */
  start: Body;
  dirty: boolean;
}
interface Open {
  form: Form;
  api: LocalDraft;
  type: (body: Body) => void;
  unmount: () => void;
  /** The form's own save ended and it stays: what the server has now. */
  saved: (server: Server) => void;
}
interface Server {
  version: number;
  updated: number;
  text: string;
}

function Editor(p: {
  store: Store;
  restored: Body | undefined;
  server: Server;
  now: () => number;
  onRestore: (body: Body) => void;
  out: Open;
}) {
  const [start] = useState<Body>(() => ({ text: p.server.text }));
  const [server, setServer] = useState(p.server);
  const [body, setBody] = useState<Body>(p.restored ?? start);
  const dirty = body.text !== start.text;
  const api = useLocalDraft<Body>({
    sub: 'u1',
    kind: 'chapter',
    id: 'c1',
    server: { version: server.version, updated: server.updated },
    start,
    current: body,
    dirty,
    offerEnabled: p.restored === undefined,
    onRestore: p.onRestore,
    store: p.store,
    now: p.now,
  });
  useEffect(() => {
    Object.assign(p.out, { api, form: { body, start, dirty }, type: setBody, saved: setServer });
  }, [p.out, api, body, start, dirty]);
  return api.offer ? (
    <>
      <button onClick={api.restore}>restore</button>
      <button onClick={api.discard}>discard</button>
    </>
  ) : null;
}

const settle = () => act(() => vi.advanceTimersByTimeAsync(0));

async function run(seed: number) {
  const pick = random(seed);
  const store = createMemoryStore();
  let time = 1_000;
  const now = () => ++time;
  const server: Server = { version: 1, updated: 0, text: '' };
  /** Texts the author still counts on. */
  const alive = new Set<string>();
  const steps: string[] = [];
  let typed = 0;
  let open: Open | undefined;
  /** Saves sent and not answered; `left` once their editor is gone. */
  let saves: { from: Open; sent: string; left: boolean }[] = [];

  const mount = async (restored?: Body) => {
    const out = {} as Open;
    const view = render(
      <Editor
        store={store}
        restored={restored}
        server={{ ...server }}
        now={now}
        out={out}
        onRestore={(body) => void (restoredNext = body)}
      />,
    );
    out.unmount = view.unmount;
    open = out;
    await settle();
  };
  let restoredNext: Body | undefined;
  const leave = async () => {
    if (!open) return;
    for (const save of saves) if (save.from === open) save.left = true;
    open.unmount();
    open = undefined;
    await settle();
  };

  for (let i = 0; i < STEPS; i++) {
    const step = STEP_KINDS[pick(STEP_KINDS.length)]!;
    steps.push(step);
    if (step === 'type' && open) {
      const text = `t${++typed}`;
      alive.delete(open.form.body.text);
      alive.add(text);
      await act(async () => open!.type({ text }));
      if (pick(2)) await act(() => vi.advanceTimersByTimeAsync(5000));
    } else if (step === 'leave') {
      await leave();
    } else if (step === 'open') {
      await leave();
      await mount();
    } else if (step === 'reload') {
      await leave();
      saves = [];
      await mount();
    } else if ((step === 'restore' || step === 'discard') && open && screen.queryByText(step)) {
      const before = new Set([...store.data.values()].map((r) => (r.body as Body).text));
      restoredNext = undefined;
      await act(async () => void fireEvent.click(screen.getByText(step)));
      await settle();
      if (step === 'discard') {
        for (const text of before)
          if (![...store.data.values()].some((r) => (r.body as Body).text === text)) alive.delete(text);
      } else if (restoredNext) {
        const restored: Body = restoredNext;
        // As the apps: the editor is mounted anew from the restored text.
        for (const save of saves) if (save.from === open) save.left = true;
        open.unmount();
        await mount(restored);
        // The form opened once more, before the restored one writes again.
        if (pick(2)) {
          const restoredEditor: Open = open!;
          await mount();
          await leave();
          open = restoredEditor;
        }
      }
    } else if (step === 'send' && open?.form.dirty) {
      const from = open;
      from.api.writeNow(from.form.body);
      saves.push({ from, sent: from.form.body.text, left: false });
      await settle();
    } else if (step === 'answer' && saves.length > 0) {
      const [save] = saves.splice(pick(saves.length), 1);
      const { from, sent, left } = save!;
      const last = from.form.body.text;
      server.version++;
      server.text = sent;
      server.updated = now();
      alive.delete(sent);
      await act(async () => {
        if (last === sent) from.api.clear();
        else if (left && !(await from.api.keep({ id: 'c1', version: server.version }))) from.api.clear();
      });
      // An editor whose save ended with nothing typed since goes to the detail page; one typed on stays.
      if (!left && last === sent) await leave();
      else if (!left) await act(async () => from.saved({ ...server }));
      await settle();
    }
    // What a page opened anew would offer.
    const offered = new Set(
      [...store.data]
        .filter(([at, record]) => at !== 'u1:chapter:c1' || shouldOffer({ record, server, sameAsStart: false }))
        .map(([, r]) => (r.body as Body).text),
    );
    const lost = [...alive].filter((t) => t !== server.text && !offered.has(t) && open?.form.body.text !== t);
    if (lost.length > 0) return `seed ${seed}: lost ${lost.join()} after ${steps.join(' ')}`;
  }
  await leave();
  return undefined;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('useLocalDraft: random steps of two editors (#732)', () => {
  it('no typed text is out of reach without a save or a discard', async () => {
    const failures: string[] = [];
    for (let seed = 1; seed <= RUNS && failures.length < 3; seed++) {
      const failure = await run(seed);
      if (failure) failures.push(failure);
      cleanup();
    }
    expect(failures).toEqual([]);
  }, 60_000);
});
