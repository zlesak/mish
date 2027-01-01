// The storing of an item with versions (#1009): which requests go out, in which order, and what is said to be known
// when one of them fails.
import { beforeEach, describe, expect, it } from 'vitest';
import { ApiError, type LostSave, type OpenCreate } from '@mish/api-client';
import { storeItem, type StoreItem } from '../src/storeItem';

interface Item {
  id: string;
  version: number;
  state: string;
  name: string;
}
interface Body {
  name: string;
}

const api = (status: number, code: string, errors?: { code: string }[]) =>
  new ApiError({ type: 'about:blank', title: code, status, code, ...(errors ? { errors } : {}) });
const offline = () => new TypeError('Failed to fetch');
const otherUser = () => Object.assign(new Error('other user'), { name: 'SessionUserChangedError' });
const item = (over: Partial<Item> = {}): Item => ({ id: 'i1', version: 3, state: 'draft', name: 'Old', ...over });

let calls: unknown[][];
let answers: { create: (() => Item)[]; read: (() => Item)[]; update: (() => Item)[] };
let memory: StoreItem<Body, Item>['memory'];

const answer = (kind: keyof typeof answers) => {
  const next = answers[kind].shift();
  if (!next) throw new Error(`unexpected ${kind}`);
  return next();
};
const store = (over: Partial<StoreItem<Body, Item>> = {}) => {
  const body = over.body ?? { name: 'New' };
  return storeItem<Body, Item>({
    body,
    target: undefined,
    memory,
    create: async (sent, key) => (calls.push(['create', sent, key]), answer('create')),
    read: async (id) => (calls.push(['read', id]), answer('read')),
    update: async (id, sent) => (calls.push(['update', id, sent]), answer('update')),
    holds: (saved) => saved.name === body.name,
    onOlderCreate: (found) => void calls.push(['older', found]),
    ...over,
  });
};
const names = () => calls.map(([name]) => name);
const fail = (error: Error) => () => {
  throw error;
};
/** A create of `name` without an answer. */
const openCreate = async (name: string) => {
  answers.create = [fail(offline())];
  await store({ body: { name } });
  calls = [];
};

beforeEach(() => {
  calls = [];
  answers = { create: [], read: [], update: [] };
  memory = {
    create: { current: undefined as OpenCreate<Body> | undefined },
    lost: { current: undefined as LostSave<Item> | undefined },
    unknownPublish: { current: undefined },
  };
});

describe('a new item', () => {
  it('is created with a key, and nothing else is sent', async () => {
    const made = item({ version: 1, name: 'New' });
    answers.create = [() => made];
    expect(await store()).toEqual({ stored: made });
    expect(names()).toEqual(['create']);
    expect(calls[0]![2]).toMatch(/^[0-9a-f-]{36}$/);
    expect(memory.create.current).toBeUndefined();
  });

  it('without an answer it may be stored, and the next save repeats it with its key', async () => {
    answers.create = [fail(offline())];
    expect(await store()).toMatchObject({ failure: { known: 'unknown' }, sent: true, found: undefined });
    const key = calls[0]![2];
    const made = item({ version: 1, name: 'New' });
    answers = { create: [() => made], read: [() => made], update: [] };
    calls = [];
    expect(await store()).toEqual({ stored: made, read: made });
    expect(names()).toEqual(['create', 'read']);
    expect(calls[0]![2]).toBe(key);
    expect(memory.create.current).toBeUndefined();
  });

  it('made earlier with other content: said so, then written over the version the create made', async () => {
    await openCreate('First');
    const made = item({ version: 1, name: 'First' });
    const saved = item({ version: 2, name: 'Second' });
    answers = { create: [() => made], read: [() => made], update: [() => saved] };
    expect(await store({ body: { name: 'Second' } })).toEqual({ stored: saved });
    expect(names()).toEqual(['create', 'read', 'older', 'update']);
    expect(calls[0]![1]).toEqual({ name: 'First' });
    expect(calls[3]).toEqual(['update', 'i1', { name: 'Second', version: 1 }]);
  });

  it('made earlier: the item the caller returns is the one written over, with its version and state', async () => {
    await openCreate('First');
    const made = item({ version: 1, name: 'First' });
    const over = item({ version: 1, state: 'published', name: 'Theirs' });
    const saved = item({ version: 2, state: 'published', name: 'Second' });
    // The edit's answer is lost: the item is recognised as stored in the returned item's state.
    answers = { create: [() => made], read: [() => over, () => saved], update: [fail(offline())] };
    const outcome = await store({ body: { name: 'Second' }, onOlderCreate: () => over });
    expect(outcome).toEqual({ stored: saved });
    expect(calls).toContainEqual(['update', 'i1', { name: 'Second', version: 1 }]);
  });

  it('made earlier, its edit failing: the item is known to exist', async () => {
    await openCreate('First');
    const made = item({ version: 1, name: 'First' });
    answers = { create: [() => made], read: [() => made], update: [fail(api(403, 'NOT_PERMITTED'))] };
    const outcome = await store({ body: { name: 'Second' } });
    expect(outcome).toMatchObject({ failure: { known: 'notStored' }, sent: true, found: made });
  });

  it('made earlier, a read failing before the edit: something of this save had already left', async () => {
    await openCreate('First');
    const made = item({ version: 1, name: 'First' });
    memory.unknownPublish.current = 1;
    answers = { create: [() => made], read: [() => made, fail(offline())], update: [] };
    const outcome = await store({ body: { name: 'Second' } });
    expect(outcome).toMatchObject({ failure: { known: 'unknown' }, sent: true, found: made });
  });

  it('refused with reasons', async () => {
    answers.create = [fail(api(422, 'VALIDATION_FAILED', [{ code: 'EMPTY' }]))];
    const outcome = await store();
    expect(outcome).toMatchObject({
      failure: { known: 'refused', code: 'VALIDATION_FAILED', reasons: [{ code: 'EMPTY' }] },
    });
  });
});

describe('a stored item', () => {
  const over = (target = item()) => store({ target });

  it('is written over the version it was read at, with no read before', async () => {
    const saved = item({ version: 4, name: 'New' });
    answers.update = [() => saved];
    expect(await over()).toEqual({ stored: saved });
    expect(calls).toEqual([['update', 'i1', { name: 'New', version: 3 }]]);
  });

  it('after a publish of unknown result it is read first, and that is forgotten once saved', async () => {
    memory.unknownPublish.current = 3;
    answers = { create: [], read: [() => item()], update: [() => item({ version: 4 })] };
    await over();
    expect(names()).toEqual(['read', 'update']);
    expect(memory.unknownPublish.current).toBeUndefined();
  });

  it('published meanwhile: a conflict, nothing sent', async () => {
    memory.unknownPublish.current = 3;
    answers.read = [() => item({ state: 'published', version: 4 })];
    expect(await over()).toMatchObject({ failure: { known: 'conflict' }, sent: false });
    expect(names()).toEqual(['read']);
    expect(memory.unknownPublish.current).toBe(3);
  });

  it('the read before the write failing: not stored, nothing sent', async () => {
    memory.unknownPublish.current = 3;
    answers.read = [fail(offline())];
    expect(await over()).toMatchObject({ failure: { known: 'notStored' }, sent: false });
  });

  it('a lost answer of a save that was stored is a success', async () => {
    const saved = item({ version: 4, name: 'New' });
    answers = { create: [], read: [() => saved], update: [fail(offline())] };
    expect(await over()).toEqual({ stored: saved });
    expect(memory.lost.current).toBeUndefined();
  });

  it('a lost answer with the item unchanged: not stored', async () => {
    answers = { create: [], read: [() => item()], update: [fail(offline())] };
    expect(await over()).toMatchObject({ failure: { known: 'notStored' }, error: { code: 'NOT_SAVED' } });
  });

  it('a lost answer that cannot be checked: unknown, and the next save reads before it writes', async () => {
    answers = { create: [], read: [fail(offline())], update: [fail(offline())] };
    expect(await over()).toMatchObject({ failure: { known: 'unknown' }, sent: true });
    const saved = item({ version: 4, name: 'New' });
    answers = { create: [], read: [() => saved], update: [() => item({ version: 5 })] };
    calls = [];
    await over();
    expect(calls).toEqual([
      ['read', 'i1'],
      ['update', 'i1', { name: 'New', version: 4 }],
    ]);
  });

  it.each([
    ['conflict', api(409, 'VERSION_CONFLICT'), 'conflict'],
    ['refusal without reasons', api(422, 'VALIDATION_FAILED'), 'notStored'],
    ['ended session', api(401, 'UNAUTHENTICATED'), 'notStored'],
    ['another person signed in', otherUser(), 'otherUser'],
  ])('%s: %s', async (_, error, known) => {
    answers.update = [fail(error)];
    expect(await over()).toMatchObject({ failure: { known }, error, sent: true });
  });
});

// "notStored" only where nothing was sent or the server said no.
describe('something may be stored', () => {
  const alreadyDone = () => api(409, 'REQUEST_ALREADY_DONE');
  const signedOut = () => api(401, 'UNAUTHENTICATED');
  const unknown = { failure: { known: 'unknown' } };

  it('a create already done that is not named', async () => {
    answers.create = [fail(alreadyDone())];
    expect(await store()).toMatchObject(unknown);
  });

  it('a repeated create already done that is not named', async () => {
    await openCreate('New');
    answers.create = [fail(alreadyDone())];
    expect(await store()).toMatchObject(unknown);
  });

  it('a lost answer of a save, then signed out on the read', async () => {
    answers = { create: [], read: [fail(signedOut())], update: [fail(offline())] };
    expect(await store({ target: item() })).toMatchObject(unknown);
  });

  it.each([
    ['no answer', offline()],
    ['the ended sign-in', signedOut()],
  ])('an earlier lost save whose check before the write meets %s (#1050)', async (_, error) => {
    memory.lost.current = { version: 3, state: 'draft', holds: () => false };
    answers = { create: [], read: [fail(error)], update: [] };
    expect(await store({ target: item() })).toMatchObject({ ...unknown, sent: false });
  });

  it('an earlier lost save whose item the server no longer has: not stored (#1050)', async () => {
    memory.lost.current = { version: 3, state: 'draft', holds: () => false };
    answers = { create: [], read: [fail(api(404, 'NOT_FOUND'))], update: [] };
    expect(await store({ target: item() })).toMatchObject({ failure: { known: 'notStored' } });
  });

  it('a save refused for being signed out is not stored, whatever an earlier one left open', async () => {
    memory.lost.current = { version: 3, state: 'draft', holds: () => false };
    answers = { create: [], read: [() => item()], update: [fail(signedOut())] };
    expect(await store({ target: item() })).toMatchObject({ failure: { known: 'notStored' } });
  });

  it('a lost answer with the item found unchanged stays not stored', async () => {
    answers = { create: [], read: [() => item()], update: [fail(offline())] };
    expect(await store({ target: item() })).toMatchObject({ failure: { known: 'notStored' } });
  });

  it('a repeated create answered, then signed out on the read', async () => {
    await openCreate('New');
    answers = { create: [() => item()], read: [fail(signedOut())], update: [] };
    expect(await store()).toMatchObject(unknown);
  });

  it('a repeated create refused for being signed out: the earlier one is still open', async () => {
    await openCreate('New');
    answers.create = [fail(signedOut())];
    expect(await store()).toMatchObject(unknown);
  });

  it('a create already done and named, then signed out on the read', async () => {
    const named = new ApiError({
      type: 'about:blank',
      title: 'done',
      status: 409,
      code: 'REQUEST_ALREADY_DONE',
      params: { id: 'i1' },
    });
    answers = { create: [fail(named)], read: [fail(signedOut())], update: [] };
    expect(await store()).toMatchObject(unknown);
  });

  it('a first create refused for being signed out is not stored', async () => {
    answers.create = [fail(signedOut())];
    expect(await store()).toMatchObject({ failure: { known: 'notStored' } });
  });
});

describe('a repeated create', () => {
  it('gives the item read after it', async () => {
    await openCreate('New');
    const made = item({ version: 1, name: 'New' });
    const now = item({ version: 2, name: 'Changed by another' });
    answers = { create: [() => made], read: [() => now], update: [] };
    expect(await store()).toEqual({ stored: made, read: now });
  });

  it('with other content: the read item is handed on, and the edit waits for the caller', async () => {
    await openCreate('First');
    const made = item({ version: 1, name: 'First' });
    const now = item({ version: 1, name: 'First, as read' });
    answers = { create: [() => made], read: [() => now], update: [() => item({ version: 2 })] };
    await store({
      body: { name: 'Second' },
      onOlderCreate: async (found, read) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        calls.push(['older', found, read]);
      },
    });
    expect(names()).toEqual(['create', 'read', 'older', 'update']);
    expect(calls[2]).toEqual(['older', made, now]);
  });
});

// What courses and groups need besides.
describe('a form with its own rule', () => {
  it('a save that sets the state is found stored in that state', async () => {
    const saved = item({ version: 4, name: 'New', state: 'published' });
    answers = { create: [], read: [() => saved], update: [fail(offline())] };
    expect(await store({ target: item(), state: 'published' })).toEqual({ stored: saved });
  });

  it('compared by the read item: holding the body it is done, whatever the create was sent with', async () => {
    await openCreate('First');
    const made = item({ version: 1, name: 'First' });
    const now = item({ version: 2, name: 'Second' });
    answers = { create: [() => made], read: [() => now], update: [] };
    expect(await store({ body: { name: 'Second' }, asRead: true })).toEqual({ stored: made, read: now });
    expect(names()).toEqual(['create', 'read']);
  });

  it('compared by the read item: not holding the body it is written, though the create sent it', async () => {
    await openCreate('New');
    const made = item({ version: 1, name: 'New' });
    const now = item({ version: 2, name: 'Changed by another' });
    answers = { create: [() => made], read: [() => now], update: [fail(api(409, 'VERSION_CONFLICT'))] };
    expect(await store({ asRead: true })).toMatchObject({ failure: { known: 'conflict' }, found: made });
    expect(names()).toEqual(['create', 'read', 'older', 'update']);
  });
});
