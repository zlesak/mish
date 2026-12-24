import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let status = 'signed-in';
vi.mock('@mish/auth', () => ({ authFetch: vi.fn(), getAuthClient: () => ({ getState: () => ({ status }) }) }));
const { publishSaved, sendCreate, sendSave, SAVE_GIVE_UP_MS } = await import('../src/publish');

const never = () => new Promise<never>(() => {});
const sent = { version: 3, state: 'draft', holds: () => true };

beforeEach(() => {
  status = 'signed-in';
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

/** The code (or the value) the work ended with, `undefined` while it runs. */
function watch(work: Promise<unknown>) {
  const seen: { end?: unknown } = {};
  void work.then(
    (value) => (seen.end = value),
    (error: unknown) => (seen.end = (error as { code?: string }).code),
  );
  return seen;
}

describe('a write that gets no answer (#715)', () => {
  it('a save ends as one with an unknown result, not before its time', async () => {
    const lost = { current: undefined };
    const seen = watch(sendSave(never, async () => ({ version: 3, state: 'draft' }), sent, lost));
    await vi.advanceTimersByTimeAsync(SAVE_GIVE_UP_MS - 1000);
    expect(seen.end).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1000);
    // Unchanged so far: the request may still arrive, so nothing says it was not saved.
    expect(seen.end).toBe('SAVE_UNKNOWN');
    expect(lost.current).toBe(sent);
  });

  it('a save the read finds stored is done; a read without an answer says unknown', async () => {
    const stored = { version: 4, state: 'draft' };
    const done = watch(sendSave(never, async () => stored, sent, { current: undefined }));
    const unknown = watch(sendSave(never, never, sent, { current: undefined }));
    await vi.advanceTimersByTimeAsync(2 * SAVE_GIVE_UP_MS);
    expect(done.end).toBe(stored);
    expect(unknown.end).toBe('SAVE_UNKNOWN');
  });

  it('the wait for the sign-in of an ended session does not count', async () => {
    status = 'expired';
    let answer!: (value: { version: number }) => void;
    const write = () => new Promise<{ version: number }>((resolve) => (answer = resolve));
    const seen = watch(sendSave(write, never, sent, { current: undefined }));
    await vi.advanceTimersByTimeAsync(10 * SAVE_GIVE_UP_MS);
    expect(seen.end).toBeUndefined();
    status = 'signed-in';
    answer({ version: 4 });
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.end).toEqual({ version: 4 });
  });

  it('a create is kept with its key and repeated, never made twice', async () => {
    const keys: string[] = [];
    const open = { current: undefined };
    const first = watch(
      sendCreate(
        (_, key) => (keys.push(key), never()),
        'body',
        open,
        async () => 'item',
      ),
    );
    await vi.advanceTimersByTimeAsync(SAVE_GIVE_UP_MS);
    expect(first.end).toBe('CREATE_UNKNOWN');
    const again = watch(
      sendCreate(
        async (_, key) => (keys.push(key), 'item'),
        'changed',
        open,
        async () => 'item',
      ),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(again.end).toEqual({ created: 'item', body: 'body', repeated: true });
    expect(keys[1]).toBe(keys[0]);
  });

  it('a publish says that its result is unknown', async () => {
    const seen = watch(publishSaved(never, async () => ({ version: 3, state: 'draft' }), 3));
    await vi.advanceTimersByTimeAsync(SAVE_GIVE_UP_MS);
    expect(seen.end).toBe('unknown');
  });
});
