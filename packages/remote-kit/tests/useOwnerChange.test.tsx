import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@mish/api-client';
import { isNotTeacher, useOwnerChange, type OwnerChangeOptions, type OwnerTry } from '../src/useOwnerChange';

const teachers = vi.hoisted(() => ({
  list: [] as { id: string; name: string }[],
  asked: vi.fn(),
  state: { isPending: false, isPaused: false },
}));
vi.mock('@mish/api-client/users', () => ({
  useListUsers: (params: unknown, options: { query: { enabled: boolean } }) => {
    teachers.asked(params, options.query.enabled);
    const data = { elements: teachers.list, page: 0, totalPages: 1, totalElements: teachers.list.length };
    return { data, ...teachers.state };
  },
  getListUsersQueryOptions: () => ({ queryKey: ['users'], queryFn: () => Promise.reject(new Error('one page')) }),
}));

interface Thing {
  id: string;
  version: number;
  ownerId: string;
}
const thing: Thing = { id: 'x1', version: 5, ownerId: 'alice' };

const problem = (status: number, errors?: { code: string }[]) =>
  new ApiError({ type: 'about:blank', title: 'T', status, code: 'C', ...(errors ? { errors } : {}) });
const lost = () => Promise.reject(new TypeError('Failed to fetch'));
const refused = (status: number) => () => Promise.reject(problem(status));

const read = vi.fn<OwnerChangeOptions<Thing, null>['read']>();
const send = vi.fn<OwnerChangeOptions<Thing, null>['send']>();
const onDone = vi.fn();
const onStale = vi.fn();
const onReset = vi.fn();
const texts = { offline: 'offline', unknown: 'unknown', conflict: 'conflict', earlier: (name: string) => `by ${name}` };

function start(options: Partial<OwnerChangeOptions<Thing, null>> = {}) {
  const client = new QueryClient();
  return renderHook(
    (object: Thing) =>
      useOwnerChange<Thing>({ object, isAdmin: true, read, send, onDone, onStale, onReset, texts, ...options }),
    {
      initialProps: thing,
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
}
type Flow = ReturnType<typeof start>['result'];

async function pick(flow: Flow, id: string) {
  act(() => flow.current.open());
  act(() => flow.current.choose(id));
}
const confirm = (flow: Flow) => act(() => flow.current.confirm(null));
const asked = (ownerId: string, name: string, version = 5): OwnerTry<null> => ({ ownerId, name, version, extra: null });

beforeEach(() => {
  teachers.list = [
    { id: 'dana', name: 'Dana' },
    { id: 'eva', name: 'Eva' },
  ];
  teachers.state = { isPending: false, isPaused: false };
  vi.resetAllMocks();
  read.mockResolvedValue(thing);
  send.mockImplementation((_id, { ownerId, version }) => Promise.resolve({ id: 'x1', ownerId, version: version + 1 }));
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('the picker', () => {
  it('asks for teachers only while an administrator picks', () => {
    const { result } = start();
    expect(teachers.asked).toHaveBeenLastCalledWith({ role: 'teacher', size: 100 }, false);
    act(() => result.current.open());
    expect(teachers.asked).toHaveBeenLastCalledWith({ role: 'teacher', size: 100 }, true);
  });

  it.each([
    ['answered', false, false, false, false],
    ['on its way', true, false, true, false],
    ['waiting for the connection', true, true, false, true],
  ])('says whether the list is %s', (_, isPending, isPaused, loading, offline) => {
    teachers.state = { isPending, isPaused };
    const { result } = start();
    act(() => result.current.open());
    expect(result.current).toMatchObject({ loading, offline });
  });

  it('asks for nothing for anyone else', () => {
    const { result } = start({ isAdmin: false });
    act(() => result.current.open());
    expect(teachers.asked).toHaveBeenLastCalledWith({ role: 'teacher', size: 100 }, false);
  });

  it('asks for the typed text once the typing stops, and opened again for all', () => {
    vi.useFakeTimers();
    const { result } = start();
    act(() => result.current.open());
    act(() => result.current.searchFor('ev'));
    expect(teachers.asked).toHaveBeenLastCalledWith({ role: 'teacher', size: 100 }, true);
    act(() => void vi.advanceTimersByTime(250));
    expect(teachers.asked).toHaveBeenLastCalledWith({ role: 'teacher', size: 100, q: 'ev' }, true);
    act(() => result.current.open());
    act(() => void vi.advanceTimersByTime(250));
    expect(teachers.asked).toHaveBeenLastCalledWith({ role: 'teacher', size: 100 }, true);
    vi.useRealTimers();
  });

  it('confirms only a teacher whose name it knows, also one listed before the last search', () => {
    const { result } = start();
    act(() => result.current.open());
    act(() => result.current.choose('nobody'));
    expect(result.current.step).toBe('pick');
    expect(result.current.isNamed('dana')).toBe(true);
    act(() => result.current.searchFor('e'));
    teachers.list = [];
    act(() => result.current.searchFor('ev'));
    expect(result.current.isNamed('dana')).toBe(true);
    act(() => result.current.choose('dana'));
    expect(result.current.picked).toEqual({ id: 'dana', name: 'Dana' });
    expect(result.current.step).toBe('confirm');
  });

  it('a new choice clears what was said about the last try', async () => {
    send.mockImplementationOnce(lost).mockImplementationOnce(refused(422));
    const { result } = start();
    await pick(result, 'dana');
    await confirm(result);
    expect(result.current.unsure).toBe('unknown');
    act(() => result.current.back());
    act(() => result.current.choose('eva'));
    expect(result.current.unsure).toBe('');
    await confirm(result);
    expect(result.current.error).not.toBeNull();
    act(() => result.current.back());
    act(() => result.current.choose('dana'));
    expect(result.current.error).toBeNull();
  });

  it('dismissed, it closes the picker only, never the confirmation that followed', async () => {
    const { result } = start();
    act(() => result.current.open());
    act(() => result.current.dismissPicker());
    expect(result.current.step).toBeNull();
    await pick(result, 'dana');
    act(() => result.current.dismissPicker());
    expect(result.current.step).toBe('confirm');
    act(() => result.current.back());
    expect(result.current.step).toBe('pick');
  });

  it('returns the keyboard to the button that opened it', async () => {
    const button = document.body.appendChild(document.createElement('button'));
    button.dataset['opens'] = 'owner';
    const { result } = start();
    act(() => result.current.open());
    expect(document.activeElement).not.toBe(button);
    act(() => result.current.close());
    expect(document.activeElement).toBe(button);
  });

  it('asks for it once more a frame later when the closing dialog still held it', async () => {
    const button = document.body.appendChild(document.createElement('button'));
    button.dataset['opens'] = 'owner';
    // The first call is lost, as under a focus trap that is still there.
    vi.spyOn(button, 'focus').mockImplementationOnce(() => undefined);
    const { result } = start();
    act(() => result.current.open());
    act(() => result.current.close());
    expect(document.activeElement).not.toBe(button);
    await waitFor(() => expect(document.activeElement).toBe(button));
  });
});

describe('a change', () => {
  it('sent and answered is done, and the next one goes over its version', async () => {
    const { result } = start();
    await pick(result, 'dana');
    expect(onReset).toHaveBeenCalledTimes(1);
    await confirm(result);
    expect(send).toHaveBeenCalledWith('x1', asked('dana', 'Dana'));
    expect(onDone).toHaveBeenCalledWith(asked('dana', 'Dana'), undefined);
    expect(onReset).toHaveBeenCalledTimes(2);
    expect(result.current.step).toBeNull();
    expect(result.current.picked).toBeNull();
    expect(result.current.now.version).toBe(6);
    expect(result.current.busy).toBe(false);
  });

  it('offline sends nothing', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const { result } = start();
    await pick(result, 'dana');
    await confirm(result);
    expect(result.current.unsure).toBe('offline');
    expect(result.current.busy).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('refused is kept as the error, with nothing read', async () => {
    send.mockImplementation(refused(422));
    const { result } = start();
    await pick(result, 'dana');
    await confirm(result);
    expect(result.current.error).toMatchObject({ status: 422 });
    expect(result.current.unsure).toBe('');
    expect(read).not.toHaveBeenCalled();
    expect(onStale).not.toHaveBeenCalled();
  });

  it('without an answer is done when reading back shows it', async () => {
    send.mockImplementation(lost);
    read.mockResolvedValue({ ...thing, ownerId: 'dana', version: 6 });
    const { result } = start();
    await pick(result, 'dana');
    await confirm(result);
    expect(onDone).toHaveBeenCalledWith(asked('dana', 'Dana'), asked('dana', 'Dana'));
    expect(result.current.now.version).toBe(6);
  });

  it.each([
    ['nothing changed', () => Promise.resolve(thing)],
    ['the same owner two versions on', () => Promise.resolve({ ...thing, ownerId: 'dana', version: 7 })],
    ['nothing can be read', lost],
  ])('without an answer and %s is not known', async (_, found) => {
    send.mockImplementation(lost);
    read.mockImplementation(found);
    const { result } = start({ staleOnUnreadConflict: true });
    await pick(result, 'dana');
    await confirm(result);
    expect(result.current.unsure).toBe('unknown');
    expect(result.current.error).toBeNull();
    expect(result.current.step).toBe('confirm');
    expect(onDone).not.toHaveBeenCalled();
    expect(onStale).not.toHaveBeenCalled();
  });

  it('says that an earlier try made another teacher the owner, and goes on from there', async () => {
    send.mockImplementationOnce(lost).mockImplementationOnce(refused(409));
    read.mockRejectedValueOnce(new Error('down')).mockResolvedValue({ ...thing, ownerId: 'dana', version: 6 });
    const { result } = start();
    await pick(result, 'dana');
    await confirm(result);
    await pick(result, 'eva');
    await confirm(result);
    expect(result.current.unsure).toBe('by Dana');
    expect(onStale).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(2);
    await confirm(result);
    expect(send).toHaveBeenLastCalledWith('x1', asked('eva', 'Eva', 6));
  });

  it.each([false, true])('a conflict that may be with a lost try, unreadable (reread: %s)', async (reread) => {
    send.mockImplementationOnce(lost).mockImplementationOnce(refused(409));
    read.mockImplementation(lost);
    const { result } = start({ staleOnUnreadConflict: reread });
    await pick(result, 'dana');
    await confirm(result);
    await confirm(result);
    expect(result.current.unsure).toBe('unknown');
    expect(result.current.error).toBeNull();
    expect(onStale).toHaveBeenCalledTimes(reread ? 1 : 0);
  });

  it("says somebody else's change, and the next try goes over the version read", async () => {
    send.mockImplementationOnce(refused(409));
    read.mockResolvedValue({ ...thing, version: 8 });
    const { result } = start();
    await pick(result, 'dana');
    await confirm(result);
    expect(result.current.unsure).toBe('conflict');
    expect(onStale).toHaveBeenCalledTimes(1);
    expect(result.current.now.version).toBe(8);
    await confirm(result);
    expect(send).toHaveBeenLastCalledWith('x1', asked('dana', 'Dana', 8));
  });

  it("keeps somebody else's change that cannot be read as the error, and has the page read", async () => {
    send.mockImplementation(refused(409));
    read.mockImplementation(lost);
    const { result } = start();
    await pick(result, 'dana');
    await confirm(result);
    expect(result.current.error).toMatchObject({ status: 409 });
    expect(onStale).toHaveBeenCalledTimes(1);
  });

  it('forgets a lost try that a refusal shows not stored', async () => {
    send.mockImplementationOnce(lost).mockImplementation(refused(422));
    const { result } = start();
    await pick(result, 'dana');
    await confirm(result);
    await confirm(result);
    expect(read).toHaveBeenCalledTimes(2);
    await confirm(result);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('forgets a lost try when the page shows another version', async () => {
    send.mockImplementationOnce(lost).mockImplementation(refused(422));
    const { result, rerender } = start();
    await pick(result, 'dana');
    await confirm(result);
    rerender({ ...thing, version: 9 });
    await confirm(result);
    expect(read).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenLastCalledWith('x1', asked('dana', 'Dana', 9));
  });

  it('asks the remote which of the tries with that owner and version is stored', async () => {
    send.mockImplementation(lost);
    const storedTry = vi.fn<NonNullable<OwnerChangeOptions<Thing, null>['storedTry']>>();
    storedTry.mockRejectedValueOnce(new Error('down')).mockResolvedValue(false);
    read.mockResolvedValue({ ...thing, ownerId: 'dana', version: 6 });
    const { result } = start({ storedTry });
    await pick(result, 'dana');
    await confirm(result);
    expect(result.current.unsure).toBe('unknown');
    await pick(result, 'eva');
    await confirm(result);
    expect(storedTry).toHaveBeenLastCalledWith('x1', [asked('dana', 'Dana')]);
    expect(onDone).not.toHaveBeenCalled();
  });

  it('sends once however often it is confirmed while under way, and again after a refusal', async () => {
    let refuse: () => void = () => undefined;
    send.mockImplementation(() => new Promise<Thing>((_, reject) => (refuse = () => reject(problem(403)))));
    const { result } = start();
    await pick(result, 'dana');
    let sent = Promise.resolve();
    act(() => {
      sent = result.current.confirm(null);
    });
    act(() => void result.current.confirm(null));
    await waitFor(() => expect(send).toHaveBeenCalled());
    await act(async () => {
      refuse();
      await sent;
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBeInstanceOf(ApiError);
    act(() => void result.current.confirm(null));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  });

  it('shows that it is under way', async () => {
    let answer: (value: Thing) => void = () => undefined;
    send.mockImplementation(() => new Promise<Thing>((resolve) => (answer = resolve)));
    const { result } = start();
    await pick(result, 'dana');
    let sent = Promise.resolve();
    act(() => {
      sent = result.current.confirm(null);
    });
    await waitFor(() => expect(result.current.busy).toBe(true));
    await act(async () => {
      answer({ ...thing, ownerId: 'dana', version: 6 });
      await sent;
    });
    expect(result.current.busy).toBe(false);
  });
});

describe('isNotTeacher', () => {
  it('is the 422 with that code only', () => {
    expect(isNotTeacher(problem(422, [{ code: 'OWNER_NOT_TEACHER' }]))).toBe(true);
    expect(isNotTeacher(problem(422, [{ code: 'OTHER' }]))).toBe(false);
    expect(isNotTeacher(problem(400, [{ code: 'OWNER_NOT_TEACHER' }]))).toBe(false);
    expect(isNotTeacher(new Error('x'))).toBe(false);
  });
});
