// #667: "Zkusit znovu" after code that did not arrive reloads the page, which is what really fetches the failed files
// again (the browser and Module Federation keep a failed module). A note in the history entry, which survives the
// reload, asks the page that comes up to put the focus on its content. Nothing is kept in storage.
const MARK = 'mishRetried';

export function markRetry(): void {
  window.history.replaceState({ ...(window.history.state as object | null), [MARK]: true }, '');
}

/** True once after a retry; the note is taken off the entry. */
export function takeRetryMark(): boolean {
  const state = window.history.state as Record<string, unknown> | null;
  if (!state?.[MARK]) return false;
  const rest = { ...state };
  delete rest[MARK];
  window.history.replaceState(rest, '');
  return true;
}

export function reloadForRetry(): void {
  markRetry();
  window.location.reload();
}
