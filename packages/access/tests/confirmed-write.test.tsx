// @vitest-environment jsdom
// A write whose answer is lost: what stands says whether it was done (#679).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@mish/api-client';
import { confirmedWrite, useConfirmedWrite } from '../src/confirmed-write';

const refused = (status: number) => new ApiError({ type: 't', title: 't', status, code: 'X' });
afterEach(() => vi.restoreAllMocks());

const asked = (send: () => Promise<string>, there = false) => ({
  send,
  holds: vi.fn(async () => there),
  done: vi.fn(),
  refused: vi.fn(),
  unknown: vi.fn(),
});

describe('confirmedWrite', () => {
  it('an answer is enough', async () => {
    const write = asked(async () => 'ok');
    await confirmedWrite(write);
    expect(write.done).toHaveBeenCalledExactlyOnceWith({ value: 'ok' });
    expect(write.holds).not.toHaveBeenCalled();
  });

  it.each([true, false])('no answer: what stands decides (%s)', async (there) => {
    const error = new TypeError('Failed to fetch');
    const write = asked(() => Promise.reject(error), there);
    await confirmedWrite(write);
    expect(write.done.mock.calls).toEqual(there ? [[{ lost: error }]] : []);
    expect(write.unknown.mock.calls).toEqual(there ? [] : [[error]]);
    expect(write.refused).not.toHaveBeenCalled();
  });

  it.each([
    ['a refusal', refused(403)],
    ['an ended sign-in', refused(401)],
  ])('%s is not read again', async (_, error) => {
    const write = asked(() => Promise.reject(error), true);
    await confirmedWrite(write);
    expect(write.refused).toHaveBeenCalledExactlyOnceWith(error);
    expect(write.holds).not.toHaveBeenCalled();
  });

  it('the caller may be unsure about more', async () => {
    const error = refused(404);
    const write = asked(() => Promise.reject(error), true);
    await confirmedWrite({ ...write, unsure: () => true });
    expect(write.done).toHaveBeenCalledExactlyOnceWith({ lost: error });
  });
});

describe('useConfirmedWrite', () => {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
  );

  it('offline says so and sends nothing', () => {
    const { result } = renderHook(() => useConfirmedWrite<string>(), { wrapper });
    act(() => result.current.setTarget('row'));
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const send = vi.fn(async () => 'ok');
    act(() => result.current.write('offline', () => asked(send)));
    expect(result.current.error).toBe('offline');
    expect(send).not.toHaveBeenCalled();
  });

  it('one write at a time, for the row asked about', async () => {
    const { result } = renderHook(() => useConfirmedWrite<string>(), { wrapper });
    let answer = (_: string) => {};
    const send = vi.fn(() => new Promise<string>((resolve) => (answer = resolve)));
    const write = vi.fn((_row: string) => asked(send));
    act(() => result.current.write('offline', write));
    expect(write).not.toHaveBeenCalled();
    act(() => result.current.setTarget('row'));
    await act(async () => {
      result.current.write('offline', write);
      result.current.write('offline', write);
    });
    expect(write).toHaveBeenCalledWith('row');
    expect(send).toHaveBeenCalledTimes(1);
    expect(result.current.pending).toBe(true);
    await act(async () => answer('ok'));
    expect(result.current.pending).toBe(false);
  });
});
