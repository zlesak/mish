// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pageEnd, userChannel } from '../src/start-over';

const added: [string, EventListenerOrEventListenerObject][] = [];
const listen = window.addEventListener.bind(window);
vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
  added.push([type, listener]);
  listen(type, listener, options);
});

afterEach(() => {
  vi.useRealTimers();
  document.title = '';
  for (const [type, listener] of added.splice(0)) window.removeEventListener(type, listener);
  document.documentElement.querySelectorAll(':scope > button').forEach((button) => button.remove());
  document.body.removeAttribute('style');
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

const asksToStay = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
const setup = () => {
  const replace = vi.fn<(url: string) => void>();
  return { replace, end: pageEnd(replace, '/dashboard', () => 'Load again') };
};

describe('another person takes the page over', () => {
  // The browser gets a turn between the two: a write begun on `pagehide` is lost when the navigation starts with it.
  it('the page is hidden, stores unsaved text and only then is replaced', async () => {
    const { replace, end } = setup();
    const order: string[] = [];
    listen('pagehide', () => order.push('stored'), { once: true });
    replace.mockImplementation((url) => order.push(url));
    sessionStorage.setItem('mish.course-context', '{"c1":"k1"}');

    end(true);

    expect(order).toEqual(['stored']);
    await vi.waitFor(() => expect(order).toEqual(['stored', '/dashboard']));
    expect(document.body.style.display).toBe('none');
    expect(sessionStorage.length).toBe(0);
  });

  // Chromium asks the listeners of `window` in the order they were added, capture or not: the one that keeps the
  // question away must be there before any guard. Neither listener here uses capture, so jsdom does the same.
  it('no guard added after start-up is asked whether to stay, and every one is until then', () => {
    const { end } = setup();
    const guard = vi.fn((event: Event) => event.preventDefault());
    window.addEventListener('beforeunload', guard);
    expect(asksToStay()).toBe(true);
    guard.mockClear();
    end(true);
    expect(asksToStay()).toBe(false);
    expect(guard).not.toHaveBeenCalled();
  });

  const button = () => document.querySelector<HTMLButtonElement>('html > button');

  it('if the new page does not come, a button outside the hidden page shows after a while, focused, and loads it', () => {
    vi.useFakeTimers();
    const { replace, end } = setup();
    end(true);
    vi.advanceTimersByTime(2_900);
    expect(button()).toBeNull();
    vi.advanceTimersByTime(200);
    expect(button()!.textContent).toBe('Load again');
    expect(document.body.contains(button())).toBe(false);
    expect(document.activeElement).toBe(button());
    button()!.click();
    expect(replace.mock.calls).toEqual([['/dashboard'], ['/dashboard']]);
  });

  // A native modal dialog makes everything outside it inert, also while its hidden body shows nothing of it.
  it('an open dialog is closed, so that it does not block the button', () => {
    const dialog = document.body.appendChild(document.createElement('dialog'));
    dialog.setAttribute('open', '');
    // jsdom does not implement it.
    dialog.close = vi.fn();
    const { end } = setup();
    end(true);
    expect(dialog.close).toHaveBeenCalledOnce();
    dialog.remove();
  });

  it('the tab title no longer names what was on the page, however late an answer sets it again', async () => {
    vi.useFakeTimers();
    document.title = 'MISH – Přehled';
    const { end } = setup();
    end(true);
    expect(document.title).toBe('MISH');
    await vi.advanceTimersByTimeAsync(5_000);
    document.title = 'MISH – Kapitola Alice';
    await vi.advanceTimersByTimeAsync(0);
    expect(document.title).toBe('MISH');
  });
});

describe('signing out', () => {
  // #676: the app has asked before, and by now the session and the drafts are gone: "stay" could not bring them back.
  it('clears what the tab kept, leaves the page as it is, and the browser no longer asks whether to leave', () => {
    const { replace, end } = setup();
    const guard = vi.fn((event: Event) => event.preventDefault());
    window.addEventListener('beforeunload', guard);
    expect(asksToStay()).toBe(true);
    guard.mockClear();
    sessionStorage.setItem('mish.course-context', '{"c1":"k1"}');
    end(false);
    expect(sessionStorage.length).toBe(0);
    expect(replace).not.toHaveBeenCalled();
    expect(document.body.style.display).toBe('');
    expect(asksToStay()).toBe(false);
    expect(guard).not.toHaveBeenCalled();
  });

  it('the left page loads anew when the browser brings it back from its cache', () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { reload });
    setup().end(false);
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
    expect(reload).not.toHaveBeenCalled();
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('the tab that signs out', () => {
  it('can store nothing more: a draft due after the deletion is not written again', () => {
    const opened = vi.fn();
    class Factory {
      open() {
        opened();
      }
    }
    vi.stubGlobal('IDBFactory', Factory);
    setup().end(false);
    expect(() => new Factory().open()).toThrow('signed out');
    expect(opened).not.toHaveBeenCalled();
  });
});

// The end-session page does not come: the session and the drafts are gone, so the page must not look signed in.
describe('the way to Keycloak fails after the check', () => {
  const button = () => document.querySelector<HTMLButtonElement>('html > button');
  const out = () => {
    vi.useFakeTimers();
    const replace = vi.fn<(url: string) => void>();
    const end = pageEnd(
      replace,
      '/dashboard',
      () => 'Load again',
      () => 'Finish signing out',
    );
    end(false, undefined, 'https://kc/logout');
    return replace;
  };

  it('for three seconds the page stays as it is', () => {
    out();
    vi.advanceTimersByTime(2_900);
    expect(document.body.style.display).toBe('');
    expect(button()).toBeNull();
  });

  it('then it is hidden, unnamed, and offers to finish: a focused button that goes to Keycloak again', () => {
    document.title = 'MISH – Přehled';
    const replace = out();
    vi.advanceTimersByTime(3_100);
    expect(document.body.style.display).toBe('none');
    expect(document.title).toBe('MISH');
    expect(button()!.textContent).toBe('Finish signing out');
    expect(document.activeElement).toBe(button());
    expect(replace).not.toHaveBeenCalled();
    button()!.click();
    expect(replace.mock.calls).toEqual([['https://kc/logout']]);
  });
});

describe('AUTH-027: signed out in another tab', () => {
  const stubFactory = () => {
    class Factory {
      open() {
        return 'opened';
      }
    }
    vi.stubGlobal('IDBFactory', Factory);
    return new Factory();
  };

  it('a button that shows says that they signed out, not that another person came', () => {
    vi.useFakeTimers();
    const end = pageEnd(vi.fn(), '/dashboard', (signedOut) => (signedOut ? 'You signed out' : 'Another person'));
    end(false, () => new Promise<void>(() => undefined));
    vi.advanceTimersByTime(3_100);
    expect(document.querySelector('html > button')!.textContent).toBe('You signed out');
  });

  it('the page is hidden at once, asks nobody, writes nothing and then loads the start page', async () => {
    const factory = stubFactory();
    const { replace, end } = setup();
    const stored = vi.fn();
    window.addEventListener('pagehide', stored);
    window.addEventListener('beforeunload', (event) => event.preventDefault());
    sessionStorage.setItem('mish.course-context', '{"c1":"k1"}');
    let forgotten: () => void = () => undefined;
    const forget = vi.fn(() => {
      // Nothing can be stored again by the time the deletion starts.
      expect(() => factory.open()).toThrow();
      return new Promise<void>((resolve) => (forgotten = resolve));
    });

    end(false, forget);

    expect(forget).toHaveBeenCalledTimes(1);
    expect(document.body.style.display).toBe('none');
    expect(sessionStorage.length).toBe(0);
    expect(asksToStay()).toBe(false);
    expect(stored).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(replace).not.toHaveBeenCalled();
    forgotten();
    await vi.waitFor(() => expect(replace.mock.calls).toEqual([['/']]));
  });

  it('a page that only loses its user to another one still stores', () => {
    const factory = stubFactory();
    setup().end(true);
    expect(factory.open()).toBe('opened');
  });
});

describe('userChannel', () => {
  it('tells the other tabs who signed in, not itself', async () => {
    const mine = vi.fn();
    const theirs = vi.fn();
    const tell = userChannel(mine);
    userChannel(theirs);
    tell('u-1');
    await vi.waitFor(() => expect(theirs).toHaveBeenCalledWith('u-1'));
    expect(mine).not.toHaveBeenCalled();
  });

  it('tells a sign-out apart, in a shape that older tabs ignore', async () => {
    const theirs = vi.fn();
    const raw: unknown[] = [];
    const other = new BroadcastChannel('mish-user');
    other.onmessage = ({ data }) => raw.push(data);
    const tell = userChannel(vi.fn());
    userChannel(theirs);
    tell('u-1', 1_000);
    await vi.waitFor(() => expect(theirs.mock.calls).toEqual([['u-1', 1_000]]));
    expect(raw).toEqual([{ signedOut: 'u-1', at: 1_000 }]);
    other.close();
  });

  it('a sign-out without a usable time is still one, of an unknown time', async () => {
    const heard = vi.fn();
    userChannel(heard);
    const other = new BroadcastChannel('mish-user');
    other.postMessage({ signedOut: 'u-1' });
    other.postMessage({ signedOut: 'u-2', at: '1000' });
    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(2));
    expect(heard.mock.calls).toEqual([
      ['u-1', Number.NaN],
      ['u-2', Number.NaN],
    ]);
    other.close();
  });

  it('hears nothing but a user id', async () => {
    const heard = vi.fn();
    userChannel(heard);
    const other = new BroadcastChannel('mish-user');
    for (const message of [undefined, null, '', 1, { sub: 'u-2' }, { signedOut: '' }, { signedOut: 1 }, 'u-2'])
      other.postMessage(message);
    await vi.waitFor(() => expect(heard).toHaveBeenCalledWith('u-2'));
    expect(heard).toHaveBeenCalledTimes(1);
    other.close();
  });

  it('does nothing where the browser has no channel', () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    expect(() => userChannel(vi.fn())('u-1')).not.toThrow();
  });
});

// #1003: the shell notes the place on a page (with its address) as the document is left, and the way to the sign-out,
// or to the next page, leaves it after the tab's storage was cleared.
describe('what is written as the page is left stays out of the ended tab', () => {
  const noted = () => sessionStorage.setItem('mish.place', '[["0 https://app/profile",100]]');

  it.each([
    ['a sign-out here', (end: ReturnType<typeof setup>['end']) => end(false, undefined, 'https://kc/logout')],
    ['a sign-out in another tab', (end: ReturnType<typeof setup>['end']) => end(false, () => Promise.resolve())],
    ['another person', (end: ReturnType<typeof setup>['end']) => end(true)],
  ])('%s: nothing but the note of the sign-out is left', (_, ended) => {
    vi.useFakeTimers();
    window.addEventListener('pagehide', noted);
    const { end } = setup();

    ended(end);
    // Written after the page ended, and read back by the page the sign-in server returns to (session.ts).
    sessionStorage.setItem('mish.signed-out', '1 u1');
    window.dispatchEvent(new Event('pagehide'));

    expect(Object.keys(sessionStorage)).toEqual(['mish.signed-out']);
  });

  it('a page that was not ended keeps what is noted', () => {
    window.addEventListener('pagehide', noted);
    setup();
    window.dispatchEvent(new Event('pagehide'));
    expect(sessionStorage.getItem('mish.place')).not.toBeNull();
  });
});
