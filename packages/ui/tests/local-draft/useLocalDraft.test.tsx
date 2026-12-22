import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalDraftOffer } from '../../src/local-draft/LocalDraftOffer';
import { createMemoryStore, MAX_DRAFT_AGE_MS, type DraftStore } from '../../src/local-draft/store';
import { useLocalDraft } from '../../src/local-draft/useLocalDraft';

type Body = { text: string };
const START: Body = { text: '' };
const NOW = 1_000_000;

interface Props {
  store: DraftStore;
  current: Body;
  dirty: boolean;
  server?: { version: number; updated: number | null };
  sub?: string | undefined;
  id?: string;
  onRestore?: (b: Body) => void;
  offerEnabled?: boolean;
}
let api: ReturnType<typeof useLocalDraft<Body>>;
function Harness(p: Props) {
  const own = useLocalDraft<Body>({
    sub: 'sub' in p ? p.sub : 'u1',
    kind: 'chapter',
    ...(p.id ? { id: p.id } : {}),
    ...(p.server ? { server: p.server } : {}),
    start: START,
    current: p.current,
    dirty: p.dirty,
    ...(p.offerEnabled === undefined ? {} : { offerEnabled: p.offerEnabled }),
    onRestore: p.onRestore ?? (() => {}),
    store: p.store,
    debounceMs: 5000,
    now: () => NOW,
  });
  useEffect(() => {
    api = own;
  });
  return own.offer ? (
    <LocalDraftOffer
      title="Obnovit?"
      warning={own.offer.outdated ? 'Mezitím se změnila' : undefined}
      restoreLabel="Obnovit"
      discardLabel="Zahodit"
      onRestore={own.restore}
      onDiscard={own.discard}
    />
  ) : null;
}

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => vi.useRealTimers());

describe('useLocalDraft', () => {
  it('NAV-007: writes every five seconds while dirty, once for many changes', async () => {
    const store = createMemoryStore();
    const put = vi.spyOn(store, 'put');
    const { rerender } = render(<Harness store={store} current={START} dirty={false} />);
    rerender(<Harness store={store} current={{ text: 'a' }} dirty />);
    rerender(<Harness store={store} current={{ text: 'ab' }} dirty />);
    expect(put).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(put).toHaveBeenCalledTimes(1);
    expect(store.data.get('u1:chapter:new')).toEqual({ baseVersion: null, savedAt: NOW, body: { text: 'ab' } });
  });

  it('NAV-007: writes nothing while the editor is clean', async () => {
    const store = createMemoryStore();
    render(<Harness store={store} current={START} dirty={false} />);
    await act(() => vi.advanceTimersByTimeAsync(20000));
    expect(store.data.size).toBe(0);
  });

  it('NAV-007: writes nothing without a user id', async () => {
    const store = createMemoryStore();
    render(<Harness store={store} current={{ text: 'a' }} dirty sub={undefined} />);
    await act(() => vi.advanceTimersByTimeAsync(20000));
    expect(store.data.size).toBe(0);
  });

  it('NAV-007: clear() deletes the record and nothing is written after it', async () => {
    const store = createMemoryStore();
    await store.put('u1:chapter:new', { baseVersion: null, savedAt: NOW, body: { text: 'old' } });
    const { rerender } = render(<Harness store={store} current={START} dirty={false} />);
    rerender(<Harness store={store} current={{ text: 'a' }} dirty />);
    act(() => api.clear());
    await act(() => vi.advanceTimersByTimeAsync(10000));
    expect(store.data.size).toBe(0);
  });

  it('#574: clear() of an editor that was left keeps a record written since, and deletes its own', async () => {
    const store = createMemoryStore();
    const record = (savedAt: number) => ({ baseVersion: null, savedAt, body: { text: 'x' } });
    const { unmount } = render(<Harness store={store} current={START} dirty={false} />);
    const left = api;
    unmount();
    await store.put('u1:chapter:new', record(NOW + 5000));
    await act(async () => left.clear());
    expect(store.data.has('u1:chapter:new')).toBe(true);
    await store.put('u1:chapter:new', record(NOW));
    await act(async () => left.clear());
    expect(store.data.size).toBe(0);
  });

  it('#574: an editor mounted twice by StrictMode is open: clear() deletes whatever is stored', async () => {
    const store = createMemoryStore();
    await store.put('u1:chapter:new', { baseVersion: null, savedAt: NOW + 5000, body: { text: 'x' } });
    render(
      <StrictMode>
        <Harness store={store} current={START} dirty={false} />
      </StrictMode>,
    );
    await act(async () => api.clear());
    expect(store.data.size).toBe(0);
  });

  it('NAV-007: offers a stored newer version and restores it', async () => {
    const store = createMemoryStore();
    await store.put('u1:chapter:c1', { baseVersion: 2, savedAt: NOW, body: { text: 'rozepsáno' } });
    const onRestore = vi.fn();
    render(
      <Harness
        store={store}
        current={START}
        dirty={false}
        id="c1"
        server={{ version: 2, updated: NOW - 5000 }}
        onRestore={onRestore}
      />,
    );
    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(await screen.findByRole('button', { name: 'Obnovit' }));
    expect(onRestore).toHaveBeenCalledWith({ text: 'rozepsáno' });
    expect(screen.queryByRole('button', { name: 'Obnovit' })).toBeNull();
  });

  it('NAV-007: does not offer a record older than the server version', async () => {
    const store = createMemoryStore();
    await store.put('u1:chapter:c1', { baseVersion: 1, savedAt: NOW - 9000, body: { text: 'staré' } });
    render(
      <Harness store={store} current={START} dirty={false} id="c1" server={{ version: 3, updated: NOW - 5000 }} />,
    );
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(screen.queryByRole('button', { name: 'Obnovit' })).toBeNull();
  });

  it('NAV-007: warns that the entity changed in the meantime when the base version is behind', async () => {
    const store = createMemoryStore();
    await store.put('u1:chapter:c1', { baseVersion: 1, savedAt: NOW, body: { text: 'x' } });
    render(
      <Harness store={store} current={START} dirty={false} id="c1" server={{ version: 3, updated: NOW - 5000 }} />,
    );
    expect(await screen.findByText('Mezitím se změnila')).toBeTruthy();
  });

  it('NAV-007: Zahodit deletes the record', async () => {
    const store = createMemoryStore();
    await store.put('u1:chapter:new', { baseVersion: null, savedAt: NOW, body: { text: 'x' } });
    render(<Harness store={store} current={START} dirty={false} />);
    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(await screen.findByRole('button', { name: 'Zahodit' }));
    await waitFor(() => expect(store.data.size).toBe(0));
  });

  it('NAV-007: another user of the browser gets no offer, and their fresh record is left alone (#234)', async () => {
    const store = createMemoryStore();
    await store.put('u2:chapter:new', { baseVersion: null, savedAt: NOW, body: { text: 'cizí' } });
    render(<Harness store={store} current={START} dirty={false} />);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(screen.queryByRole('button', { name: 'Obnovit' })).toBeNull();
    expect(store.data.has('u2:chapter:new')).toBe(true);
  });

  it('R57: records of any user older than seven days are purged at start', async () => {
    const store = createMemoryStore();
    const old = NOW - MAX_DRAFT_AGE_MS - 1;
    await store.put('u2:chapter:new', { baseVersion: null, savedAt: old, body: { text: 'cizí' } });
    await store.put('u1:quiz:q9', { baseVersion: 1, savedAt: old, body: { text: 'moje' } });
    render(<Harness store={store} current={START} dirty={false} />);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(store.data.size).toBe(0);
  });

  it('#234 NIT-3: reverting every edit deletes the record written before, so it is not offered stale next time', async () => {
    const store = createMemoryStore();
    const { rerender } = render(<Harness store={store} current={START} dirty={false} />);
    await act(() => vi.advanceTimersByTimeAsync(100));
    rerender(<Harness store={store} current={{ text: 'a' }} dirty />);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(store.data.get('u1:chapter:new')?.body).toEqual({ text: 'a' });
    rerender(<Harness store={store} current={START} dirty={false} />);
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(store.data.size).toBe(0);
  });

  it('#234 NIT-3: a restored draft whose edits are all reverted afterwards is deleted too', async () => {
    const store = createMemoryStore();
    await store.put('u1:chapter:new', { baseVersion: null, savedAt: NOW, body: { text: 'rozepsáno' } });
    const { rerender } = render(<Harness store={store} current={START} dirty={false} />);
    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(await screen.findByRole('button', { name: 'Obnovit' }));
    rerender(<Harness store={store} current={{ text: 'rozepsáno' }} dirty />);
    rerender(<Harness store={store} current={START} dirty={false} />);
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(store.data.size).toBe(0);
  });

  it('#234 NIT-3: reverting before the first write cancels the write; a clean editor deletes nothing it never wrote', async () => {
    const store = createMemoryStore();
    await store.put('u1:chapter:new', { baseVersion: null, savedAt: NOW, body: { text: 'rozepsáno' } });
    const del = vi.spyOn(store, 'delete');
    const put = vi.spyOn(store, 'put');
    const { rerender } = render(<Harness store={store} current={START} dirty={false} offerEnabled={false} />);
    await act(() => vi.advanceTimersByTimeAsync(100));
    rerender(<Harness store={store} current={{ text: 'a' }} dirty offerEnabled={false} />);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    rerender(<Harness store={store} current={START} dirty={false} offerEnabled={false} />);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(put).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
  });

  it('NAV-007: a failing store never throws at the editor', async () => {
    const store = createMemoryStore();
    store.put = () => Promise.reject(new Error('quota'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    render(<Harness store={store} current={{ text: 'a' }} dirty />);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain('"a"');
  });

  it('NAV-007: leaving the editor within five seconds still writes the pending change', async () => {
    const store = createMemoryStore();
    const { rerender, unmount } = render(<Harness store={store} current={START} dirty={false} />);
    await act(() => vi.advanceTimersByTimeAsync(100)); // the start-up read has finished
    rerender(<Harness store={store} current={{ text: 'a' }} dirty />);
    unmount();
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(store.data.get('u1:chapter:new')?.body).toEqual({ text: 'a' });
  });

  it('NAV-007: after clear() unmounting writes nothing', async () => {
    const store = createMemoryStore();
    const { rerender, unmount } = render(<Harness store={store} current={START} dirty={false} />);
    rerender(<Harness store={store} current={{ text: 'a' }} dirty />);
    act(() => api.clear());
    unmount();
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(store.data.size).toBe(0);
  });

  it('NAV-007: typing while the restore offer is open does not overwrite the offered record', async () => {
    const store = createMemoryStore();
    await store.put('u1:chapter:new', { baseVersion: null, savedAt: NOW, body: { text: 'rozepsáno' } });
    const { rerender, unmount } = render(<Harness store={store} current={START} dirty={false} />);
    await screen.findByRole('button', { name: 'Obnovit' });
    rerender(<Harness store={store} current={{ text: 'nové' }} dirty />);
    await act(() => vi.advanceTimersByTimeAsync(6000));
    unmount();
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(store.data.get('u1:chapter:new')?.body).toEqual({ text: 'rozepsáno' });
  });
});
