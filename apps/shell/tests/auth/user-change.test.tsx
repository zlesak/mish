// @vitest-environment jsdom
// Another person signs in on a page that holds someone's work: the whole page is left for the overview, and what was
// typed in an editor stays in its author's local draft.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { createMemoryStore, useLocalDraft, type DraftStore } from '@mish/ui/local-draft';
import { useLeaveGuard } from '@mish/ui/leave-guard';
import { paths } from '../../src/paths';
import { freshAuth, tokensFor } from '../auth';

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/button'), import('@mish/ui/notification')]);
}, 60_000);
/** Every page of a test adds its own to the one `window`; an ended page's would silence the next one's question. */
const unloadListeners: EventListenerOrEventListenerObject[] = [];
const addEventListener = window.addEventListener.bind(window);
window.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean) => {
  if (type === 'beforeunload') unloadListeners.push(listener);
  addEventListener(type, listener, options);
}) as typeof window.addEventListener;

afterEach(() => {
  cleanup();
  for (const listener of unloadListeners.splice(0)) window.removeEventListener('beforeunload', listener);
  document.body.removeAttribute('style');
  document.documentElement.querySelectorAll(':scope > button').forEach((button) => button.remove());
  vi.restoreAllMocks();
});

const shell = (key: string) => i18n.t(key, { ns: 'shell' });

/** An editor as the chapter and quiz editors are: leave guard and local draft of the signed-in user. */
function editorWith(useAuth: typeof import('@mish/auth').useAuth, store: DraftStore) {
  return function Editor() {
    const [text, setText] = useState('');
    useLeaveGuard(text !== '', () => undefined);
    useLocalDraft({
      sub: useAuth().user?.id,
      kind: 'chapter',
      id: 'c1',
      start: '',
      current: text,
      dirty: text !== '',
      onRestore: setText,
      store,
      debounceMs: 60_000,
    });
    return (
      <label>
        Text
        <textarea value={text} onChange={(e) => setText(e.target.value)} />
      </label>
    );
  };
}

/** The items copies are kept for; what follows in a key says which page wrote it (#1080). */
const items = (store: ReturnType<typeof createMemoryStore>) =>
  [...store.data.keys()].map((at) => at.replace(/~@[^~]*$/, ''));

async function setup() {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const page = await freshAuth(tokensFor('alice', ['teacher']));
  const { SessionExpiredDialog } = await import('../../src/auth/SessionExpiredDialog');
  page.port.completeSignin.mockResolvedValueOnce({ tokens: tokensFor('alice', ['teacher']), returnTo: '/' });
  // The page's start-up, as bootstrap does it: it also connects the tabs.
  await page.auth.startAuth();
  const store = createMemoryStore();
  const Editor = editorWith(page.auth.useAuth, store);
  render(
    <I18nextProvider i18n={i18n}>
      <Editor />
      <SessionExpiredDialog />
    </I18nextProvider>,
  );
  fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Rozepsaný odstavec' } });
  return { ...page, store };
}

/** True when the browser would ask before leaving. */
const asksToStay = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

describe('another person signs in', () => {
  it('through the re-login dialog: the page is left for the overview and the text stays with its author', async () => {
    const { client, environment, port, store } = await setup();
    expect(asksToStay()).toBe(true);
    port.completeSignin.mockResolvedValueOnce({ tokens: tokensFor('bart', ['student']), returnTo: '/' });
    await act(async () => void (await client.refreshAccessToken()));
    await screen.findByRole('alertdialog', {}, { timeout: 10_000 });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: shell('session.signInAgain') })));

    await vi.waitFor(() => expect(environment.replace).toHaveBeenCalledWith(paths.dashboard));
    expect(document.body.style.display).toBe('none');
    expect(asksToStay()).toBe(false);
    await vi.waitFor(() => expect(items(store)).toEqual(['alice:chapter:c1']));
    expect([...store.data.values()][0]?.body).toBe('Rozepsaný odstavec');
  });

  it('#715: a tab that was hidden, then another person: the text stays with its author', async () => {
    const { environment, store } = await setup();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    visibility.mockRestore();
    const otherTab = new BroadcastChannel('mish-user');
    otherTab.postMessage('bart');
    await vi.waitFor(() => expect(environment.replace).toHaveBeenCalledWith(paths.dashboard));
    otherTab.close();
    await vi.waitFor(() => expect([...store.data.values()][0]?.body).toBe('Rozepsaný odstavec'));
    expect(items(store)).toEqual(['alice:chapter:c1']);
  });

  it('#715: asked to stay while the session is expired, then another person: the last text is stored', async () => {
    const { client, port, environment, store } = await setup();
    port.completeSignin.mockResolvedValueOnce({ tokens: tokensFor('bart', ['student']), returnTo: '/' });
    await act(async () => void (await client.refreshAccessToken()));
    await screen.findByRole('alertdialog', {}, { timeout: 10_000 });
    expect(asksToStay()).toBe(true);
    fireEvent.change(screen.getByLabelText('Text', { selector: 'textarea' }), { target: { value: 'Po otázce' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: shell('session.signInAgain') })));
    await vi.waitFor(() => expect(environment.replace).toHaveBeenCalledWith(paths.dashboard));
    await vi.waitFor(() => expect([...store.data.values()][0]?.body).toBe('Po otázce'));
    expect(items(store)).toEqual(['alice:chapter:c1']);
  });

  it('in another tab: this one is left too', async () => {
    const { environment, store } = await setup();
    const otherTab = new BroadcastChannel('mish-user');
    otherTab.postMessage('bart');
    await vi.waitFor(() => expect(environment.replace).toHaveBeenCalledWith(paths.dashboard));
    otherTab.close();
    expect(items(store)).toEqual(['alice:chapter:c1']);
  });

  it('signing out in this tab: what the tab kept for the person goes', async () => {
    const { client, environment } = await setup();
    sessionStorage.setItem('mish.course-context', '{"c1":"k1"}');
    await client.signOut();
    expect(environment.navigate).toHaveBeenCalledWith('https://kc/logout');
    // Only the note for the way back from Keycloak is left.
    expect(Object.keys(sessionStorage)).toEqual(['mish.signed-out']);
  });
});
