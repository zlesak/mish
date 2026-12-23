// @vitest-environment jsdom
// #234: the toast entry is a light stand-in; React Aria's queue and region load with the first toast.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

// The runtime chunk (React Aria) is a lazy chunk: warmed once so the first test does not wait for a cold import.
beforeAll(async () => {
  await import('../../src/primitives/Toast/runtime');
}, 60_000);
beforeEach(() => vi.resetModules());
afterEach(() => {
  cleanup();
  vi.doUnmock('../../src/primitives/Toast/runtime');
  vi.restoreAllMocks();
});

const freshEntry = () => import('../../src/entries/toast');

describe('@mish/ui/toast entry (#234)', () => {
  it('imports no React Aria and no region code statically: they are a lazy chunk', () => {
    const source = readFileSync(path.join(import.meta.dirname, '../../src/entries/toast.ts'), 'utf8');
    // Runtime imports and re-exports (type-only ones carry no code).
    const runtime = [...source.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+'([^']+)'/gms)].map((m) => m[1]);
    expect(runtime.sort()).toEqual(['../primitives/Toast/timeout', 'react']);
    expect(source).toMatch(/import\('\.\.\/primitives\/Toast\/runtime'\)/);
  });

  it('renders nothing until the first toast, then the named region with the toast', async () => {
    const { ToastRegion, showToast } = await freshEntry();
    render(<ToastRegion label="Oznámení" closeLabel="Zavřít" />);
    expect(screen.queryByRole('region', { name: 'Oznámení' })).toBeNull();
    act(() => showToast({ tone: 'danger', title: 'Chyba' }));
    expect(await screen.findByRole('region', { name: 'Oznámení' })).toBeTruthy();
    expect(await screen.findByText('Chyba')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Zavřít' })).toBeTruthy();
  });

  it('a toast shown before the region is mounted is still shown when it mounts', async () => {
    const { ToastRegion, showToast } = await freshEntry();
    showToast({ tone: 'info', title: 'Dřív než region' });
    render(<ToastRegion label="Oznámení" closeLabel="Zavřít" />);
    expect(await screen.findByText('Dřív než region')).toBeTruthy();
  });

  it('closeToast takes back a toast shown just before, and does nothing when there was never one', async () => {
    const { ToastRegion, showToast, closeToast } = await freshEntry();
    render(<ToastRegion label="Oznámení" closeLabel="Zavřít" />);
    act(() => closeToast('a'));
    expect(screen.queryByRole('region', { name: 'Oznámení' })).toBeNull();
    act(() => {
      showToast({ id: 'a', tone: 'warning', title: 'Zpět' });
      showToast({ id: 'b', tone: 'warning', title: 'Zůstane' });
      closeToast('a');
    });
    expect(await screen.findByText('Zůstane')).toBeTruthy();
    expect(screen.queryByText('Zpět')).toBeNull();
  });

  it('a failed load of the runtime is logged and never thrown into the page', async () => {
    vi.doMock('../../src/primitives/Toast/runtime', () => {
      throw new Error('chunk gone');
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { ToastRegion, showToast } = await freshEntry();
    const { container } = render(<ToastRegion label="Oznámení" closeLabel="Zavřít" />);
    act(() => showToast({ tone: 'danger', title: 'Chyba' }));
    await vi.waitFor(() => expect(error).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });

  // #679: the runtime did not arrive (offline): the message waits and is shown once, when the code can be loaded.
  it('a message whose code did not arrive is shown once after the connection is back', async () => {
    let gone = true;
    vi.doMock('../../src/primitives/Toast/runtime', async (importOriginal) => {
      if (gone) throw new Error('chunk gone');
      return importOriginal();
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { ToastRegion, showToast, closeToast } = await freshEntry();
    render(<ToastRegion label="Oznámení" closeLabel="Zavřít" />);
    act(() => {
      showToast({ id: 'q', tone: 'warning', title: 'Starší' });
      showToast({ id: 'q', tone: 'warning', title: 'Odevzdáno' });
      showToast({ id: 'x', tone: 'warning', title: 'Vzatá zpět' });
    });
    await vi.waitFor(() => expect(error).toHaveBeenCalled());
    closeToast('x');
    gone = false;
    act(() => void window.dispatchEvent(new Event('online')));
    expect(await screen.findByText('Odevzdáno')).toBeTruthy();
    act(() => void window.dispatchEvent(new Event('online')));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.getAllByText('Odevzdáno')).toHaveLength(1);
    expect(screen.queryByText('Starší')).toBeNull();
    expect(screen.queryByText('Vzatá zpět')).toBeNull();
  });

  it('a waiting message is tried again after a while, without an "online" event', async () => {
    let gone = true;
    vi.doMock('../../src/primitives/Toast/runtime', async (importOriginal) => {
      if (gone) throw new Error('chunk gone');
      return importOriginal();
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    const { ToastRegion, showToast } = await freshEntry();
    render(<ToastRegion label="Oznámení" closeLabel="Zavřít" />);
    act(() => showToast({ tone: 'warning', title: 'Počká' }));
    await act(() => vi.advanceTimersByTimeAsync(100));
    gone = false;
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(await screen.findByText('Počká')).toBeTruthy();
  });
});
