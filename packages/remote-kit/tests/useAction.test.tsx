// @vitest-environment jsdom
// `useAction` of @mish/api-client, the one way a page sends a single write; tested here, where a DOM is at hand.
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAction } from '@mish/api-client';

function start() {
  const client = new QueryClient();
  return renderHook(() => useAction<'a' | 'b'>(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}
/** A request that waits until it is let go. */
function held() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  return { request: vi.fn(() => gate), release };
}

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});

describe('useAction', () => {
  it('runs a key once while it is under way, another key beside it, and the same one again afterwards', async () => {
    const { result } = start();
    const first = held();
    const other = held();
    let sent = Promise.resolve();
    act(() => {
      sent = result.current.run(first.request, 'a');
      void result.current.run(first.request, 'a');
    });
    expect(result.current.isRunning()).toBe(true);
    await waitFor(() => expect(result.current.pending).toBe('a'));
    act(() => void result.current.run(other.request, 'b'));
    await waitFor(() => expect(result.current.pending).toBe('b'));
    await act(async () => {
      first.release();
      other.release();
      await sent;
    });
    await waitFor(() => expect(result.current.pending).toBeNull());
    expect(result.current.isRunning()).toBe(false);
    expect(first.request).toHaveBeenCalledTimes(1);
    expect(other.request).toHaveBeenCalledTimes(1);
    await act(() => result.current.run(first.request, 'a'));
    expect(first.request).toHaveBeenCalledTimes(2);
  });

  it('shows the one that still runs when a later one ends first', async () => {
    const { result } = start();
    const first = held();
    const later = held();
    let sent = Promise.resolve();
    act(() => void result.current.run(first.request, 'a'));
    act(() => {
      sent = result.current.run(later.request, 'b');
    });
    await act(async () => {
      later.release();
      await sent;
    });
    expect(result.current.pending).toBe('a');
    await act(async () => first.release());
    await waitFor(() => expect(result.current.pending).toBeNull());
  });

  it('sets no timers over and over while an answer is awaited on a page that was left', async () => {
    const { result, unmount } = start();
    const wait = held();
    act(() => void result.current.run(wait.request, 'a'));
    await waitFor(() => expect(wait.request).toHaveBeenCalled());
    unmount();
    const timers = vi.spyOn(globalThis, 'setTimeout');
    await new Promise((resolve) => setTimeout(resolve, 100));
    // This wait and at most a clean-up: a timer set again and again gives dozens.
    expect(timers.mock.calls.length).toBeLessThan(5);
    timers.mockRestore();
    wait.release();
  });

  it('sends at once without a connection, and never again by itself', async () => {
    onlineManager.setOnline(false);
    const { result } = start();
    const request = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
    await act(async () => {
      await result.current.run(request, 'a').catch(() => undefined);
    });
    await act(async () => onlineManager.setOnline(true));
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('goes on to its end when the page is left', async () => {
    const { result, unmount } = start();
    const after = vi.fn();
    const wait = held();
    let sent = Promise.resolve();
    act(() => {
      sent = result.current.run(async () => {
        await wait.request();
        after();
      }, 'a');
    });
    await waitFor(() => expect(wait.request).toHaveBeenCalled());
    unmount();
    wait.release();
    await sent;
    expect(after).toHaveBeenCalled();
  });
});
