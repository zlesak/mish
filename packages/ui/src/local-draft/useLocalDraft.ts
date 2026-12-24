import { useCallback, useEffect, useRef, useState } from 'react';
import {
  browserStore,
  draftKey,
  isOutdated,
  logDraftFailure,
  purgeDrafts,
  shouldOffer,
  type DraftKind,
  type DraftRecord,
  type DraftStore,
} from './store';

export const WRITE_DEBOUNCE_MS = 5000;

export interface UseLocalDraftOptions<T> {
  /** The signed-in user id (token `sub`); without it nothing is stored or offered. */
  sub: string | undefined;
  kind: DraftKind;
  /** The entity's id; absent for a new one. */
  id?: string | undefined;
  /** What the server has now (edit of an existing entity); `updated` is epoch ms. */
  server?: { version: number; updated: number | null } | undefined;
  /** The body the editor starts with (server data or empty): a record equal to it is not offered. */
  start: T;
  /** The body as the editor has it now. */
  current: T;
  /** Written (every five seconds) only while the editor has unsaved changes. */
  dirty: boolean;
  /** False when this editor already started from a restored draft: no second offer. */
  offerEnabled?: boolean;
  /** The editor's open create: written with the text, and set again when that text is restored. */
  openCreate?: { current: unknown };
  /** Whether two bodies hold the same: a record equal to `start` is deleted. Defaults to equal JSON. */
  equals?: (a: T, b: T) => boolean;
  /** Called with the stored body when the user restores it. */
  onRestore: (body: T) => void;
  store?: DraftStore | undefined;
  debounceMs?: number;
  now?: () => number;
}

export interface LocalDraftOffer {
  savedAt: number;
  /** The server version changed after the draft started ("mezitím se změnila"). */
  outdated: boolean;
}

export interface LocalDraft {
  offer: LocalDraftOffer | null;
  restore: () => void;
  discard: () => void;
  /**
   * After a successful save: deletes the record and stops writing for the rest of this editor's life. A save that ends
   * after the editor was left keeps a record written since then: it is a newer editor's (#574).
   */
  clear: () => void;
  /**
   * Before a message that the author's text stays, also when the server's copy changed meanwhile. An open editor (a
   * conflict) writes its text now. One that was left after a failed save (#584) stamps its record anew; a record deleted
   * or holding a newer text is not written back, and an open editor leaves a newer text of another tab. False when the
   * text is not stored (nothing unsaved, an offer still open, storage failed): the message then must not promise it.
   */
  keep: (saved?: SavedAs) => Promise<boolean>;
  /** Before a save is sent (#715): the text it sends is stored at once, not at the next due write. */
  writeNow: (body: unknown) => void;
}

/** What the server saved while the author typed on: the text, as `body`, is unsaved work over this version. */
export interface SavedAs {
  id: string;
  version: number;
  /** Default: the text as the editor has it. */
  body?: unknown;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Told the key of every deleted record: another editor may still be offering it (#584). */
const removed = new Set<(key: string) => void>();

/**
 * The editors' local draft (R57, NAV-007): purges old records at start, offers a newer stored version, and writes the
 * current body at most every five seconds while there are unsaved changes. Storage failures are logged, never thrown.
 */
export function useLocalDraft<T>(options: UseLocalDraftOptions<T>): LocalDraft {
  const { sub, kind, id, dirty, current, debounceMs = WRITE_DEBOUNCE_MS } = options;
  const [store] = useState<DraftStore | undefined>(() => options.store ?? browserStore());
  const [offered, setOffered] = useState<{ record: DraftRecord; outdated: boolean } | null>(null);
  const key = sub ? draftKey(sub, kind, id) : undefined;
  const latestRef = useRef(options);
  useEffect(() => {
    latestRef.current = options;
  });
  const closedRef = useRef(false);
  const waitingRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const bodyRef = useRef(current);
  /** The last edit, and the last one a write has stored. A write that was refused or failed leaves them apart. */
  const editRef = useRef(0);
  const storedEditRef = useRef(0);
  /** A record of this editor exists (written, or restored from): it goes when the user reverts every edit (#234). */
  const recordRef = useRef(false);
  /** When this editor last wrote, or else started: a different text stored since then is another tab's. */
  const wroteRef = useRef(0);

  const write = useCallback(
    async (kept?: true) => {
      timerRef.current = undefined;
      if (!store || !key || closedRef.current || waitingRef.current) return false;
      const { server, openCreate } = latestRef.current;
      const edit = editRef.current;
      try {
        recordRef.current = true;
        wroteRef.current = latestRef.current.now?.() ?? Date.now();
        await store.put(key, {
          baseVersion: server?.version ?? null,
          savedAt: wroteRef.current,
          body: bodyRef.current,
          ...(openCreate?.current ? { create: openCreate.current } : null),
          ...(kept ? { kept } : null),
        });
        storedEditRef.current = Math.max(storedEditRef.current, edit);
        return true;
      } catch (error) {
        logDraftFailure('write', error);
        return false;
      }
    },
    [store, key],
  );

  // The check for an offer is over, or the offer is gone, so writes go on. What was typed meanwhile is due now, not at
  // the next key stroke.
  const resume = useCallback(() => {
    if (!waitingRef.current) return;
    waitingRef.current = false;
    if (latestRef.current.dirty && !closedRef.current) timerRef.current ??= setTimeout(() => void write(), debounceMs);
  }, [write, debounceMs]);

  // Start: purge, then look for something to offer.
  const offerEnabled = options.offerEnabled ?? true;
  useEffect(() => {
    if (!store || !key || !sub) return;
    let cancelled = false;
    waitingRef.current = offerEnabled;
    void (async () => {
      const now = latestRef.current.now?.() ?? Date.now();
      wroteRef.current ||= now;
      await purgeDrafts(store, { now });
      if (!offerEnabled) return;
      let shown = false;
      try {
        const record = await store.get(key);
        if (cancelled) return;
        const { server, start, equals = same } = latestRef.current;
        const sameAsStart = record !== undefined && equals(record.body as T, start);
        // The server already holds this text; left here, it would be offered as unsaved after a later change.
        if (sameAsStart) await store.delete(key);
        if (record && shouldOffer({ record, ...(server ? { server } : {}), sameAsStart })) {
          setOffered({ record, outdated: isOutdated(record, server) });
          shown = true;
        }
      } catch (error) {
        logDraftFailure('read', error);
      } finally {
        // Writes stay paused while the offer is open: typing must not overwrite the record that is being offered.
        if (!cancelled && !shown) resume();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [store, key, sub, offerEnabled, resume]);

  // A save that was still running when this editor opened has worked: its text is no longer on offer.
  useEffect(() => {
    const gone = (deleted: string) => {
      if (deleted !== key) return;
      resume();
      setOffered(null);
    };
    removed.add(gone);
    return () => void removed.delete(gone);
  }, [key, resume]);

  const remove = useCallback(
    async (notAfter?: number) => {
      if (!store || !key) return;
      try {
        if (notAfter !== undefined && ((await store.get(key))?.savedAt ?? 0) > notAfter) return;
        await store.delete(key);
        for (const told of removed) told(key);
      } catch (error) {
        logDraftFailure('delete', error);
      }
    },
    [store, key],
  );

  useEffect(() => {
    bodyRef.current = current;
    if (!store || !key || closedRef.current) return;
    if (!dirty) {
      // Every edit was reverted: nothing is left to protect, and the record written before would be offered stale next
      // time (NIT-3). A write that is still due is dropped.
      if (timerRef.current !== undefined) clearTimeout(timerRef.current);
      timerRef.current = undefined;
      storedEditRef.current = editRef.current;
      if (recordRef.current && !waitingRef.current) {
        recordRef.current = false;
        void remove();
      }
      return;
    }
    editRef.current++;
    // A write is already due: it will carry this body too (every five seconds, not after every key stroke).
    timerRef.current ??= setTimeout(() => void write(), debounceMs);
  }, [current, dirty, store, key, debounceMs, write, remove]);

  // A save that left later changes unsaved: the text now starts from the stored version, under a new entity's own key,
  // and an offer of an older text is over.
  const base = options.server?.version;
  const storedRef = useRef({ key, base, sub });
  useEffect(() => {
    const before = storedRef.current;
    storedRef.current = { key, base, sub };
    // Another user's records are theirs: nothing of the earlier one is deleted or written.
    if (!store || !before.key || before.sub !== sub || (before.key === key && before.base === base)) return;
    if (before.key !== key) {
      // Only the record of "new" moves.
      if (before.key !== draftKey(sub, kind)) return;
      void store.delete(before.key);
    }
    waitingRef.current = false;
    setOffered(null);
    if (latestRef.current.dirty) void write();
  }, [store, key, base, sub, kind, write]);

  // Leaving the page (a reload, a closed tab) writes what is not stored yet, best effort. Already when the browser
  // starts to ask (`beforeunload`) or the tab is hidden: a write begun on `pagehide` alone does not finish on a reload
  // (#715). The person may stay, and the write may be refused or fail: only a write that ended well counts.
  useEffect(() => {
    const flush = () => {
      if (editRef.current === storedEditRef.current) return;
      clearTimeout(timerRef.current);
      timerRef.current = undefined;
      void write();
    };
    const hidden = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
      document.removeEventListener('visibilitychange', hidden);
      // Unmounting (Back, a link): the edit must survive leaving. `clear()` has closed the draft after a save, so
      // nothing is written then.
      flush();
    };
  }, [write]);

  /** When the editor was left; undefined while it is open. */
  const leftAtRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    // Set in the effect too: StrictMode runs effect, cleanup, effect.
    leftAtRef.current = undefined;
    return () => {
      leftAtRef.current = latestRef.current.now?.() ?? Date.now();
    };
  }, []);

  return {
    writeNow: (body) => {
      if (!latestRef.current.dirty) return;
      bodyRef.current = body as T;
      editRef.current++;
      clearTimeout(timerRef.current);
      void write();
    },
    offer: offered ? { savedAt: offered.record.savedAt, outdated: offered.outdated } : null,
    restore: () => {
      if (!offered) return;
      waitingRef.current = false;
      recordRef.current = true;
      setOffered(null);
      const { openCreate, onRestore } = latestRef.current;
      if (openCreate && offered.record.create) openCreate.current = offered.record.create;
      onRestore(offered.record.body as T);
    },
    discard: () => {
      resume();
      setOffered(null);
      void remove();
    },
    clear: () => {
      closedRef.current = true;
      if (timerRef.current !== undefined) clearTimeout(timerRef.current);
      timerRef.current = undefined;
      void remove(leftAtRef.current);
    },
    keep: async (saved) => {
      const { dirty: unsaved, now } = latestRef.current;
      if (!store || !key || closedRef.current || !unsaved) return false;
      try {
        const held = await store.get(key);
        if (saved) {
          // A record deleted or rewritten since the editor was left is not brought back.
          if (leftAtRef.current !== undefined && !(held && same(held.body, bodyRef.current))) return false;
          const to = draftKey(latestRef.current.sub, latestRef.current.kind, saved.id);
          await store.put(to, {
            baseVersion: saved.version,
            savedAt: now?.() ?? Date.now(),
            body: saved.body ?? bodyRef.current,
            kept: true,
          });
          if (to !== key) {
            await store.delete(key);
            // A "new" editor opened meanwhile offers this text: saving it there would create it twice.
            for (const told of removed) told(key);
          }
          return true;
        }
        if (leftAtRef.current === undefined) {
          if (held && held.savedAt > wroteRef.current && !same(held.body, bodyRef.current)) return false;
          clearTimeout(timerRef.current);
          return write(true);
        }
        // Gone means deleted on purpose (discarded, saved since, signed out): it stays gone.
        if (!held || !same(held.body, bodyRef.current)) return false;
        await store.put(key, { ...held, savedAt: now?.() ?? Date.now(), kept: true });
        return true;
      } catch (error) {
        logDraftFailure('write', error);
        return false;
      }
    },
  };
}
