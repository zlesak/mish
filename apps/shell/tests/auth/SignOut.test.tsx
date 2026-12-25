// @vitest-environment jsdom
// "Odhlásit se" (NAV-006, AUTH-027): asks before anything is dropped when the page holds unsaved work or a running quiz
// attempt, and says so when Keycloak cannot be reached. The real session logic and the real leave guard.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { LEAVE_GUARD_CHECK_EVENT, SIGN_OUT_CHECK_EVENT, useLeaveGuard } from '@mish/ui/leave-guard';
import { freshAuth, tokensFor } from '../auth';
import { LEAVE_GUARD_CHECK, SIGN_OUT_CHECK } from '../../src/auth/signOut';

let i18n: I18n;
const timers: number[] = [];
const t = (key: string, values: Record<string, unknown> = {}) =>
  i18n.t(key.includes(':') ? key : `shell:${key}`, values);

beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  const later = window.setTimeout.bind(window);
  vi.spyOn(window, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
    const id = later(fn, ms);
    timers.push(id);
    return id;
  }) as typeof window.setTimeout);
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  for (const id of timers.splice(0)) window.clearTimeout(id);
  document.body.removeAttribute('style');
  document.documentElement.querySelectorAll(':scope > button').forEach((button) => button.remove());
  vi.restoreAllMocks();
});

/** A form of a remote: unsaved once something is typed, guarded like the editors. */
function Form() {
  const [name, setName] = useState('');
  // "uloz" typed = the form is being saved.
  useLeaveGuard(name !== '', () => undefined, name === 'uloz');
  return <input aria-label="name" value={name} onChange={(event) => setName(event.target.value)} />;
}

/** The player of a quiz as far as signing out sees it. */
function runningAttempt(attempt: { unsent: boolean; timed: boolean }) {
  const listen = (event: Event) => {
    (event as CustomEvent<{ attempt?: typeof attempt }>).detail.attempt = attempt;
  };
  window.addEventListener(SIGN_OUT_CHECK_EVENT, listen);
  return () => window.removeEventListener(SIGN_OUT_CHECK_EVENT, listen);
}

async function view({ expired = false } = {}) {
  const page = await freshAuth(tokensFor('alice-sub', ['teacher'], 'Alice'));
  const { AccountMenu } = await import('../../src/layout/AccountMenu');
  const { SignOutDialog } = await import('../../src/auth/SignOutDialog');
  // The same module instance as the sign-out's, after the reset.
  const { ToastRegion } = await import('@mish/ui/toast');
  await page.client.restore();
  if (expired) await page.client.refreshAccessToken();
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <AccountMenu />
        <Form />
        <SignOutDialog />
        <ToastRegion label="toasts" closeLabel="close" />
      </MemoryRouter>
    </I18nextProvider>,
  );
  const trigger = () => screen.getByRole('button', { name: t('account.signedInAs', { name: 'Alice' }) });
  const signOut = async () => {
    trigger().focus();
    // The first press loads the menu, which opens by itself; later the menu's own button opens it.
    fireEvent.click(trigger());
    fireEvent.click(await screen.findByRole('menuitem', { name: t('account.signOut') }));
  };
  const input = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'name' });
  const type = () => fireEvent.change(input(), { target: { value: 'Mozek' } });
  return { ...page, trigger, input, signOut, type };
}

const question = () => screen.findByRole('alertdialog', { name: t('account.signOutAsk.title') });
const inQuestion = async (name: string) => within(await question()).getByRole('button', { name });
const stay = () => inQuestion(t('account.signOutAsk.stay'));
const confirm = () => inQuestion(t('account.signOut'));

/** Nothing of the session or of what the browser keeps was touched. */
function untouched(page: Awaited<ReturnType<typeof view>>) {
  expect(page.port.signoutUrl).not.toHaveBeenCalled();
  expect(page.environment.clearLocalData).not.toHaveBeenCalled();
  expect(page.environment.navigate).not.toHaveBeenCalled();
  expect(sessionStorage.getItem('kept')).toBe('yes');
}

describe('signing out with unsaved changes', () => {
  beforeEach(() => sessionStorage.setItem('kept', 'yes'));

  it('during a save it says that a save is running', async () => {
    const page = await view();
    fireEvent.change(page.input(), { target: { value: 'uloz' } });
    await page.signOut();
    expect((await question()).textContent).toContain(t('account.signOutAsk.saving'));
    expect((await question()).textContent).not.toContain(t('account.signOutAsk.unsaved'));
  });

  it('asks first; "Zůstat" leaves the session, the form and the drafts as they were', async () => {
    const page = await view();
    page.type();
    await page.signOut();
    expect((await question()).textContent).toContain(t('account.signOutAsk.unsaved'));
    expect((await question()).textContent).toContain(t('account.signOutAsk.tabs'));
    untouched(page);

    fireEvent.click(await stay());
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    untouched(page);
    expect(await page.client.getAccessToken()).not.toBeNull();
    expect(page.input().value).toBe('Mozek');
    // The form is still guarded.
    expect(window.dispatchEvent(new Event(LEAVE_GUARD_CHECK_EVENT, { cancelable: true }))).toBe(false);
  });

  it('"Odhlásit se" signs out', async () => {
    const page = await view();
    page.type();
    await page.signOut();
    fireEvent.click(await confirm());
    await waitFor(() => expect(page.environment.navigate).toHaveBeenCalledWith('https://kc/logout'));
    expect(page.environment.clearLocalData).toHaveBeenCalledTimes(1);
    // And the browser does not ask after it.
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
  });

  it('by keyboard: Escape stays and returns to the account menu, Enter on "Odhlásit se" signs out', async () => {
    /** A key pressed where the keyboard is. */
    const press = (key: string) => {
      const at = document.activeElement!;
      fireEvent.keyDown(at, { key });
      fireEvent.keyUp(at, { key });
    };
    const page = await view();
    page.type();
    // Loads the menu (a plain button's Enter is a click), which is then worked by keys alone.
    page.trigger().focus();
    fireEvent.click(page.trigger());
    const menu = await screen.findByRole('menu');
    await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true));
    press('Escape');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    const openByKeys = async () => {
      await waitFor(() => expect(document.activeElement).toBe(page.trigger()));
      press('Enter');
      const item = await screen.findByRole('menuitem', { name: t('account.signOut') });
      for (let i = 0; i < 6 && document.activeElement !== item; i++) press('ArrowDown');
      expect(document.activeElement).toBe(item);
      press('Enter');
      await question();
    };
    await openByKeys();
    await waitFor(async () => expect((await question()).contains(document.activeElement)).toBe(true));
    press('Escape');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    untouched(page);

    await openByKeys();
    const button = await confirm();
    act(() => button.focus());
    press('Enter');
    await waitFor(() => expect(page.environment.navigate).toHaveBeenCalledWith('https://kc/logout'));
  });

  it('without unsaved changes nobody is asked', async () => {
    const page = await view();
    await page.signOut();
    await waitFor(() => expect(page.environment.navigate).toHaveBeenCalledWith('https://kc/logout'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('an expired tab: nothing is deleted until the person confirms, and signing out still works', async () => {
    const page = await view({ expired: true });
    expect(page.client.getState().status).toBe('expired');
    page.type();
    await page.signOut();
    fireEvent.click(await stay());
    untouched(page);
    expect(page.client.getState().status).toBe('expired');

    await page.signOut();
    fireEvent.click(await confirm());
    await waitFor(() => expect(page.environment.navigate).toHaveBeenCalledWith('https://kc/logout'));
  });
});

describe('signing out during a quiz attempt', () => {
  let stop: () => void = () => undefined;
  afterEach(() => stop());

  it.each([
    [{ unsent: false, timed: false }, ['attempt'], ['timed', 'unsent']],
    [{ unsent: true, timed: true }, ['attempt', 'timed', 'unsent'], []],
  ])('asks and says what holds for the attempt: %o', async (attempt, said, unsaid) => {
    stop = runningAttempt(attempt);
    const page = await view();
    await page.signOut();
    const text = (await question()).textContent;
    for (const key of said) expect(text).toContain(t(`account.signOutAsk.${key}`));
    for (const key of [...unsaid, 'unsaved']) expect(text).not.toContain(t(`account.signOutAsk.${key}`));
    expect(page.environment.navigate).not.toHaveBeenCalled();
  });
});

// R65: answers of an earlier page wait in the browser; the sign-out deletes them, wherever it is asked for.
describe('signing out with answers that wait in the browser', () => {
  afterEach(() => vi.unstubAllGlobals());

  const waiting = () => ({
    userId: 'alice-sub',
    attemptId: 'a1',
    deadline: null,
    skewMs: 0,
    updatedAt: Date.now(),
    entries: { q1: { seq: 1, answer: { type: 'SINGLE_CHOICE', itemId: 'a' } } },
  });

  /** The queue's database holding `records`. */
  function queue(records: unknown[]) {
    const later = (request: Record<string, unknown>) => {
      queueMicrotask(() => (request['onsuccess'] as () => void)());
      return request;
    };
    const db = {
      objectStoreNames: { contains: () => true },
      transaction: () => ({ objectStore: () => ({ getAll: () => later({ result: records }) }) }),
      close: () => undefined,
    };
    vi.stubGlobal('indexedDB', { open: () => later({ result: db }) });
  }

  it('asks, on a page that holds nothing itself', async () => {
    queue([waiting()]);
    const page = await view();
    await page.signOut();
    const text = (await question()).textContent;
    for (const key of ['attempt', 'unsent', 'tabs']) expect(text).toContain(t(`account.signOutAsk.${key}`));
    for (const key of ['timed', 'unsaved']) expect(text).not.toContain(t(`account.signOutAsk.${key}`));
    expect(page.port.signoutUrl).not.toHaveBeenCalled();
    fireEvent.click(await confirm());
    await waitFor(() => expect(page.environment.navigate).toHaveBeenCalled());
  });

  it('a queue that does not answer in time: asked, with a sentence that is true', async () => {
    vi.stubGlobal('indexedDB', { open: () => ({}) });
    const page = await view();
    await page.signOut();
    const text = (await screen.findByRole('alertdialog', {}, { timeout: 3_000 })).textContent;
    expect(text).toContain(t('account.signOutAsk.mayLose'));
    expect(text).not.toContain(t('account.signOutAsk.attempt'));
    expect(page.port.signoutUrl).not.toHaveBeenCalled();
    // The second look, right before the drop, finds the same: not asked again.
    fireEvent.click(await confirm());
    await waitFor(() => expect(page.environment.navigate).toHaveBeenCalled(), { timeout: 3_000 });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('storage that is denied holds nobody back', async () => {
    vi.stubGlobal('indexedDB', {
      open: () => {
        throw new DOMException('denied', 'SecurityError');
      },
    });
    const page = await view();
    await page.signOut();
    await waitFor(() => expect(page.environment.navigate).toHaveBeenCalled());
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

// The page stays usable while Keycloak is asked (up to 5 s): what appears meanwhile is asked about before it is dropped.
describe('typed while the sign-out is running', () => {
  async function held() {
    sessionStorage.setItem('kept', 'yes');
    const page = await view();
    let answer: (url: string) => void = () => undefined;
    page.port.signoutUrl.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const release = () => act(async () => answer('https://kc/logout'));
    return { page, release };
  }

  it('asks before dropping it, and "Zůstat" leaves everything as it was', async () => {
    const { page, release } = await held();
    await page.signOut();
    await waitFor(() => expect(page.port.signoutUrl).toHaveBeenCalled());
    page.type();
    await release();
    expect((await question()).textContent).toContain(t('account.signOutAsk.unsaved'));
    expect(page.environment.clearLocalData).not.toHaveBeenCalled();
    fireEvent.click(await stay());
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(page.environment.clearLocalData).not.toHaveBeenCalled();
    expect(page.environment.navigate).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('kept')).toBe('yes');
    expect(await page.client.getAccessToken()).not.toBeNull();
    // And "Odhlásit se" can be chosen again.
    await page.signOut();
    fireEvent.click(await confirm());
    await waitFor(() => expect(page.environment.navigate).toHaveBeenCalled());
  });

  it('what was confirmed already is not asked twice', async () => {
    const { page, release } = await held();
    page.type();
    await page.signOut();
    fireEvent.click(await confirm());
    await waitFor(() => expect(page.port.signoutUrl).toHaveBeenCalled());
    fireEvent.change(page.input(), { target: { value: 'Mozek a mícha' } });
    await release();
    await waitFor(() => expect(page.environment.navigate).toHaveBeenCalled());
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

// The second look asks about what was not named the first time, and only about that (NAV-006).
describe('what appears while Keycloak is asked, next to what was confirmed', () => {
  type Attempt = { unsent: boolean; timed: boolean };
  afterEach(() => vi.unstubAllGlobals());

  /** The queue's database: silent ("cannot be told") or holding answers of this person. */
  function storage(holds: 'nothing' | 'silent' | 'answers') {
    const later = (request: Record<string, unknown>) => {
      queueMicrotask(() => (request['onsuccess'] as () => void)());
      return request;
    };
    const record = { userId: 'alice-sub', attemptId: 'a1', deadline: null, skewMs: 0, updatedAt: Date.now() };
    const records = holds === 'answers' ? [{ ...record, entries: { q1: {} } }] : [];
    const db = {
      objectStoreNames: { contains: () => true },
      transaction: () => ({ objectStore: () => ({ getAll: () => later({ result: records }) }) }),
      close: () => undefined,
    };
    vi.stubGlobal('indexedDB', { open: () => (holds === 'silent' ? {} : later({ result: db })) });
  }

  interface Now {
    typed?: true;
    attempt?: Attempt;
    queue?: 'silent' | 'answers';
  }

  async function run(before: Now, after: Now) {
    let attempt = before.attempt;
    const listen = (event: Event) => {
      if (attempt) (event as CustomEvent<{ attempt?: Attempt }>).detail.attempt = { ...attempt };
    };
    window.addEventListener(SIGN_OUT_CHECK_EVENT, listen);
    storage(before.queue ?? 'nothing');
    const page = await view();
    let answer: (url: string) => void = () => undefined;
    page.port.signoutUrl.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    if (before.typed) page.type();
    await page.signOut();
    if (before.typed || before.attempt || before.queue) {
      fireEvent.click(
        within(await screen.findByRole('alertdialog', {}, { timeout: 3_000 })).getByRole('button', {
          name: t('account.signOut'),
        }),
      );
    }
    await waitFor(() => expect(page.port.signoutUrl).toHaveBeenCalled(), { timeout: 3_000 });
    attempt = after.attempt ?? attempt;
    if (after.queue) storage(after.queue);
    await act(async () => answer('https://kc/logout'));
    return { page, done: () => window.removeEventListener(SIGN_OUT_CHECK_EVENT, listen) };
  }

  const saved = { unsent: false, timed: false };
  const unsent = { unsent: true, timed: false };

  it.each<[string, Now, Now, string]>([
    ['a queue that stops answering', {}, { queue: 'silent' }, 'mayLose'],
    ['an answer of the confirmed attempt that is not saved', { attempt: saved }, { attempt: unsent }, 'unsent'],
    ['an attempt, all of it saved', { typed: true }, { attempt: saved }, 'attempt'],
  ])('asks about %s', async (_what, before, after, said) => {
    const { page, done } = await run(before, after);
    const text = (await screen.findByRole('alertdialog', {}, { timeout: 3_000 })).textContent;
    expect(text).toContain(t(`account.signOutAsk.${said}`));
    expect(page.environment.clearLocalData).not.toHaveBeenCalled();
    done();
  });

  it.each<[string, Now, Now]>([
    ['answers found after "may be lost" was confirmed', { queue: 'silent' }, { queue: 'answers' }],
    ['a queue silent after unsent answers were confirmed', { attempt: unsent }, { queue: 'silent' }],
  ])('not twice: %s', async (_what, before, after) => {
    const { page, done } = await run(before, after);
    await waitFor(() => expect(page.environment.navigate).toHaveBeenCalled(), { timeout: 3_000 });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    done();
  });
});

describe('a second press after a completed sign-out', () => {
  it('does nothing: no second request, no question, no "nothing was deleted"', async () => {
    const page = await view();
    await page.signOut();
    await waitFor(() => expect(page.environment.navigate).toHaveBeenCalled());
    page.port.signoutUrl.mockRejectedValue(new TypeError('Failed to fetch'));
    page.type();
    await page.signOut();
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(page.port.signoutUrl).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByText(t('account.signOutFailed'))).toBeNull();
  });
});

it("the profile page's button asks the same way", async () => {
  const page = await freshAuth(tokensFor('alice-sub', ['teacher'], 'Alice'));
  const { ProfilePage } = await import('../../src/profile/ProfilePage');
  const { SignOutDialog } = await import('../../src/auth/SignOutDialog');
  await page.client.restore();
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={['/profile']}>
        <ProfilePage />
        <Form />
        <SignOutDialog />
      </MemoryRouter>
    </I18nextProvider>,
  );
  fireEvent.change(screen.getByRole('textbox', { name: 'name' }), { target: { value: 'Mozek' } });
  fireEvent.click(await screen.findByRole('button', { name: t('profile:signOut') }));
  await question();
  expect(page.port.signoutUrl).not.toHaveBeenCalled();
});

// Keycloak that takes long: the person is told, so that they do not press again.
describe('a sign-out that takes long', () => {
  const running = () => screen.queryByText(t('account.signingOut'));

  it('says after a second that it is running, in a region that is read out, and takes it back when it fails', async () => {
    const page = await view();
    let fail: (error: Error) => void = () => undefined;
    page.port.signoutUrl.mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)));
    const region = screen.getByRole('status');
    await page.signOut();
    await act(() => new Promise((resolve) => setTimeout(resolve, 700)));
    expect(running()).toBeNull();
    await waitFor(() => expect(region.textContent).toBe(t('account.signingOut')), { timeout: 2_000 });
    await act(async () => fail(new TypeError('Failed to fetch')));
    await screen.findByText(t('account.signOutFailed'));
    expect(running()).toBeNull();
  });

  it('a quick failure never shows it', async () => {
    const page = await view();
    page.port.signoutUrl.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await page.signOut();
    await screen.findByText(t('account.signOutFailed'));
    await act(() => new Promise((resolve) => setTimeout(resolve, 1_200)));
    expect(running()).toBeNull();
  });
});

describe('a sign-out that cannot be completed', () => {
  it('says so, drops nothing, and "Zkusit znovu" tries again', async () => {
    sessionStorage.setItem('kept', 'yes');
    const page = await view();
    page.port.signoutUrl.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await page.signOut();
    expect(await screen.findByText(t('account.signOutFailed'))).toBeTruthy();
    expect(screen.getByText(t('account.signOutFailedText'))).toBeTruthy();
    expect(page.environment.clearLocalData).not.toHaveBeenCalled();
    expect(page.environment.navigate).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('kept')).toBe('yes');

    fireEvent.click(screen.getByRole('button', { name: t('account.signOutRetry') }));
    await waitFor(() => expect(page.environment.navigate).toHaveBeenCalledWith('https://kc/logout'));
    expect(screen.queryByText(t('account.signOutFailed'))).toBeNull();
  });

  it('"Zkusit znovu" asks again about what was typed meanwhile', async () => {
    const page = await view();
    page.port.signoutUrl.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await page.signOut();
    await screen.findByText(t('account.signOutFailed'));
    page.type();
    fireEvent.click(screen.getByRole('button', { name: t('account.signOutRetry') }));
    await question();
    expect(page.environment.navigate).not.toHaveBeenCalled();
  });
});

// Written out in the shell, so that neither the menu nor the question's detection needs the leave guard's code.
it('asks by the events of @mish/ui/leave-guard', async () => {
  await act(async () => undefined);
  expect(LEAVE_GUARD_CHECK).toBe(LEAVE_GUARD_CHECK_EVENT);
  expect(SIGN_OUT_CHECK).toBe(SIGN_OUT_CHECK_EVENT);
});

// A dialog whose code does not arrive must not keep the person signed in.
it('without the dialog code the browser asks instead', async () => {
  vi.doMock('@mish/ui/leave-guard', () => {
    throw new Error('Loading chunk 3 failed.');
  });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const page = await freshAuth(tokensFor('alice-sub', ['teacher'], 'Alice'));
  await page.client.restore();
  const { requestSignOut } = await import('../../src/auth/signOut');
  const ask = vi.fn<(message?: string) => boolean>(() => false);
  vi.stubGlobal('confirm', ask);
  const guard = (event: Event) => event.preventDefault();
  window.addEventListener(LEAVE_GUARD_CHECK, guard);
  try {
    const translate = i18n.getFixedT(null, 'shell');
    requestSignOut(translate);
    await waitFor(() => expect(ask).toHaveBeenCalledOnce());
    expect(ask.mock.calls[0]![0]).toContain(t('account.signOutAsk.unsaved'));
    expect(page.port.signoutUrl).not.toHaveBeenCalled();
    ask.mockReturnValue(true);
    requestSignOut(translate);
    await waitFor(() => expect(page.environment.navigate).toHaveBeenCalledWith('https://kc/logout'));
  } finally {
    window.removeEventListener(LEAVE_GUARD_CHECK, guard);
    vi.doUnmock('@mish/ui/leave-guard');
    vi.unstubAllGlobals();
  }
});

it('a dialog whose code neither arrives nor fails: asked by the browser after a while', async () => {
  vi.doMock('@mish/ui/leave-guard', () => new Promise(() => undefined));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const page = await freshAuth(tokensFor('alice-sub', ['teacher'], 'Alice'));
  await page.client.restore();
  const { requestSignOut } = await import('../../src/auth/signOut');
  const ask = vi.fn<(message?: string) => boolean>(() => false);
  vi.stubGlobal('confirm', ask);
  const guard = (event: Event) => event.preventDefault();
  window.addEventListener(LEAVE_GUARD_CHECK, guard);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    requestSignOut(i18n.getFixedT(null, 'shell'));
    await vi.advanceTimersByTimeAsync(4_999);
    expect(ask).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(ask).toHaveBeenCalledOnce();
    // "Cancel": nothing happens, and the next press asks again.
    requestSignOut(i18n.getFixedT(null, 'shell'));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(page.port.signoutUrl).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    window.removeEventListener(LEAVE_GUARD_CHECK, guard);
    vi.unstubAllGlobals();
    vi.doUnmock('@mish/ui/leave-guard');
  }
});
