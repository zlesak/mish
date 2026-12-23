// A page holds its user's work in more places than can be cleared one by one (queries, forms, messages, module state,
// running transfers), so when the person changes, the page is left for a new one.

/**
 * Call once at start-up, before anything can guard against leaving. The returned function ends the page for its user:
 * what the tab kept for them goes, and a copy the browser cached loads anew. With `otherUser` the page is also hidden
 * at once and replaced by `url`; if that is long in coming, a button (`label`) loads it.
 */
export function pageEnd(replace: (url: string) => void, url: string, label: () => string) {
  let replacing = false;
  // No "leave the page?" then: staying would keep the previous person's page. Added first, because Chromium asks the
  // listeners of `window` in the order they came.
  window.addEventListener('beforeunload', (event) => {
    if (replacing) event.stopImmediatePropagation();
  });
  return (otherUser: boolean): void => {
    sessionStorage.clear();
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) window.location.reload();
    });
    if (!otherUser) return;
    replacing = true;
    document.body.style.display = 'none';
    // Outside the hidden body. A button: links are taken over by the router and by leave guards.
    const button = document.createElement('button');
    button.textContent = label();
    button.onclick = () => replace(url);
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
    // Editors write unsaved text to its author's local draft on `pagehide`. The navigation waits one task: Chromium
    // loses a write that was only just asked for when the next page arrives quickly.
    window.dispatchEvent(new Event('pagehide'));
    setTimeout(() => replace(url));
  };
}

/** Tells the app's other tabs who signed in here; `heard` gets who signs in there. */
export function userChannel(heard: (userId: string) => void): (userId: string) => void {
  if (typeof BroadcastChannel === 'undefined') return () => undefined;
  const channel = new BroadcastChannel('mish-user');
  channel.onmessage = ({ data }) => {
    if (typeof data === 'string' && data) heard(data);
  };
  return (userId) => channel.postMessage(userId);
}
