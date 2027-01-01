// A page holds its user's work in more places than can be cleared one by one (queries, forms, messages, module state,
// running transfers), so when the person changes or signs out in another tab, the page is left for a new one.
import { SIGNED_OUT_KEY, type TabListener } from './session';
import { browserStorage } from './storage';

/**
 * An editor or a queue would create a deleted database again, on a timer or on the real `pagehide`: from here on none
 * can be opened.
 */
function closeStorage(): void {
  if (typeof IDBFactory === 'undefined') return;
  IDBFactory.prototype.open = () => {
    throw new DOMException('signed out', 'InvalidStateError');
  };
}

/**
 * What the tab keeps for its person goes, and again as the document is left: the shell notes the place on the page then
 * (#1003). Only the note of a sign-out stays, which the page Keycloak returns to reads. Listeners added by now, the
 * shell's among them, are asked first.
 */
function clearTab(): void {
  const clear = () => {
    const store = browserStorage('sessionStorage');
    for (const key of Object.keys(store ?? {})) if (key !== SIGNED_OUT_KEY) store?.removeItem(key);
  };
  clear();
  window.addEventListener('pagehide', clear);
}

/** Nothing of the person stays to be seen. */
function hidePage(): void {
  document.body.style.display = 'none';
  // An open modal dialog, hidden with the body, would still keep the button of `offer` out of reach.
  for (const dialog of document.querySelectorAll('dialog[open]')) (dialog as HTMLDialogElement).close();
  // The title can name a person or their work, and a late answer may set it again at any time.
  const unname = () => {
    if (document.title !== 'MISH') document.title = 'MISH';
  };
  new MutationObserver(unname).observe(document.head, { subtree: true, childList: true });
  unname();
}

/** The one way on from a hidden page: outside its body, and a button, as links are taken over by router and guards. */
function offer(text: string, press: () => void): void {
  const button = document.createElement('button');
  button.textContent = text;
  button.onclick = press;
  document.documentElement.append(button);
  button.focus();
}

/** How long a sign-out waits to be gone before the page offers to finish it. */
const STAYED_MS = 3_000;

/**
 * Call once at start-up, before anything can guard against leaving. The returned function ends the page for its user:
 * what the tab kept for them goes, and a copy the browser cached loads anew. When they sign out here (neither of the
 * two below) the browser no longer asks whether to leave, and nothing on the page is stored any more: the app has asked
 * before. Leaving for `signOutUrl` is the caller's; if the page is still here after some seconds, it is hidden and a
 * button (`signOutLabel`) goes there again. With `otherUser` the page is also hidden at once and replaced by `url`; if
 * that is long in coming, a button (`label`, told whether they signed out) loads it. With `forget` (they signed out in
 * another tab) it is replaced by the start page `/` in the same way, but nothing on it is stored any more.
 */
export function pageEnd(
  replace: (url: string) => void,
  url: string,
  label: (signedOut: boolean) => string,
  signOutLabel: () => string = () => label(true),
) {
  let replacing = false;
  // No "leave the page?" then: staying would keep the previous person's page. Added first, because Chromium asks the
  // listeners of `window` in the order they came.
  window.addEventListener('beforeunload', (event) => {
    if (replacing) event.stopImmediatePropagation();
  });
  return (otherUser: boolean, forget?: () => Promise<void>, signOutUrl?: string): void => {
    clearTab();
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) window.location.reload();
    });
    if (!otherUser && !forget) {
      replacing = true;
      closeStorage();
      // The way to Keycloak can still fail: this page would then look signed in, with nothing left behind it.
      if (signOutUrl !== undefined) {
        setTimeout(() => {
          hidePage();
          offer(signOutLabel(), () => replace(signOutUrl));
        }, STAYED_MS);
      }
      return;
    }
    const next = forget ? '/' : url;
    replacing = true;
    hidePage();
    setTimeout(() => offer(label(forget !== undefined), () => replace(next)), 3_000);
    const leave = () => void setTimeout(() => replace(next));
    if (forget) {
      // Only then are the databases deleted.
      closeStorage();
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
