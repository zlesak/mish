import { useCallback, useEffect, useRef, useState } from 'react';
import {
  browserStore,
  draftKey,
  isOutdated,
  isStorageFull,
  logDraftFailure,
  purgeDrafts,
  shouldOffer,
  type DraftKind,
  type DraftRecord,
  type DraftStore,
  type DraftWrite,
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
  /** "Obnovit" could not store what the form holds, so nothing changed. */
  failed: boolean;
  /** It failed because the browser's storage has no room left. */
  full: boolean;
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

/** This page load. */
const PAGE = `${Date.now()}-${Math.random()}`;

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

/**
 * Told the key of every record that was deleted, or rewritten where it is: another editor may still be offering it
 * (#584).
 */
const changed = new Set<(key: string, record?: DraftRecord) => void>();

/**
 * A newer text that a late save leaves in place: offered although the server has changed since it was written, which
 * nothing else would do, as its editor has nothing new to write.
 */
const keptAt = (key: string, record: DraftRecord): DraftWrite => [key, { ...record, kept: true }];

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
  /** Where the offer is that could not be restored, and whether for lack of room. */
  const [failed, setFailed] = useState<{ at: string; full: boolean }>();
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
  /** Records this editor set aside to be offered: unanswered, so its `clear()` leaves them. */
  const setAsideRef = useRef(new Set<string>());
  /** The text the form started from, or last restored: offering it again would go round. */
  const takenRef = useRef(current);
  const restoringRef = useRef(false);
  /** The offered record could not be set aside and is still under `key`: nothing is written over it. */
  const heldRef = useRef(false);

  const write = useCallback(
    async (kept?: true) => {
      // This write stands for the due one, which must not come later: the editor may be gone by then.
      clearTimeout(timerRef.current);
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
        const seen = offerEnabled ? await store.get(key) : undefined;
        if (cancelled) return;
        if (seen) {
          // Read again with the write: another tab may have written in between. Set aside under the first time from the
          // record's own on where no other text is parked.
          for (let time = seen.savedAt, taken = true; taken;) {
            await store.change([key, parkedKey(key, time)], ([record, there]) => {
              const { server, start, equals = same } = latestRef.current;
              taken = false;
              if (!record) return [];
              const sameAsStart = equals(record.body as T, start);
              // The server already holds this text; left here, it would be offered as unsaved after a later change.
              if (sameAsStart) return [[key, undefined]];
              if (!shouldOffer({ record, ...(server ? { server } : {}), sameAsStart })) return [];
              const occupied = there !== undefined && !equals(there.body as T, record.body as T);
              // Also when written since it was read: the parked key of that time is yet to be read.
              if (occupied || record.savedAt > time) {
                taken = true;
                time = occupied ? time + 1 : record.savedAt;
                return [];
              }
              held = { at: key, record };
              return [
                [parkedKey(key, time), { ...record, savedAt: time, kept: true }],
                [key, undefined],
              ];
            });
          }
          held = undefined;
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
          // Not the text the form has just been given, nor one that "Obnovit" replaced on this page.
          else if (record.shelvedOn !== PAGE && !equals(record.body as T, takenRef.current)) found.push({ at, record });
        }
        if (cancelled) return;
        setOffers(found.sort((a, b) => b.record.savedAt - a.record.savedAt));
      } catch (error) {
        logDraftFailure('read', error);
      }
      if (cancelled) return;
      heldRef.current = held !== undefined;
      if (!held) resume();
    })();
    return () => {
      cancelled = true;
    };
  }, [store, key, sub, offerEnabled, resume]);

  // A save that was still running when this editor opened has worked: its text is no longer on offer.
  useEffect(() => {
    const told = (at: string, record?: DraftRecord) => {
      if (at === key && !record) resume();
      setOffers((all) =>
        record ? all.map((o) => (o.at === at ? { at, record } : o)) : all.filter((o) => o.at !== at),
      );
    };
    changed.add(told);
    return () => void changed.delete(told);
  }, [key, resume]);

  const remove = useCallback(
    async (at: string, notAfter?: number) => {
      if (!store) return;
      try {
        let newer = false;
        if (notAfter === undefined) await store.delete(at);
        else {
          await store.change([at], ([record]) => {
            newer = (record?.savedAt ?? 0) > notAfter;
            if (!newer) return [[at, undefined]];
            return same(record!.body, bodyRef.current) ? [] : [keptAt(at, record!)];
          });
        }
        if (!newer) for (const told of changed) told(at);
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
          if (!at.startsWith(`${of}~`)) continue;
          const own = writtenRef.current.has(Number(at.slice(of.length + 1))) && !setAsideRef.current.has(at);
          if (all || own) await remove(at);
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
    // What was on offer belongs to the earlier key.
    if (before.key !== key) setOffers([]);
    // Another user's records are theirs: nothing of the earlier one is deleted or written.
    if (!store || !before.key || before.sub !== sub || (before.key === key && before.base === base)) return;
    if (before.key !== key) {
      // Only the record of "new" moves.
      if (before.key !== draftKey(sub, kind)) return;
      void store.delete(before.key);
      void removeParked(before.key);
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

  // A save that moved the text to its new item (#1050) may end with the `keep` or `clear` of a render before the move.
  const latestKey = () => (storedRef.current.sub === sub && storedRef.current.key) || key;
  /** The last `keep` of a saved text failed: the moved record may be all there is of it, so `clear` leaves it. */
  const unkeptRef = useRef(false);

  /** Removes the moved record if this editor wrote it; one of another tab stays. */
  const removeMoved = async (at: string) => {
    try {
      await store?.change([at], ([record]) =>
        record && writtenRef.current.has(record.savedAt) ? [[at, undefined]] : [],
      );
      await removeParked(at);
    } catch (error) {
      logDraftFailure('delete', error);
    }
  };

  /** Another editor's text, which this one must not write over. */
  const isForeign = (held: DraftRecord) => !writtenRef.current.has(held.savedAt) && !same(held.body, bodyRef.current);

  return {
    writeNow: (body) => {
      if (!latestRef.current.dirty) return;
      bodyRef.current = body as T;
      editRef.current++;
      clearTimeout(timerRef.current);
      void write();
    },
    offer: offers[0]
      ? {
          savedAt: offers[0].record.savedAt,
          outdated: isOutdated(offers[0].record, options.server),
          failed: failed?.at === offers[0].at,
          full: failed?.at === offers[0].at && failed.full,
        }
      : null,
    restore: () => {
      const offered = offers[0];
      if (!offered || !store || !key || restoringRef.current) return;
      const { at, record } = offered;
      const { openCreate, onRestore, server, start, equals = same, dirty: unsaved, now } = latestRef.current;
      const body = bodyRef.current;
      const time = now?.() ?? Date.now();
      // The text the form holds is not lost: it is set aside. One that was only restored, and not edited, is not offered
      // again on this page.
      const replaced = unsaved && !equals(body, record.body as T) && !equals(body, start);
      const shelved = replaced && equals(body, takenRef.current);
      // A time of its own, before the restored one: that record is set aside under its time by the next editor.
      const typedAt = time - 1;
      const next = replaced
        ? {
            at: parkedKey(key, typedAt),
            record: {
              baseVersion: server?.version ?? null,
              savedAt: typedAt,
              body,
              ...(openCreate?.current ? { create: openCreate.current } : null),
              kept: true as const,
              ...(shelved ? { shelvedOn: PAGE } : null),
            },
          }
        : undefined;
      const overHeld = heldRef.current && at !== key;
      const give = () => {
        storedEditRef.current = editRef.current;
        waitingRef.current = false;
        heldRef.current = false;
        takenRef.current = record.body as T;
        setOffers((all) => [...(next && !shelved ? [next] : []), ...all.filter((o) => o.at !== at)]);
        if (openCreate && record.create) openCreate.current = record.create;
        onRestore(record.body as T);
      };
      // No write until the form holds the offered text.
      restoringRef.current = true;
      waitingRef.current = true;
      clearTimeout(timerRef.current);
      timerRef.current = undefined;
      // In one transaction: the offered text replaces the typed one only once that one is stored beside it.
      void store
        .change([key], ([held]) => {
          // A record that could not be set aside, or a text another tab has written meanwhile: not written over.
          const other =
            held &&
            (overHeld ||
              (isForeign(held) && ![record.body as T, takenRef.current].some((b) => equals(held.body as T, b))));
          return [
            [at, undefined],
            ...(other ? [keptAt(parkedKey(key, held.savedAt), held)] : []),
            ...(next ? [[next.at, next.record] satisfies DraftWrite] : []),
            [key, { ...record, savedAt: time }],
          ];
        })
        .then(
          () => {
            writtenRef.current.add(time);
            recordRef.current = true;
            if (next) setAsideRef.current.add(next.at);
            give();
          },
          (error: unknown) => {
            logDraftFailure('write', error);
            // Nothing that was typed would be lost: the form takes the text, though it is not stored anew.
            if (!next && !overHeld) return give();
            setFailed({ at, full: isStorageFull(error) });
            if (!heldRef.current) resume();
          },
        )
        .finally(() => (restoringRef.current = false));
    },
    discard: () => {
      const offered = offers[0];
      if (!offered) return;
      if (offered.at === key) {
        heldRef.current = false;
        resume();
      }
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
      const moved = latestKey()!;
      if (moved !== key && !unkeptRef.current) void removeMoved(moved);
    },
    keep: async (saved) => {
      const { dirty: unsaved, now } = latestRef.current;
      // An open editor goes on as its render has it; one that was left has its text where the latest one put it.
      const own = leftAtRef.current === undefined ? key : latestKey();
      if (saved) unkeptRef.current = true;
      if (!store || !key || !own || closedRef.current || !unsaved) return false;
      try {
        const left = leftAtRef.current !== undefined;
        if (!saved && !left) {
          const held = await store.get(key);
          if (held && held.savedAt > wroteRef.current && !same(held.body, bodyRef.current)) return false;
          clearTimeout(timerRef.current);
          return write(true);
        }
        const to = saved ? draftKey(latestRef.current.sub, latestRef.current.kind, saved.id) : own;
        const aside = parkedKey(own, wroteRef.current);
        let stored: { from: string; at: string; record: DraftRecord } | undefined;
        await store.change([own, aside, to], ([held, parked, there]) => {
          // Where the text of this editor is: under its key, or set aside by an editor opened since.
          const mine =
            held && same(held.body, bodyRef.current)
              ? { at: own, record: held }
              : parked && same(parked.body, bodyRef.current)
                ? { at: aside, record: parked }
                : undefined;
          // Gone means deleted on purpose (discarded, saved since, signed out): it stays gone. An open editor's save
          // may have been sent before a new item got its id: its text is under that key by now.
          if (!mine && (left || !saved)) return [];
          const savedAt = now?.() ?? Date.now();
          if (!saved) {
            stored = { from: mine!.at, at: mine!.at, record: { ...mine!.record, savedAt, kept: true } };
            return [[stored.at, stored.record]];
          }
          const record = {
            baseVersion: saved.version,
            savedAt,
            body: saved.body ?? bodyRef.current,
            kept: true,
          } as const;
          // In place of a set-aside copy of this entity; under its key unless another editor's text is there.
          const at =
            mine && mine.at !== own && to === own
              ? mine.at
              : there && isForeign(there) && !same(there.body, record.body)
                ? parkedKey(to, savedAt)
                : to;
          stored = { from: mine?.at ?? at, at, record };
          // Another editor's text stays under the entity's key.
          const other = at !== to && there && !same(there.body, record.body) && !same(there.body, bodyRef.current);
          return [
            [at, record],
            ...(mine && mine.at !== at ? [[mine.at, undefined] satisfies DraftWrite] : []),
            ...(other ? [keptAt(to, there)] : []),
          ];
        });
        if (!stored) return false;
        unkeptRef.current = false;
        // A "new" editor opened meanwhile offers the old text: saving it there would create it twice.
        const { from, at, record } = stored;
        if (from !== at) for (const told of changed) told(from);
        else for (const told of changed) told(at, record);
        return true;
      } catch (error) {
        logDraftFailure('write', error);
        return false;
      }
    },
  };
}
