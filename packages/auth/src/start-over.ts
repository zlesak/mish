// A page holds its user's work in more places than can be cleared one by one (queries, forms, messages, module state,
// running transfers), so when the person changes or signs out in another tab, the page is left for a new one.
import type { TabListener } from './session';

/**
 * Call once at start-up, before anything can guard against leaving. The returned function ends the page for its user:
 * what the tab kept for them goes, and a copy the browser cached loads anew. With `otherUser` the page is also hidden
 * at once and replaced by `url`; if that is long in coming, a button (`label`) loads it. With `forget` (they signed out
 * in another tab) it is replaced by the start page `/` in the same way, but nothing on it is stored any more.
 */
export function pageEnd(replace: (url: string) => void, url: string, label: () => string) {
  let replacing = false;
  // No "leave the page?" then: staying would keep the previous person's page. Added first, because Chromium asks the
  // listeners of `window` in the order they came.
  window.addEventListener('beforeunload', (event) => {
    if (replacing) event.stopImmediatePropagation();
  });
  return (otherUser: boolean, forget?: () => Promise<void>): void => {
    sessionStorage.clear();
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) window.location.reload();
    });
    if (!otherUser && !forget) return;
    const next = forget ? '/' : url;
    replacing = true;
    document.body.style.display = 'none';
    // Outside the hidden body. A button: links are taken over by the router and by leave guards.
    const button = document.createElement('button');
    button.textContent = label();
    button.onclick = () => replace(next);
    // The title can name a person or their work, and a late answer may set it again at any time.
    const unname = () => {
      if (document.title !== 'MISH') document.title = 'MISH';
    };
    new MutationObserver(unname).observe(document.head, { subtree: true, childList: true });
    unname();
    setTimeout(() => {
      document.documentElement.append(button);
      button.focus();
    }, 3_000);
    const leave = () => void setTimeout(() => replace(next));
    if (forget) {
      // An editor or a queue would create a deleted database again, on a timer or on the real `pagehide`: from here on
      // none can be opened. Only then are they deleted.
      if (typeof IDBFactory !== 'undefined') {
        IDBFactory.prototype.open = () => {
          throw new DOMException('signed out', 'InvalidStateError');
        };
      }
      void forget().then(leave);
      return;
    }
    // Editors write unsaved text to its author's local draft on `pagehide`. The navigation waits one task: Chromium
    // loses a write that was only just asked for when the next page arrives quickly.
    window.dispatchEvent(new Event('pagehide'));
    leave();
  };
}

/**
 * Tells the app's other tabs who signed in or out here; `heard` gets who does there. A sign-in is the bare user id, a
 * sign-out `{ signedOut: id, at: time of the click }`, which a tab of an older version ignores.
 */
export function userChannel(heard: TabListener): TabListener {
  if (typeof BroadcastChannel === 'undefined') return () => undefined;
  const channel = new BroadcastChannel('mish-user');
  channel.onmessage = ({ data }) => {
    const { signedOut, at } = (data ?? {}) as { signedOut?: unknown; at?: unknown };
    if (typeof data === 'string' && data) heard(data);
    else if (typeof signedOut === 'string' && signedOut) heard(signedOut, typeof at === 'number' ? at : Number.NaN);
  };
  return (userId, at) => channel.postMessage(at === undefined ? userId : { signedOut: userId, at });
}
