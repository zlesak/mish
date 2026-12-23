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
   * or holding a newer text is not written back. False when the text is not stored (nothing unsaved, an offer still open,
   * storage failed): the message then must not promise it.
   */
  keep: () => Promise<boolean>;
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
  /** A record of this editor exists (written, or restored from): it goes when the user reverts every edit (#234). */
  const recordRef = useRef(false);

  // Start: purge, then look for something to offer.
  const offerEnabled = options.offerEnabled ?? true;
  useEffect(() => {
    if (!store || !key || !sub) return;
    let cancelled = false;
    waitingRef.current = offerEnabled;
    void (async () => {
      const now = latestRef.current.now?.() ?? Date.now();
      await purgeDrafts(store, { now });
      if (!offerEnabled) return;
      let shown = false;
      try {
        const record = await store.get(key);
        if (cancelled) return;
        const { server, start } = latestRef.current;
        if (record && shouldOffer({ record, ...(server ? { server } : {}), sameAsStart: same(record.body, start) })) {
          setOffered({ record, outdated: isOutdated(record, server) });
          shown = true;
        }
      } catch (error) {
        logDraftFailure('read', error);
      } finally {
        // Writes stay paused while the offer is open: typing must not overwrite the record that is being offered.
        if (!cancelled && !shown) waitingRef.current = false;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [store, key, sub, offerEnabled]);

  const write = useCallback(
    async (kept?: true) => {
      timerRef.current = undefined;
      if (!store || !key || closedRef.current || waitingRef.current) return false;
      const { server } = latestRef.current;
      try {
        recordRef.current = true;
        await store.put(key, {
          baseVersion: server?.version ?? null,
          savedAt: latestRef.current.now?.() ?? Date.now(),
          body: bodyRef.current,
          ...(kept ? { kept } : null),
        });
        return true;
      } catch (error) {
        logDraftFailure('write', error);
        return false;
      }
    },
    [store, key],
  );

  // The offer is gone, so writes go on. What was typed while it was open is due now, not at the next key stroke.
  const resume = useCallback(() => {
    if (!waitingRef.current) return;
    waitingRef.current = false;
    if (latestRef.current.dirty && !closedRef.current) timerRef.current ??= setTimeout(() => void write(), debounceMs);
  }, [write, debounceMs]);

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
      if (recordRef.current && !waitingRef.current) {
        recordRef.current = false;
        void remove();
      }
      return;
    }
    // A write is already due: it will carry this body too (every five seconds, not after every key stroke).
    timerRef.current ??= setTimeout(() => void write(), debounceMs);
  }, [current, dirty, store, key, debounceMs, write, remove]);

  // Leaving the page (a reload, a closed tab) writes what is waiting, best effort.
  useEffect(() => {
    const flush = () => {
      if (timerRef.current === undefined) return;
      clearTimeout(timerRef.current);
      void write();
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      // Unmounting (Back, a link) with a write still due: write it now, the edit must survive leaving. `clear()` has
      // closed the draft after a save, so nothing is written then.
      if (timerRef.current !== undefined) {
        clearTimeout(timerRef.current);
        void write();
      }
      timerRef.current = undefined;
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
    offer: offered ? { savedAt: offered.record.savedAt, outdated: offered.outdated } : null,
    restore: () => {
      if (!offered) return;
      waitingRef.current = false;
      recordRef.current = true;
      setOffered(null);
      latestRef.current.onRestore(offered.record.body as T);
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
    keep: async () => {
      const { dirty: unsaved, now } = latestRef.current;
      if (!store || !key || closedRef.current || !unsaved) return false;
      if (leftAtRef.current === undefined) {
        clearTimeout(timerRef.current);
        return write(true);
      }
      try {
        const held = await store.get(key);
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
