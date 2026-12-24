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
   * after the editor was left keeps a record written since then: it is a newer editor's (#574). A text on offer stays,
   * unless `offered`: the person confirmed that unsaved changes go, or the entity is gone.
   */
  clear: (options?: { offered?: boolean }) => void;
  /**
   * Before a message that the author's text stays, also when the server's copy changed meanwhile. An open editor (a
   * conflict) writes its text now. One that was left after a failed save (#584) stamps its record anew; a record deleted
   * or holding a newer text is not written back, and an open editor leaves a newer text of another tab. False when the
   * text is not stored (nothing unsaved, storage failed): the message then must not promise it.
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

/**
 * Where a record waits for the person's answer: beside its entity's key, which stays free for what is typed meanwhile.
 * The sign-out wipe and the purge by age take these records like any other.
 */
const parkedKey = (key: string, savedAt: number) => `${key}~${savedAt}`;

interface Offered {
  /** Where the record is now. */
  at: string;
  record: DraftRecord;
}

/** Told the key of every deleted record: another editor may still be offering it (#584). */
const removed = new Set<(key: string) => void>();

/**
 * The editors' local draft (R57, NAV-007): purges old records at start, offers a newer stored version, and writes the
 * current body at most every five seconds while there are unsaved changes, also while an offer is open. An offered
 * record stays until the person answers, over a reload too; several are offered one after another, the newest first.
 * Storage failures are logged, never thrown.
 */
export function useLocalDraft<T>(options: UseLocalDraftOptions<T>): LocalDraft {
  const { sub, kind, id, dirty, current, debounceMs = WRITE_DEBOUNCE_MS } = options;
  const [store] = useState<DraftStore | undefined>(() => options.store ?? browserStore());
  const [offers, setOffers] = useState<readonly Offered[]>([]);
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
  /** The `savedAt` of this editor's own writes: another editor may have parked one of them to offer it. */
  const writtenRef = useRef(new Set<number>());

  const write = useCallback(
    async (kept?: true) => {
      timerRef.current = undefined;
      if (!store || !key || closedRef.current || waitingRef.current) return false;
      const { server, openCreate } = latestRef.current;
      const edit = editRef.current;
      try {
        recordRef.current = true;
        wroteRef.current = latestRef.current.now?.() ?? Date.now();
        writtenRef.current.add(wroteRef.current);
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

  // The check for an offer is over, so writes go on. What was typed meanwhile is due now, not at
  // the next key stroke.
  const resume = useCallback(() => {
    if (!waitingRef.current) return;
    waitingRef.current = false;
    if (latestRef.current.dirty && !closedRef.current) timerRef.current ??= setTimeout(() => void write(), debounceMs);
  }, [write, debounceMs]);

  // Start: purge, set the record to offer aside, then list what waits for an answer.
  const offerEnabled = options.offerEnabled ?? true;
  useEffect(() => {
    if (!store || !key || !sub) return;
    let cancelled = false;
    waitingRef.current = offerEnabled;
    void (async () => {
      const now = latestRef.current.now?.() ?? Date.now();
      wroteRef.current ||= now;
      await purgeDrafts(store, { now });
      // A record that could not be set aside: offered where it is, and nothing is written over it.
      let held: Offered | undefined;
      try {
        const record = offerEnabled ? await store.get(key) : undefined;
        if (cancelled) return;
        const { server, start, equals = same } = latestRef.current;
        if (record) {
          const sameAsStart = equals(record.body as T, start);
          // The server already holds this text; left here, it would be offered as unsaved after a later change.
          if (sameAsStart) await store.delete(key);
          else if (shouldOffer({ record, ...(server ? { server } : {}), sameAsStart })) {
            held = { at: key, record };
            const at = parkedKey(key, record.savedAt);
            await store.put(at, { ...record, kept: true });
            held = undefined;
            await store.delete(key);
          }
        }
      } catch (error) {
        logDraftFailure('read', error);
      }
      try {
        const found: Offered[] = held ? [held] : [];
        for (const [at, record] of await store.entries()) {
          if (!at.startsWith(`${key}~`)) continue;
          const { start, equals = same } = latestRef.current;
          if (equals(record.body as T, start)) await store.delete(at);
          else found.push({ at, record });
        }
        if (cancelled) return;
        setOffers(found.sort((a, b) => b.record.savedAt - a.record.savedAt));
      } catch (error) {
        logDraftFailure('read', error);
      }
      if (!cancelled && !held) resume();
    })();
    return () => {
      cancelled = true;
    };
  }, [store, key, sub, offerEnabled, resume]);

  // A save that was still running when this editor opened has worked: its text is no longer on offer.
  useEffect(() => {
    const gone = (deleted: string) => {
      if (deleted === key) resume();
      setOffers((all) => all.filter((o) => o.at !== deleted));
    };
    removed.add(gone);
    return () => void removed.delete(gone);
  }, [key, resume]);

  const remove = useCallback(
    async (at: string, notAfter?: number) => {
      if (!store) return;
      try {
        if (notAfter !== undefined && ((await store.get(at))?.savedAt ?? 0) > notAfter) return;
        await store.delete(at);
        for (const told of removed) told(at);
      } catch (error) {
        logDraftFailure('delete', error);
      }
    },
    [store],
  );

  /** Removes what is set aside to be offered: this editor's own texts, or with `all` every one. */
  const removeParked = useCallback(
    async (of: string, all = false) => {
      if (!store) return;
      try {
        for (const at of await store.keys()) {
          if (at.startsWith(`${of}~`) && (all || writtenRef.current.has(Number(at.slice(of.length + 1)))))
            await remove(at);
        }
      } catch (error) {
        logDraftFailure('delete', error);
      }
    },
    [store, remove],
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
        void remove(key);
      }
      return;
    }
    editRef.current++;
    // A write is already due: it will carry this body too (every five seconds, not after every key stroke).
    timerRef.current ??= setTimeout(() => void write(), debounceMs);
  }, [current, dirty, store, key, debounceMs, write, remove]);

  // A save that left later changes unsaved: the text now starts from the stored version, under a new entity's own key.
  // An offer of an older text of this entity stays; one made for "new" waits for the next new one.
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
      void removeParked(before.key);
      setOffers((all) => all.filter((o) => !o.at.startsWith(before.key!)));
    }
    waitingRef.current = false;
    if (latestRef.current.dirty) void write();
  }, [store, key, base, sub, kind, write, removeParked]);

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
    offer: offers[0]
      ? { savedAt: offers[0].record.savedAt, outdated: isOutdated(offers[0].record, options.server) }
      : null,
    restore: () => {
      const offered = offers[0];
      if (!offered || !store || !key) return;
      const { at, record } = offered;
      const { openCreate, onRestore, server, dirty: unsaved, now } = latestRef.current;
      // What was typed meanwhile is not lost: it is set aside and offered next.
      const typed: DraftRecord | undefined =
        unsaved && !same(bodyRef.current, record.body)
          ? {
              baseVersion: server?.version ?? null,
              savedAt: now?.() ?? Date.now(),
              body: bodyRef.current,
              ...(openCreate?.current ? { create: openCreate.current } : null),
              kept: true,
            }
          : undefined;
      const next = typed && { at: parkedKey(key, typed.savedAt), record: typed };
      // The form takes the offered text: no write that is still due, or made when the editor is left, puts the typed
      // one over it.
      clearTimeout(timerRef.current);
      timerRef.current = undefined;
      storedEditRef.current = editRef.current;
      waitingRef.current = false;
      recordRef.current = true;
      // Asked for in this order and at once: `onRestore` may mount the editor anew, which reads the store.
      void Promise.all([
        store.put(key, record),
        at === key ? undefined : store.delete(at),
        next && store.put(next.at, next.record),
      ]).catch((error: unknown) => logDraftFailure('write', error));
      setOffers((all) => [...(next ? [next] : []), ...all.filter((o) => o.at !== at)]);
      if (openCreate && record.create) openCreate.current = record.create;
      onRestore(record.body as T);
    },
    discard: () => {
      const offered = offers[0];
      if (!offered) return;
      if (offered.at === key) resume();
      setOffers((all) => all.filter((o) => o !== offered));
      void remove(offered.at);
    },
    clear: ({ offered = false } = {}) => {
      closedRef.current = true;
      if (timerRef.current !== undefined) clearTimeout(timerRef.current);
      timerRef.current = undefined;
      if (!key) return;
      void remove(key, leftAtRef.current);
      void removeParked(key, offered);
    },
    keep: async (saved) => {
      const { dirty: unsaved, now } = latestRef.current;
      if (!store || !key || closedRef.current || !unsaved) return false;
      try {
        const held = await store.get(key);
        // Where the text of this editor is: under its key, or set aside by an editor opened since.
        let mine = held && same(held.body, bodyRef.current) ? { at: key, record: held } : undefined;
        if (!mine) {
          const at = parkedKey(key, wroteRef.current);
          const record = await store.get(at);
          if (record && same(record.body, bodyRef.current)) mine = { at, record };
        }
        if (saved) {
          // A record deleted or rewritten since the editor was left is not brought back.
          if (leftAtRef.current !== undefined && !mine) return false;
          const to = draftKey(latestRef.current.sub, latestRef.current.kind, saved.id);
          await store.put(to, {
            baseVersion: saved.version,
            savedAt: now?.() ?? Date.now(),
            body: saved.body ?? bodyRef.current,
            kept: true,
          });
          const from = mine?.at ?? key;
          if (to !== from) {
            await store.delete(from);
            // A "new" editor opened meanwhile offers this text: saving it there would create it twice.
            for (const told of removed) told(from);
          }
          return true;
        }
        if (leftAtRef.current === undefined) {
          if (held && held.savedAt > wroteRef.current && !same(held.body, bodyRef.current)) return false;
          clearTimeout(timerRef.current);
          return write(true);
        }
        // Gone means deleted on purpose (discarded, saved since, signed out): it stays gone.
        if (!mine) return false;
        await store.put(mine.at, { ...mine.record, savedAt: now?.() ?? Date.now(), kept: true });
        return true;
      } catch (error) {
        logDraftFailure('write', error);
        return false;
      }
    },
  };
}
