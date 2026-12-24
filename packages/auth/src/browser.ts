// Sign-in without leaving the page (R16): the start-up restore loads Keycloak in a hidden frame (prompt=none), the
// re-login after an ended session in a popup. Both come back to the static callback page (apps/shell/public/
// auth-callback.html), which posts its URL to this window. Only that message is accepted: same origin, from the frame
// or popup this function opened, carrying the `state` of the request it made.
import { describeError } from './log';

/** Message type the callback page posts (with targetOrigin = location.origin). */
export const CALLBACK_MESSAGE = 'mish:auth-callback';
/** No answer from Keycloak in the hidden frame within this time = no session (slow or blocked frame). */
export const SILENT_TIMEOUT_MS = 10_000;
const POPUP_POLL_MS = 500;

/** `state` of a URL: the request carries it in the query, Keycloak's answer in the fragment (response_mode=fragment). */
const stateOf = (url: string) => new URL(url).searchParams.get('state');
const callbackState = (url: URL) => new URLSearchParams(url.hash.slice(1)).get('state');

/**
 * Resolves with the callback URL posted by `source()` for the request `requestUrl`; anything else is ignored.
 * `stop` registers a reject path (timeout, closed popup) and cleanup.
 */
function awaitCallback(
  requestUrl: string,
  source: () => MessageEventSource | null,
  stop: (fail: (error: Error) => void) => () => void,
): Promise<string> {
  const expectedState = stateOf(requestUrl);
  return new Promise((resolve, reject) => {
    let cleanup: () => void = () => undefined;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source === null || event.source !== source()) return;
      const data: unknown = event.data;
      if (typeof data !== 'object' || data === null) return;
      const { type, url } = data as { type?: unknown; url?: unknown };
      if (type !== CALLBACK_MESSAGE || typeof url !== 'string') return;
      let callback: URL;
      try {
        callback = new URL(url);
      } catch (error) {
        console.warn('[@mish/auth] ignored a callback message with an unreadable URL', describeError(error));
        return;
      }
      if (callback.origin !== window.location.origin || expectedState === null) return;
      if (callbackState(callback) !== expectedState) return;
      finish();
      resolve(url);
    };
    const finish = () => {
      window.removeEventListener('message', onMessage);
      cleanup();
    };
    window.addEventListener('message', onMessage);
    cleanup = stop((error) => {
      finish();
      reject(error);
    });
  });
}

/** Start-up restore: the prompt=none request in a hidden iframe. Rejects on timeout; the frame is always removed. */
export function frameSignin(url: string, timeoutMs = SILENT_TIMEOUT_MS): Promise<string> {
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  // A name no earlier frame had: after Back or Forward WebKit loads into a frame added before the page's load event what
  // the frame of the same name showed then (the old callback page), not `url`.
  frame.name = `mish-restore-${crypto.randomUUID()}`;
  const result = awaitCallback(
    url,
    () => frame.contentWindow,
    (fail) => {
      const timer = setTimeout(() => fail(new Error('silent sign-in timed out')), timeoutMs);
      return () => {
        clearTimeout(timer);
        frame.remove();
      };
    },
  );
  frame.src = url;
  document.body.append(frame);
  return result;
}

let loginWindow: Window | null = null;

/** Brings the open re-login window to the front (call from a click); nothing when there is none. */
export function focusSignin(): void {
  if (loginWindow && !loginWindow.closed) loginWindow.focus();
}

/**
 * Re-login: opens the request in a popup (call from a click). With an address still to come the popup opens empty, so
 * that the click still allows it, and closes again if none comes. Rejects when blocked or closed by the user.
 */
export function popupSignin(url: string | Promise<string>): Promise<string> {
  const popup = window.open(typeof url === 'string' ? url : '', 'mish-signin', 'popup,width=520,height=680');
  if (popup === null) return Promise.reject(new Error('popup blocked'));
  loginWindow = popup;
  const answered = (request: string) =>
    awaitCallback(
      request,
      () => popup,
      (fail) => {
        const poll = setInterval(() => {
          if (popup.closed) fail(new Error('popup closed'));
        }, POPUP_POLL_MS);
        return () => {
          clearInterval(poll);
          if (!popup.closed) popup.close();
        };
      },
    );
  if (typeof url === 'string') return answered(url);
  return url.then(
    (request) => {
      popup.location.replace(request);
      return answered(request);
    },
    (error: unknown) => {
      popup.close();
      throw error;
    },
  );
}
