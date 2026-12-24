import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CALLBACK_MESSAGE, focusSignin, frameSignin, popupSignin } from '../src/browser';

const origin = window.location.origin;
const request = `${origin}/auth/realms/mish/protocol/openid-connect/auth?state=s-1&prompt=none`;
const callback = `${origin}/auth-callback.html#code=c&state=s-1`;

const post = (source: MessageEventSource | null, data: unknown, from = origin) =>
  window.dispatchEvent(new MessageEvent('message', { data, origin: from, source }));
const frame = () => document.querySelector('iframe');

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('frameSignin (start-up restore)', () => {
  it('a hidden frame loads the request; the callback URL posted by that frame resolves it; the frame is removed', async () => {
    const result = frameSignin(request);
    expect(frame()?.hidden).toBe(true);
    expect(frame()?.src).toBe(request);
    post(frame()!.contentWindow, { type: CALLBACK_MESSAGE, url: callback });
    await expect(result).resolves.toBe(callback);
    expect(frame()).toBeNull();
  });

  // WebKit, after Back or Forward, loads into a frame added before the page's load event the address which the frame of
  // the same name had in that history entry, not its `src`. A frame with a name of its own has no such address.
  it('every frame has a name of its own, set before the frame is in the page (#792)', async () => {
    const names: string[] = [];
    const append = document.body.append.bind(document.body);
    vi.spyOn(document.body, 'append').mockImplementation((...nodes) => {
      names.push((nodes[0] as HTMLIFrameElement).name);
      append(...nodes);
    });
    for (let i = 0; i < 2; i++) {
      const result = frameSignin(request);
      post(frame()!.contentWindow, { type: CALLBACK_MESSAGE, url: callback });
      await result;
    }
    expect(names).toHaveLength(2);
    expect(names.every((name) => name !== '')).toBe(true);
    expect(new Set(names).size).toBe(2);
  });

  it('ignores forged messages: other origin, other source, other state, other type; then times out (anonymous)', async () => {
    const result = frameSignin(request, 10_000);
    const outcome = result.then(
      () => 'resolved',
      (error: Error) => error.message,
    );
    const win = frame()!.contentWindow;
    post(win, { type: CALLBACK_MESSAGE, url: callback }, 'https://evil.example');
    post(window, { type: CALLBACK_MESSAGE, url: callback });
    post(win, { type: CALLBACK_MESSAGE, url: `${origin}/auth-callback.html#code=c&state=other` });
    post(win, { type: CALLBACK_MESSAGE, url: `https://evil.example/auth-callback.html#code=c&state=s-1` });
    post(win, { type: 'other', url: callback });
    post(win, 'not an object');
    await vi.advanceTimersByTimeAsync(9_999);
    expect(frame()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toBe('silent sign-in timed out');
    expect(frame()).toBeNull();
  });
});

describe('popupSignin (re-login)', () => {
  function fakePopup() {
    const popup = { closed: false, close: vi.fn(() => (popup.closed = true)) };
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
    return popup;
  }

  it('resolves with the callback posted by the popup it opened, then closes it', async () => {
    const popup = fakePopup();
    const result = popupSignin(request);
    expect(window.open).toHaveBeenCalledWith(request, 'mish-signin', expect.any(String));
    post(popup as unknown as Window, { type: CALLBACK_MESSAGE, url: callback });
    await expect(result).resolves.toBe(callback);
    expect(popup.close).toHaveBeenCalled();
  });

  it('a forged message from another origin is ignored', async () => {
    const popup = fakePopup();
    const result = popupSignin(request);
    let settled = false;
    void result.then(
      () => (settled = true),
      () => (settled = true),
    );
    post(popup as unknown as Window, { type: CALLBACK_MESSAGE, url: callback }, 'https://evil.example');
    await vi.advanceTimersByTimeAsync(100);
    expect(settled).toBe(false);
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(500);
    await expect(result).rejects.toThrow('popup closed');
  });

  // The window opens with the click, before the address is known, so that it is not blocked.
  it('an address still to come: the window opens empty at once and goes there', async () => {
    const popup = Object.assign(fakePopup(), { location: { replace: vi.fn() } });
    const result = popupSignin(Promise.resolve(request));
    expect(window.open).toHaveBeenCalledWith('', 'mish-signin', expect.any(String));
    await vi.advanceTimersByTimeAsync(0);
    expect(popup.location.replace).toHaveBeenCalledWith(request);
    post(popup as unknown as Window, { type: CALLBACK_MESSAGE, url: callback });
    await expect(result).resolves.toBe(callback);
  });

  it('no address comes: the empty window is closed', async () => {
    const popup = Object.assign(fakePopup(), { location: { replace: vi.fn() } });
    await expect(popupSignin(Promise.reject(new Error('down')))).rejects.toThrow('down');
    expect(popup.close).toHaveBeenCalled();
    expect(popup.location.replace).not.toHaveBeenCalled();
  });

  it('the open window can be brought to the front; a closed or missing one is left alone', async () => {
    const popup = Object.assign(fakePopup(), { focus: vi.fn() });
    const result = popupSignin(request);
    focusSignin();
    expect(popup.focus).toHaveBeenCalledTimes(1);
    post(popup as unknown as Window, { type: CALLBACK_MESSAGE, url: callback });
    await result;
    focusSignin();
    expect(popup.focus).toHaveBeenCalledTimes(1);
    expect(window.open).toHaveBeenCalledTimes(1);
  });

  it('a blocked popup rejects at once', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    await expect(popupSignin(request)).rejects.toThrow('popup blocked');
  });
});
