// @vitest-environment jsdom
// #234: the toast entry is a light stand-in; React Aria's queue and region load with the first toast.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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
});
