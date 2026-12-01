// What this app keeps in the browser for the signed-in user (R57 drafts of editors, R65 offline queue of quiz answers):
// the student's own answers and the teacher's unsaved texts, never tokens. Signing out deletes it (S9: a shared PC must
// not hand them to the next person), so the names live here, next to signOut, and the features import them.
/** IndexedDB databases with per-user data: `mish-attempts` (V11-3, R65), `mish-drafts` (V11-2, R57). */
export const LOCAL_DATABASES = ['mish-attempts', 'mish-drafts'] as const;

/** Sign-out never waits longer than this for the browser (a database held open by another tab reports `blocked`). */
export const CLEAR_LOCAL_DATA_TIMEOUT_MS = 500;

/**
 * Deletes the databases of LOCAL_DATABASES. Resolves when each request has finished, failed or been blocked (the browser
 * deletes a blocked one as soon as the other tab closes it), or after the timeout; never rejects and logs nothing.
 */
export function clearLocalData(
  idb?: Pick<IDBFactory, 'deleteDatabase'>,
  timeoutMs: number = CLEAR_LOCAL_DATA_TIMEOUT_MS,
): Promise<void> {
  let factory: Pick<IDBFactory, 'deleteDatabase'> | undefined;
  try {
    // Read here, not as a default parameter: the getter itself throws where storage is denied (DEVCR-V11-3 MAJOR-1).
    factory = idb ?? globalThis.indexedDB;
  } catch {
    return Promise.resolve(); // no storage, so nothing of the user's is kept here
  }
  if (factory === undefined) return Promise.resolve();
  const each = LOCAL_DATABASES.map(
    (name) =>
      new Promise<void>((resolve) => {
        try {
          const request = factory.deleteDatabase(name);
          request.onsuccess = () => resolve();
          request.onerror = () => resolve();
          request.onblocked = () => resolve();
        } catch {
          resolve(); // storage disabled (private mode, policy): nothing to delete
        }
      }),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  return Promise.race([Promise.all(each).then(() => undefined), timeout]).finally(() => clearTimeout(timer));
}
