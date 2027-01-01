import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PAGE_TITLE_ID } from '../../src/patterns/Page/ids';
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
  now?: () => number;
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
    now: p.now ?? (() => NOW),
  });
  // A layout effect: `api` is set in the commit that shows the DOM, so what a test finds there is what `api` acts on.
  useLayoutEffect(() => {
    api = own;
  });
  return own.offer ? (
    <LocalDraftOffer
      title="Obnovit?"
      warning={own.offer.failed ? 'Obnovit se nepovedlo' : own.offer.outdated ? 'Mezitím se změnila' : undefined}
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

  /** #1050: the save was pressed on the new item, the answer comes when the form is over the stored one. */
  it('#1050: clear() of a render before the text moved to its item removes it there too', async () => {
    const store = createMemoryStore();
    const { rerender } = render(<Harness store={store} current={{ text: 'a' }} dirty />);
    const pressed = api;
    rerender(<Harness store={store} id="c1" server={{ version: 1, updated: null }} current={{ text: 'a' }} dirty />);
    await waitFor(() => expect(store.data.has('u1:chapter:c1')).toBe(true));
    act(() => pressed.clear());
    await waitFor(() => expect([...store.data.keys()]).toEqual([]));
  });

  it('#1050: clear() of an earlier render leaves the record of another person’s key', async () => {
    const store = createMemoryStore();
    const props = { store, current: { text: 'a' }, dirty: true };
    const { rerender } = render(<Harness {...props} />);
    const pressed = api;
    rerender(<Harness {...props} sub="u2" />);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    await act(async () => pressed.clear());
    expect(store.data.has('u2:chapter:new')).toBe(true);
  });

  it('#1050: clear() of an earlier render leaves a record another tab wrote for the item', async () => {
    const store = createMemoryStore();
    const props = { store, current: { text: 'a' }, dirty: false, offerEnabled: false };
    const { rerender } = render(<Harness {...props} />);
    const pressed = api;
    rerender(<Harness {...props} id="c1" server={{ version: 1, updated: null }} />);
    await store.put('u1:chapter:c1', { baseVersion: 1, savedAt: NOW + 1, body: { text: 'other tab' } });
    await act(async () => pressed.clear());
    expect(store.data.get('u1:chapter:c1')?.body).toEqual({ text: 'other tab' });
  });

  it('#1050: a saved text that could not be kept leaves the moved record to clear()', async () => {
    const store = createMemoryStore();
    const { rerender, unmount } = render(<Harness store={store} current={{ text: 'a' }} dirty offerEnabled={false} />);
    const pressed = api;
    const moved = { id: 'c1', server: { version: 1, updated: null }, offerEnabled: false };
    rerender(<Harness store={store} current={{ text: 'ab' }} dirty {...moved} />);
    await act(async () => {});
    unmount();
    await act(async () => {});
    vi.spyOn(store, 'change').mockRejectedValueOnce(new Error('QuotaExceededError'));
    await act(async () => expect(await pressed.keep({ id: 'c1', version: 2 })).toBe(false));
    await act(async () => pressed.clear());
    expect(store.data.get('u1:chapter:c1')?.body).toEqual({ text: 'ab' });
  });

  it('#1050: keep of a saved text finds the copy a newer editor set aside and replaces it there', async () => {
    const store = createMemoryStore();
    const moved = { store, id: 'c1', server: { version: 1, updated: null }, offerEnabled: false };
    const { rerender, unmount } = render(<Harness store={store} current={{ text: 'a' }} dirty offerEnabled={false} />);
    const pressed = api;
    rerender(<Harness {...moved} current={{ text: 'ab' }} dirty />);
    await act(async () => {});
    unmount();
    await act(async () => {});
    render(<Harness {...moved} offerEnabled current={START} dirty={false} />);
    await waitFor(() => expect([...store.data.keys()]).toEqual([`u1:chapter:c1~${NOW}`]));
    await act(async () => expect(await pressed.keep({ id: 'c1', version: 2 })).toBe(true));
    expect([...store.data.keys()]).toEqual([`u1:chapter:c1~${NOW}`]);
    expect(store.data.get(`u1:chapter:c1~${NOW}`)).toMatchObject({ baseVersion: 2, body: { text: 'ab' } });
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

  it('#584: keep() of an editor that was left stamps its record anew and keeps the version it started from', async () => {
    const store = createMemoryStore();
    const server = { version: 3, updated: 0 };
    const view = render(<Harness store={store} id="c1" server={server} current={{ text: 'a' }} dirty />);
    const left = api;
    view.unmount();
    store.data.set('u1:chapter:c1', { baseVersion: 2, savedAt: 1, body: { text: 'a' } });
    expect(await left.keep()).toBe(true);
    expect(store.data.get('u1:chapter:c1')).toEqual({ baseVersion: 2, savedAt: NOW, body: { text: 'a' }, kept: true });
  });

  it('keep() of an open editor writes its text at once, with the version it started from', async () => {
    const store = createMemoryStore();
    render(<Harness store={store} id="c1" server={{ version: 3, updated: 0 }} current={{ text: 'a' }} dirty />);
    await act(async () => {});
    expect(store.data.size).toBe(0);
    expect(await api.keep()).toBe(true);
    expect(store.data.get('u1:chapter:c1')).toEqual({ baseVersion: 3, savedAt: NOW, body: { text: 'a' }, kept: true });
  });

  it('a kept text is offered although the server says it changed later, until the next write replaces it', async () => {
    const store = createMemoryStore();
    const later = { version: 9, updated: NOW + 60_000 };
    const editor = render(
      <Harness store={store} id="c1" server={{ version: 3, updated: 0 }} current={{ text: 'a' }} dirty />,
    );
    await act(async () => {});
    await act(async () => void (await api.keep()));
    editor.unmount();
    const next = render(<Harness store={store} id="c1" server={later} current={START} dirty={false} />);
    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(await screen.findByRole('button', { name: 'Obnovit' }));
    // Restored: the form holds the text and writes it as usual, so it is no longer kept for ever.
    next.rerender(<Harness store={store} id="c1" server={later} current={{ text: 'a' }} dirty />);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(store.data.get('u1:chapter:c1')).toEqual({ baseVersion: 9, savedAt: NOW, body: { text: 'a' } });
    next.unmount();
    render(<Harness store={store} id="c1" server={{ ...later, version: 10 }} current={START} dirty={false} />);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(screen.queryByRole('button', { name: 'Obnovit' })).toBeNull();
  });

  it('keep() of an open editor says no when nothing is unsaved or the write fails; an open offer does not stop it', async () => {
    const store = createMemoryStore();
    const view = render(<Harness store={store} current={START} dirty={false} />);
    expect(await api.keep()).toBe(false);
    view.rerender(<Harness store={store} current={{ text: 'a' }} dirty />);
    await act(async () => {});
    const put = vi.spyOn(store, 'put').mockRejectedValueOnce(new Error('quota'));
    vi.spyOn(console, 'warn').mockImplementationOnce(() => {});
    expect(await api.keep()).toBe(false);
    put.mockRestore();
    view.unmount();
    store.data.set('u1:chapter:new', { baseVersion: null, savedAt: NOW, body: { text: 'offered' } });
    render(<Harness store={store} current={{ text: 'moje' }} dirty />);
    await screen.findByRole('button', { name: 'Obnovit' });
    expect(await api.keep()).toBe(true);
    expect([...store.data.values()].map((r) => r.body)).toEqual([{ text: 'offered' }, { text: 'moje' }]);
  });

  it('#584: text typed just before the save is stored when the editor is left', async () => {
    const store = createMemoryStore();
    const view = render(<Harness store={store} current={{ text: 'a' }} dirty />);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    view.rerender(<Harness store={store} current={{ text: 'ab' }} dirty />);
    const left = api;
    view.unmount();
    expect(await left.keep()).toBe(true);
    expect(store.data.get('u1:chapter:new')?.body).toEqual({ text: 'ab' });
  });

  it.each([
    ['discarded', () => api.discard()],
    ['saved', (_: unknown, left: typeof api) => left.clear()],
    ['signed out', (store: ReturnType<typeof createMemoryStore>) => store.data.clear()],
  ])('#584: %s meanwhile: keep() says no and writes nothing back', async (_, meanwhile) => {
    const store = createMemoryStore();
    const first = render(<Harness store={store} current={{ text: 'a' }} dirty />);
    await act(async () => {});
    const left = api;
    first.unmount();
    render(<Harness store={store} current={START} dirty={false} />);
    await screen.findByRole('button', { name: 'Obnovit' });
    await act(async () => void meanwhile(store as ReturnType<typeof createMemoryStore>, left));
    expect(await left.keep()).toBe(false);
    expect(store.data.size).toBe(0);
  });

  it('#584: an offer is taken away when its record is deleted, and the editor then keeps its own text', async () => {
    const store = createMemoryStore();
    const first = render(<Harness store={store} current={{ text: 'a' }} dirty />);
    await act(async () => {});
    const saving = api;
    first.unmount();
    const second = render(<Harness store={store} current={START} dirty={false} />);
    await screen.findByRole('button', { name: 'Obnovit' });
    await act(async () => saving.clear());
    expect(screen.queryByRole('button', { name: 'Obnovit' })).toBeNull();
    second.rerender(<Harness store={store} current={{ text: 'moje' }} dirty />);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(store.data.get('u1:chapter:new')?.body).toEqual({ text: 'moje' });
  });

  it('#584: text typed while an offer was open is stored once the offer is withdrawn or discarded', async () => {
    for (const end of ['clear', 'discard'] as const) {
      const store = createMemoryStore();
      await store.put('u1:chapter:new', { baseVersion: null, savedAt: NOW, body: { text: 'sent' } });
      const left = render(<Harness store={store} current={{ text: 'sent' }} dirty offerEnabled={false} />);
      const sending = api;
      left.unmount();
      // Opened later: what it writes is newer than the editor that was left.
      const later = () => NOW + 1;
      const opened = render(<Harness store={store} current={START} dirty={false} now={later} />);
      await screen.findByRole('button', { name: 'Obnovit' });
      opened.rerender(<Harness store={store} current={{ text: 'typed' }} dirty now={later} />);
      await act(() => vi.advanceTimersByTimeAsync(5000));
      await act(async () => (end === 'clear' ? sending.clear() : api.discard()));
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(
        [...store.data.values()].map((r) => r.body),
        end,
      ).toEqual([{ text: 'typed' }]);
      opened.unmount();
    }
  });

  it('#584: a withdrawn offer that held the keyboard focus hands it to the page title', async () => {
    const store = createMemoryStore();
    await store.put('u1:chapter:new', { baseVersion: null, savedAt: NOW, body: { text: 'sent' } });
    const sending = render(<Harness store={store} current={{ text: 'sent' }} dirty offerEnabled={false} />);
    const saving = api;
    sending.unmount();
    render(
      <>
        <h1 id={PAGE_TITLE_ID} tabIndex={-1}>
          Nadpis
        </h1>
        <Harness store={store} current={START} dirty={false} />
      </>,
    );
    const restore = await screen.findByRole('button', { name: 'Obnovit' });
    restore.focus();
    await act(async () => saving.clear());
    expect(restore.isConnected).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole('heading'));
  });

  it('#584: a deleted record of another entity leaves the offer', async () => {
    const store = createMemoryStore();
    store.data.set('u1:chapter:new', { baseVersion: null, savedAt: NOW, body: { text: 'a' } });
    render(<Harness store={store} current={START} dirty={false} />);
    await screen.findByRole('button', { name: 'Obnovit' });
    const other = render(<Harness store={store} id="c2" current={{ text: 'b' }} dirty />);
    await act(async () => api.clear());
    other.unmount();
    expect(screen.getByRole('button', { name: 'Obnovit' })).toBeTruthy();
  });

  it('#584: keep() says no when the text is not stored: a newer text, a clean editor, a failing store, after clear()', async () => {
    const store = createMemoryStore();
    const view = render(<Harness store={store} current={{ text: 'a' }} dirty />);
    await act(async () => {});
    store.data.set('u1:chapter:new', { baseVersion: null, savedAt: NOW + 1, body: { text: 'newer' } });
    expect(await api.keep()).toBe(false);
    expect(store.data.get('u1:chapter:new')?.body).toEqual({ text: 'newer' });
    store.data.set('u1:chapter:new', { baseVersion: null, savedAt: NOW, body: { text: 'a' } });
    view.rerender(<Harness store={store} current={{ text: 'a' }} dirty={false} />);
    expect(await api.keep()).toBe(false);
    view.rerender(<Harness store={store} current={{ text: 'a' }} dirty />);
    vi.spyOn(store, 'put').mockRejectedValueOnce(new Error('QuotaExceededError'));
    expect(await api.keep()).toBe(false);
    act(() => api.clear());
    expect(await api.keep()).toBe(false);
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

  it('NAV-007: typing while the restore offer is open is stored, and the offered text stays beside it', async () => {
    const store = createMemoryStore();
    await store.put('u1:chapter:new', { baseVersion: null, savedAt: NOW, body: { text: 'rozepsáno' } });
    const { rerender, unmount } = render(<Harness store={store} current={START} dirty={false} />);
    await screen.findByRole('button', { name: 'Obnovit' });
    rerender(<Harness store={store} current={{ text: 'nové' }} dirty />);
    await act(() => vi.advanceTimersByTimeAsync(6000));
    unmount();
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(store.data.get('u1:chapter:new')?.body).toEqual({ text: 'nové' });
    expect(store.data.get(`u1:chapter:new~${NOW}`)?.body).toEqual({ text: 'rozepsáno' });
  });
});

describe('useLocalDraft: typing while an older text is offered (#732)', () => {
  const texts = (store: ReturnType<typeof createMemoryStore>) =>
    [...store.data.values()].map((r) => (r.body as Body).text);
  const older = { baseVersion: null, savedAt: NOW - 1000, body: { text: 'older' } };
  const button = (name: string) => screen.findByRole('button', { name });
  const press = async (name: string) =>
    userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(await button(name));

  /** The offer of `older` is open, and "typed" was typed and written beside it. */
  async function typedOver() {
    const store = createMemoryStore();
    await store.put('u1:chapter:new', older);
    const view = render(<Harness store={store} current={START} dirty={false} />);
    await button('Obnovit');
    view.rerender(<Harness store={store} current={{ text: 'typed' }} dirty />);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    return { store, view };
  }

  it('after a reload both are offered, the newer one first; only the person ends an offer', async () => {
    const { store, view } = await typedOver();
    view.unmount();
    const restored: Body[] = [];
    const next = render(<Harness store={store} current={START} dirty={false} onRestore={(b) => restored.push(b)} />);
    await press('Zahodit');
    await act(async () => {});
    expect(texts(store)).toEqual(['older']);
    next.unmount();
    render(<Harness store={store} current={START} dirty={false} onRestore={(b) => restored.push(b)} />);
    await press('Obnovit');
    expect(restored).toEqual([{ text: 'older' }]);
    expect(store.data.get('u1:chapter:new')?.body).toEqual({ text: 'older' });
    expect(store.data.size).toBe(1);
  });

  it('restoring the offered text offers what was typed meanwhile next', async () => {
    const { store, view } = await typedOver();
    const restored: Body[] = [];
    view.rerender(<Harness store={store} current={{ text: 'typed' }} dirty onRestore={(b) => restored.push(b)} />);
    await press('Obnovit');
    view.unmount();
    expect(restored).toEqual([{ text: 'older' }]);
    await act(async () => {});
    expect(texts(store).sort()).toEqual(['older', 'typed']);
    // The editor as the apps mount it anew from the restored text: no offer of that one, one of the typed.
    render(
      <Harness
        store={store}
        current={{ text: 'older' }}
        dirty
        offerEnabled={false}
        onRestore={(b) => restored.push(b)}
      />,
    );
    await press('Obnovit');
    expect(restored).toEqual([{ text: 'older' }, { text: 'typed' }]);
  });

  it('a save of the open form leaves the unanswered offer stored', async () => {
    const { store } = await typedOver();
    await act(async () => api.clear());
    expect(texts(store)).toEqual(['older']);
    expect(await button('Obnovit')).toBeTruthy();
  });
});

describe('useLocalDraft around a save (#590, #631)', () => {
  const record = (text: string, savedAt = NOW) => ({ baseVersion: 1, savedAt, body: { text } });
  const server = (version: number) => ({ version, updated: null });

  it('a record equal to the loaded text is deleted', async () => {
    const store = createMemoryStore();
    await store.put('u1:chapter:new', record(''));
    render(<Harness store={store} current={START} dirty={false} />);
    await waitFor(() => expect(store.data.size).toBe(0));
  });

  it('a saved version that leaves later changes unsaved: written again on that version, the old offer stays', async () => {
    const store = createMemoryStore();
    await store.put('u1:chapter:c1', record('older'));
    const props = { store, id: 'c1' };
    const { rerender } = render(<Harness {...props} current={START} dirty={false} server={server(1)} />);
    await screen.findByRole('button', { name: 'Obnovit' });
    rerender(<Harness {...props} current={{ text: 'typed' }} dirty server={server(2)} />);
    await waitFor(() =>
      expect(store.data.get('u1:chapter:c1')).toMatchObject({ baseVersion: 2, body: { text: 'typed' } }),
    );
    // Not answered yet, so still on offer; it replaces what was saved since, and says so.
    expect(screen.getByRole('button', { name: 'Obnovit' })).toBeTruthy();
    expect(screen.getByText('Mezitím se změnila')).toBeTruthy();
  });

  it('a new entity that got its id while typed on: the text moves to its key', async () => {
    const store = createMemoryStore();
    const { rerender } = render(<Harness store={store} current={{ text: 'a' }} dirty />);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    rerender(<Harness store={store} current={{ text: 'ab' }} dirty id="c9" server={server(1)} />);
    await waitFor(() => expect(store.data.get('u1:chapter:c9')?.body).toEqual({ text: 'ab' }));
    expect(store.data.has('u1:chapter:new')).toBe(false);
  });

  it('keep() of an open editor leaves a newer text of another tab', async () => {
    const store = createMemoryStore();
    render(<Harness store={store} current={{ text: 'mine' }} dirty offerEnabled={false} />);
    await act(async () => void (await store.put('u1:chapter:new', record('other tab', NOW + 1000))));
    await act(async () => expect(await api.keep()).toBe(false));
    expect(store.data.get('u1:chapter:new')?.body).toEqual({ text: 'other tab' });
  });
});

describe('useLocalDraft: a text that belongs to a saved version (#590)', () => {
  it('a changed user keeps the record of the earlier one', async () => {
    const store = createMemoryStore();
    const { rerender } = render(<Harness store={store} current={{ text: 'a' }} dirty />);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    rerender(<Harness store={store} current={{ text: 'a' }} dirty sub={undefined} />);
    rerender(<Harness store={store} current={{ text: 'a' }} dirty sub="u2" />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(store.data.has('u1:chapter:new')).toBe(true);
  });

  it('keep(saved) of an editor that was left moves its text under the saved entity', async () => {
    const store = createMemoryStore();
    const { unmount } = render(<Harness store={store} current={{ text: 'typed' }} dirty />);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    const left = api;
    unmount();
    const target = { id: 'c9', version: 1, body: { text: 'typed, ids' } };
    await act(async () => expect(await left.keep(target)).toBe(true));
    expect([...store.data]).toEqual([
      ['u1:chapter:c9', { baseVersion: 1, savedAt: NOW, body: { text: 'typed, ids' }, kept: true }],
    ]);
  });

  it('keep(saved) does not bring back a record that was discarded', async () => {
    const store = createMemoryStore();
    const { unmount } = render(<Harness store={store} current={{ text: 'typed' }} dirty />);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    const left = api;
    unmount();
    await store.delete('u1:chapter:new');
    await act(async () => expect(await left.keep({ id: 'c9', version: 1, body: {} })).toBe(false));
    expect(store.data.size).toBe(0);
  });
});

describe('useLocalDraft: an offer of a record that was moved away (#590)', () => {
  it('keep(saved) ends the offer of the "new" editor opened meanwhile', async () => {
    const store = createMemoryStore();
    const first = render(<Harness store={store} current={{ text: 'typed' }} dirty />);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    const left = api;
    first.unmount();
    render(<Harness store={store} current={START} dirty={false} />);
    expect(await screen.findByRole('button', { name: 'Obnovit' })).toBeTruthy();
    await act(async () => void (await left.keep({ id: 'c9', version: 1 })));
    expect(screen.queryByRole('button', { name: 'Obnovit' })).toBeNull();
  });
});

describe('useLocalDraft: written before it is too late (#715)', () => {
  it('a reload writes what is waiting when the browser starts to ask', async () => {
    const store = createMemoryStore();
    const { rerender } = render(<Harness store={store} current={START} dirty={false} />);
    await act(async () => {});
    rerender(<Harness store={store} current={{ text: 'a' }} dirty />);
    await act(async () => void window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
    expect([...store.data.values()].map((r) => r.body)).toEqual([{ text: 'a' }]);
  });

  it('writeNow() writes the given text at once, only while something is unsaved', async () => {
    const store = createMemoryStore();
    const { rerender } = render(<Harness store={store} current={START} dirty={false} />);
    await act(async () => {});
    await act(async () => api.writeNow({ text: 'x' }));
    expect(store.data.size).toBe(0);
    rerender(<Harness store={store} current={{ text: 'a' }} dirty />);
    await act(async () => api.writeNow({ text: 'ab' }));
    expect([...store.data.values()].map((r) => r.body)).toEqual([{ text: 'ab' }]);
  });
});

describe('useLocalDraft: a hidden tab (#715)', () => {
  it('writes what is waiting', async () => {
    const store = createMemoryStore();
    const { rerender } = render(<Harness store={store} current={START} dirty={false} />);
    await act(async () => {});
    rerender(<Harness store={store} current={{ text: 'a' }} dirty />);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    visibility.mockRestore();
    expect([...store.data.values()].map((r) => r.body)).toEqual([{ text: 'a' }]);
  });
});

describe('useLocalDraft: an edit counts as written only when the write ended well (#715)', () => {
  const stored = (store: ReturnType<typeof createMemoryStore>) => [...store.data.values()].map((r) => r.body);
  const fire = (type: string) => act(async () => void window.dispatchEvent(new Event(type, { cancelable: true })));
  async function editing(store = createMemoryStore()) {
    const view = render(<Harness store={store} current={START} dirty={false} />);
    await act(async () => {});
    view.rerender(<Harness store={store} current={{ text: 'a' }} dirty />);
    return { store, ...view };
  }

  it('the browser’s question answered with "stay", more typing, then the page left', async () => {
    const { store, rerender } = await editing();
    await fire('beforeunload');
    rerender(<Harness store={store} current={{ text: 'ab' }} dirty />);
    await fire('pagehide');
    expect(stored(store)).toEqual([{ text: 'ab' }]);
  });

  it('asked to leave while the check for an offer still runs: written later', async () => {
    const store = createMemoryStore();
    const { rerender } = render(<Harness store={store} current={START} dirty={false} />);
    rerender(<Harness store={store} current={{ text: 'a' }} dirty />);
    // Before anything was awaited: the write is refused here.
    void window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    expect(store.data.size).toBe(0);
    await act(async () => {});
    await fire('pagehide');
    expect(stored(store)).toEqual([{ text: 'a' }]);
  });

  it('the due time passes while the check for an offer still runs: written without another key stroke', async () => {
    const memory = createMemoryStore();
    let read!: () => void;
    const gate = new Promise<void>((resolve) => (read = resolve));
    const store = { ...memory, get: (key: string) => gate.then(() => memory.get(key)) };
    const { rerender } = render(<Harness store={store} current={START} dirty={false} />);
    rerender(<Harness store={store} current={{ text: 'a' }} dirty />);
    await act(() => vi.advanceTimersByTimeAsync(6000));
    await act(async () => read());
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(stored(memory)).toEqual([{ text: 'a' }]);
  });

  it.each(['pagehide', 'unmount'])('a write that failed is made again on %s', async (leave) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const memory = createMemoryStore();
    let broken = true;
    const store: typeof memory = {
      ...memory,
      put: (key, record) => (broken ? Promise.reject(new Error('quota')) : memory.put(key, record)),
    };
    const { unmount } = await editing(store);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(memory.data.size).toBe(0);
    broken = false;
    if (leave === 'unmount') await act(async () => unmount());
    else await fire('pagehide');
    expect(stored(memory)).toEqual([{ text: 'a' }]);
    vi.restoreAllMocks();
  });
});

it('clear({ offered: true }) takes the offered text with it, for a confirmed replacement (#732)', async () => {
  const store = createMemoryStore();
  await store.put('u1:chapter:new', { baseVersion: null, savedAt: NOW - 1000, body: { text: 'older' } });
  render(<Harness store={store} current={START} dirty={false} />);
  await screen.findByRole('button', { name: 'Obnovit' });
  await act(async () => api.clear({ offered: true }));
  expect(store.data.size).toBe(0);
  expect(screen.queryByRole('button', { name: 'Obnovit' })).toBeNull();
});

/** A change the store has no room for: decided, then not written. */
async function full(memory: DraftStore, keys: string[], decide: Parameters<DraftStore['change']>[1]) {
  decide(await Promise.all(keys.map((key) => memory.get(key))));
  throw new Error('quota');
}

describe('useLocalDraft: offers, late saves and other tabs (#732)', () => {
  type Store = ReturnType<typeof createMemoryStore>;
  const texts = (store: Store) => [...store.data.values()].map((r) => (r.body as Body).text).sort();
  const record = (text: string, savedAt = NOW - 1000) => ({ baseVersion: 1, savedAt, body: { text } });
  const press = async (name: string) =>
    userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(await screen.findByRole('button', { name }));
  const offered = () => screen.queryByRole('button', { name: 'Obnovit' });
  /** A clock that moves, so that no two writes carry the same time. */
  const clock = () => {
    let time = NOW;
    return () => ++time;
  };
  const server = (version: number) => ({ version, updated: null });

  /** A sent its text, the author typed on and left; B is open on the same chapter. */
  async function leftDuringSave() {
    const store = createMemoryStore();
    const now = clock();
    const props = { store, id: 'c1', now, server: server(1) };
    const a = render(<Harness {...props} current={{ text: 'sent, typed on' }} dirty />);
    await act(async () => {});
    const left = api;
    a.unmount();
    await act(async () => {});
    const b = render(<Harness {...props} current={START} dirty={false} />);
    await screen.findByRole('button', { name: 'Obnovit' });
    const saveEnds = async () =>
      act(async () => expect(await left.keep({ id: 'c1', version: 2, body: { text: 'typed on, ids' } })).toBe(true));
    const type = async (text: string) => {
      b.rerender(<Harness {...props} current={{ text }} dirty />);
      await act(() => vi.advanceTimersByTimeAsync(5000));
    };
    return { store, saveEnds, type, b, left };
  }

  it('a late save does not put its text over what was typed since', async () => {
    const { store, saveEnds, type, b } = await leftDuringSave();
    await type('typed in B');
    await saveEnds();
    b.unmount();
    await act(async () => {});
    expect(texts(store)).toEqual(['typed in B', 'typed on, ids']);
  });

  it.each([
    ['keeps the text typed on', 'keep'],
    ['has nothing typed on to keep', 'clear'],
  ] as const)('a late save that %s marks what was typed since, so it is offered later', async (_, end) => {
    const { store, saveEnds, type, left } = await leftDuringSave();
    await type('typed in B');
    const before = store.data.get('u1:chapter:c1')!;
    if (end === 'keep') await saveEnds();
    else await act(async () => left.clear());
    // The server is newer than this record now, and at another version.
    expect(store.data.get('u1:chapter:c1')).toEqual({ ...before, kept: true });
  });

  it('a late save leaves a newer record of the same text as it is', async () => {
    const { store, type, left } = await leftDuringSave();
    await type('sent, typed on');
    await act(async () => left.clear());
    expect(store.data.get('u1:chapter:c1')).not.toHaveProperty('kept');
  });

  it('"Obnovit" sets aside what another tab wrote meanwhile', async () => {
    const store = createMemoryStore();
    await store.put('u1:chapter:new', record('older'));
    render(<Harness store={store} current={START} dirty={false} now={clock()} />);
    await screen.findByRole('button', { name: 'Obnovit' });
    await store.put('u1:chapter:new', record('other tab', NOW + 100));
    await press('Obnovit');
    await act(async () => {});
    expect(texts(store)).toEqual(['older', 'other tab']);
    expect(store.data.get(`u1:chapter:new~${NOW + 100}`)).toMatchObject({ kept: true });
  });

  it('a late save before anything is typed keeps the offer, now of the text as saved', async () => {
    const { store, saveEnds, type } = await leftDuringSave();
    await saveEnds();
    expect(offered()).toBeTruthy();
    await type('typed in B');
    expect(texts(store)).toEqual(['typed in B', 'typed on, ids']);
    const restored = [...store.data.values()].find((r) => (r.body as Body).text === 'typed on, ids');
    expect(restored).toMatchObject({ baseVersion: 2, kept: true });
  });

  it('"Obnovit" ends the offer of the text taken; the typed one is offered once, then nothing', async () => {
    const store = createMemoryStore();
    const now = clock();
    await store.put('u1:chapter:new', record('older'));
    let current: Body = START;
    const onRestore = (body: Body) => (current = body);
    const view = render(<Harness store={store} now={now} current={START} dirty={false} onRestore={onRestore} />);
    await screen.findByRole('button', { name: 'Obnovit' });
    const show = (body: Body) =>
      view.rerender(<Harness store={store} now={now} current={body} dirty onRestore={onRestore} />);
    show({ text: 'typed' });
    await press('Obnovit');
    expect(current).toEqual({ text: 'older' });
    show(current);
    await press('Obnovit');
    expect(current).toEqual({ text: 'typed' });
    show(current);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(offered()).toBeNull();
    // The replaced text is kept, though not offered again on this page; a page opened anew offers it.
    expect(texts(store)).toEqual(['older', 'typed']);
    const kept = [...store.data.values()].find((r) => (r.body as Body).text === 'older')!;
    expect(kept.shelvedOn).toBeTruthy();
    view.unmount();
    render(<Harness store={store} now={now} current={START} dirty={false} />);
    await press('Zahodit');
    expect(offered()).toBeNull();
    for (const [at, r] of store.data) store.data.set(at, { ...r, shelvedOn: 'an earlier page' });
    cleanup();
    render(<Harness store={store} now={now} current={START} dirty={false} />);
    await screen.findByRole('button', { name: 'Obnovit' });
  });

  it('"Obnovit" that cannot store the typed text replaces nothing', async () => {
    const memory = createMemoryStore();
    await memory.put('u1:chapter:new', record('older'));
    let isFull = false;
    const store: typeof memory = {
      ...memory,
      change: (keys, fn) => (isFull ? full(memory, keys, fn) : memory.change(keys, fn)),
    };
    const onRestore = vi.fn();
    const view = render(<Harness store={store} current={START} dirty={false} onRestore={onRestore} />);
    await screen.findByRole('button', { name: 'Obnovit' });
    view.rerender(<Harness store={store} current={{ text: 'typed' }} dirty onRestore={onRestore} />);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    isFull = true;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await press('Obnovit');
    await act(async () => {});
    expect(onRestore).not.toHaveBeenCalled();
    expect(offered()).toBeTruthy();
    expect(screen.getByText('Obnovit se nepovedlo')).toBeTruthy();
    expect(texts(memory)).toEqual(['older', 'typed']);
    // What is typed afterwards is still stored.
    view.rerender(<Harness store={store} current={{ text: 'typed on' }} dirty onRestore={onRestore} />);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(texts(memory)).toEqual(['older', 'typed on']);
  });

  it('"Obnovit" that cannot store anything still gives the text when nothing typed would be lost', async () => {
    const memory = createMemoryStore();
    await memory.put('u1:chapter:new', record('older'));
    let isFull = false;
    const store: typeof memory = {
      ...memory,
      change: (keys, fn) => (isFull ? full(memory, keys, fn) : memory.change(keys, fn)),
    };
    const onRestore = vi.fn();
    render(<Harness store={store} current={START} dirty={false} onRestore={onRestore} />);
    await screen.findByRole('button', { name: 'Obnovit' });
    isFull = true;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await press('Obnovit');
    expect(onRestore).toHaveBeenCalledWith({ text: 'older' });
    expect(offered()).toBeNull();
    expect(texts(memory)).toEqual(['older']);
  });

  it('after "Obnovit" failed, the record that could not be set aside is still not written over', async () => {
    const memory = createMemoryStore();
    await memory.put('u1:chapter:new', record('older'));
    const store: typeof memory = { ...memory, change: (keys, fn) => full(memory, keys, fn) };
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const view = render(<Harness store={store} current={START} dirty={false} />);
    await screen.findByRole('button', { name: 'Obnovit' });
    view.rerender(<Harness store={store} current={{ text: 't' }} dirty />);
    await press('Obnovit');
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    view.unmount();
    expect(texts(memory)).toEqual(['older']);
  });

  it.each([
    ['QuotaExceededError', true],
    ['NS_ERROR_DOM_QUOTA_REACHED', true],
    ['SecurityError', false],
    ['UnknownError', false],
  ])('a failed "Obnovit" tells a full storage from another refusal (%s)', async (name, isFull) => {
    const memory = createMemoryStore();
    await memory.put('u1:chapter:new', record('older'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store: typeof memory = { ...memory };
    const view = render(<Harness store={store} current={START} dirty={false} />);
    await screen.findByRole('button', { name: 'Obnovit' });
    store.change = () => Promise.reject(new DOMException('no', name));
    view.rerender(<Harness store={store} current={{ text: 't' }} dirty />);
    await press('Obnovit');
    expect(api.offer).toMatchObject({ failed: true, full: isFull });
  });

  it('a page left while "Obnovit" is being stored keeps the restored text', async () => {
    const memory = createMemoryStore();
    await memory.put('u1:chapter:new', record('older'));
    let done!: () => void;
    let slow = false;
    const store: typeof memory = {
      ...memory,
      // Stored at once, told later.
      change: async (keys, fn) => {
        await memory.change(keys, fn);
        if (slow) await new Promise<void>((resolve) => (done = resolve));
      },
    };
    const view = render(<Harness store={store} current={START} dirty={false} now={clock()} />);
    await screen.findByRole('button', { name: 'Obnovit' });
    view.rerender(<Harness store={store} current={{ text: 'typed' }} dirty />);
    slow = true;
    await press('Obnovit');
    await press('Obnovit');
    await act(async () => void window.dispatchEvent(new Event('pagehide')));
    expect(texts(memory)).toEqual(['older', 'typed']);
    await act(async () => done());
  });

  it('a late create does not write over what was typed under the new id meanwhile', async () => {
    const store = createMemoryStore();
    const now = clock();
    const a = render(<Harness store={store} now={now} current={{ text: 'sent, typed on' }} dirty />);
    await act(async () => {});
    const left = api;
    a.unmount();
    await store.put('u1:chapter:c9', record('typed under c9', NOW + 100));
    await act(async () => expect(await left.keep({ id: 'c9', version: 1 })).toBe(true));
    expect(texts(store)).toEqual(['sent, typed on', 'typed under c9']);
  });

  it('a text written by another tab while the record is set aside is not deleted', async () => {
    const memory = createMemoryStore();
    await memory.put('u1:chapter:new', record('v1'));
    // The other tab writes right after this editor has looked.
    const store: typeof memory = {
      ...memory,
      get: async (key) => {
        const found = await memory.get(key);
        await memory.put('u1:chapter:new', record('v2', NOW - 500));
        return found;
      },
    };
    render(<Harness store={store} current={START} dirty={false} />);
    await screen.findByRole('button', { name: 'Obnovit' });
    expect(texts(memory)).toEqual(['v2']);
  });

  it('a record that could not be set aside is not written over by restoring another one', async () => {
    const memory = createMemoryStore();
    await memory.put('u1:chapter:new', record('held'));
    await memory.put(`u1:chapter:new~${NOW - 10}`, record('newer', NOW - 10));
    let broken = true;
    const store: typeof memory = {
      ...memory,
      change: (keys, fn) => (broken ? full(memory, keys, fn) : memory.change(keys, fn)),
    };
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    render(<Harness store={store} current={START} dirty={false} now={clock()} />);
    await screen.findByRole('button', { name: 'Obnovit' });
    broken = false;
    await press('Obnovit');
    await act(async () => {});
    expect(texts(memory)).toEqual(['held', 'newer']);
  });

  it('an editor opened right after "Obnovit" offers both the replaced and the restored text', async () => {
    const store = createMemoryStore();
    await store.put('u1:chapter:new', record('older'));
    // One moment for the whole of "Obnovit": nothing but the hook may keep the two texts apart.
    const now = () => NOW;
    const view = render(<Harness store={store} now={now} current={START} dirty={false} />);
    await screen.findByRole('button', { name: 'Obnovit' });
    view.rerender(<Harness store={store} now={now} current={{ text: 'typed' }} dirty />);
    await press('Obnovit');
    await act(async () => {});
    render(<Harness store={store} now={now} current={START} dirty={false} />);
    await act(async () => {});
    expect(texts(store)).toEqual(['older', 'typed']);
    expect(new Set([...store.data.values()].map((r) => r.savedAt)).size).toBe(2);
  });

  it('setting a record aside does not write over another text parked under the same time', async () => {
    const store = createMemoryStore();
    const at = NOW - 1000;
    await store.put('u1:chapter:new', record('under the key', at));
    await store.put(`u1:chapter:new~${at}`, record('parked', at));
    await store.put(`u1:chapter:new~${at + 1}`, record('parked too', at + 1));
    render(<Harness store={store} current={START} dirty={false} />);
    await screen.findByRole('button', { name: 'Obnovit' });
    expect(texts(store)).toEqual(['parked', 'parked too', 'under the key']);
    expect(store.data.get(`u1:chapter:new~${at + 2}`)).toMatchObject({ savedAt: at + 2, kept: true });
    expect(store.data.has('u1:chapter:new')).toBe(false);
  });

  it('a change of the user takes the offer away', async () => {
    const store = createMemoryStore();
    await store.put('u1:chapter:new', record('older'));
    const view = render(<Harness store={store} current={START} dirty={false} />);
    await screen.findByRole('button', { name: 'Obnovit' });
    view.rerender(<Harness store={store} current={START} dirty={false} sub={undefined} />);
    expect(offered()).toBeNull();
  });

  it('a save that ends after "Obnovit" leaves what that set aside', async () => {
    const store = createMemoryStore();
    const now = clock();
    await store.put('u1:chapter:new', record('older'));
    const view = render(<Harness store={store} now={now} current={START} dirty={false} />);
    await screen.findByRole('button', { name: 'Obnovit' });
    view.rerender(<Harness store={store} now={now} current={{ text: 'typed' }} dirty />);
    const sending = api;
    await press('Obnovit');
    view.unmount();
    await act(async () => sending.clear());
    expect(texts(store)).toContain('typed');
  });
});

it('keep(saved) of a save sent before the new item got its id keeps the text of the open editor (#646)', async () => {
  const store = createMemoryStore();
  const view = render(<Harness store={store} current={{ text: 'a' }} dirty />);
  await act(() => vi.advanceTimersByTimeAsync(5000));
  const sending = api;
  view.rerender(
    <Harness store={store} current={{ text: 'ab' }} dirty id="c9" server={{ version: 1, updated: null }} />,
  );
  await act(async () => {});
  await act(async () => expect(await sending.keep({ id: 'c9', version: 1 })).toBe(true));
  expect(store.data.get('u1:chapter:c9')).toEqual({ baseVersion: 1, savedAt: NOW, body: { text: 'ab' }, kept: true });
});

it('a write made for a saved version leaves no earlier timer to write after the editor was left', async () => {
  const store = createMemoryStore();
  const put = vi.spyOn(store, 'put');
  const server = (version: number) => ({ version, updated: null });
  const view = render(<Harness store={store} id="c1" current={{ text: 'a' }} dirty server={server(1)} />);
  await act(async () => {});
  // The save ends before the due write.
  view.rerender(<Harness store={store} id="c1" current={{ text: 'a' }} dirty server={server(2)} />);
  await act(async () => {});
  view.rerender(<Harness store={store} id="c1" current={{ text: 'ab' }} dirty server={server(2)} />);
  view.unmount();
  await act(async () => {});
  put.mockClear();
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(put).not.toHaveBeenCalled();
});
