// Keeps the unsaved text of one editor in the browser's storage (R57, NAV-007), without React. `useLocalDraft` tells it
// what the editor has after every render, when the editor is shown and left, and when the page may be about to go.
//
// Writing is `open`, `paused` (while an offer is looked for or restored) or `closed` (the editor saved; for good).
// An edit is counted apart from a stored one, so a write that was refused or failed is made again on leaving.
import {
  isParked,
  isWritten,
  keptAt,
  parkedKey,
  planKeep,
  planSetAside,
  planSpare,
  restoreWrites,
  same,
  textReplaced,
  type Equals,
  type Offered,
  type SavedAs,
  type SpareInput,
  windowKey,
} from './decisions';
import {
  draftKey,
  isStorageFull,
  logDraftFailure,
  purgeDrafts,
  type DraftKind,
  type DraftRecord,
  type DraftStore,
} from './store';

export const WRITE_DEBOUNCE_MS = 5000;

/** What the editor has now; the keeper is told after every render. */
export interface DraftInputs<T> {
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
  debounceMs?: number;
  now?: () => number;
}

/** What the editor shows of the draft: the records on offer, the newest first, and a restore that failed. */
export interface DraftShown {
  offers: readonly Offered[];
  /** Where the offer is that could not be restored, and whether for lack of room. */
  failed?: { at: string; full: boolean };
}

export const NOTHING_SHOWN: DraftShown = { offers: [] };

/** Told of a record that was deleted, or rewritten where it is. */
export type DraftListener = (key: string, record?: DraftRecord) => void;

/** The other editors of this page: one of them may still be offering a record that changed (#584). */
export type DraftPeers = Set<DraftListener>;

const pagePeers: DraftPeers = new Set();

/** This page load. */
export const PAGE = `${Date.now()}-${Math.random()}`;

/** Whose draft a call is about: as the render it comes from had it, which may be older than the latest one. */
export interface DraftOwner {
  sub: string | undefined;
  key: string | undefined;
}

export function draftOwner(inputs: Pick<DraftInputs<unknown>, 'sub' | 'kind' | 'id'>): DraftOwner {
  const { sub, kind, id } = inputs;
  return { sub, key: sub ? draftKey(sub, kind, id) : undefined };
}

export interface DraftKeeperOptions {
  /** Absent where the browser has no storage: then nothing is kept. */
  store: DraftStore | undefined;
  onShow: (shown: DraftShown) => void;
  peers?: DraftPeers;
  page?: string;
}

/** The check for a stored record, made when an editor is shown or turns to another key. */
interface Check {
  key: string | undefined;
  offerEnabled: boolean;
  cancelled: boolean;
}

export class DraftKeeper<T> {
  private readonly store: DraftStore | undefined;
  private readonly onShow: (shown: DraftShown) => void;
  private readonly peers: DraftPeers;
  private readonly page: string;
  private shown = NOTHING_SHOWN;

  /** The latest inputs; absent until the first `update`. */
  private inputs!: DraftInputs<T>;
  /** Whose draft this is now, and over which server version. */
  private owner: DraftOwner & { base?: number | undefined } = { sub: undefined, key: undefined };
  /** Between `update` and `disconnect`. */
  private live = false;
  private check: Check | undefined;
  /** What the last change of the text was made of. */
  private seen: { current: T; dirty: boolean; key: string | undefined } | undefined;

  private writing: 'open' | 'paused' | 'closed' = 'open';
  private due: ReturnType<typeof setTimeout> | undefined;
  /** The text to store: the editor's, or the one a save is about to send. */
  private body: unknown;
  /** The last edit, and the last one a write has stored. */
  private edit = 0;
  private storedEdit = 0;
  /** A record of this editor exists (written, or restored from): it goes when the user reverts every edit (#234). */
  private hasRecord = false;
  /** When this editor last wrote, or else started: a different text stored since then is another tab's. */
  private wroteAt = 0;
  /** The `savedAt` of this editor's own writes: another editor may have parked one of them to offer it. */
  private readonly written = new Set<number>();
  /** Records this editor set aside to be offered: unanswered, so its `clear()` leaves them. */
  private readonly setAside = new Set<string>();
  /** The text the form started from, or last restored: offering it again would go round. */
  private taken: unknown;
  private restoring = false;
  /** An offered record could not be set aside and is where this window writes: nothing is written over it. */
  private held = false;
  /** When the editor was left; undefined while it is open. */
  private leftAt: number | undefined;
  /** What the last save sent, and the server's copy it was sent over. */
  private sent: SpareInput['sent'] | undefined;
  /** A `keep` of a saved text failed: the moved record may be all there is of it, so `clear` leaves it. */
  private unkept = false;

  constructor({ store, onShow, peers = pagePeers, page = PAGE }: DraftKeeperOptions) {
    this.store = store;
    this.onShow = onShow;
    this.peers = peers;
    this.page = page;
  }

  /** The editor is shown. */
  connect() {
    this.leftAt = undefined;
    this.peers.add(this.peerChanged);
  }

  /** The editor is left (Back, a link): what is not stored yet is written. It may be shown again (StrictMode). */
  disconnect() {
    this.cancelCheck();
    this.peers.delete(this.peerChanged);
    // `clear()` has closed the draft after a save, so nothing is written then.
    this.flush(this.owner.key);
    this.leftAt = this.time();
    this.live = false;
    this.seen = undefined;
  }

  /** The editor rendered with these. */
  update(inputs: DraftInputs<T>) {
    const { sub, key } = draftOwner(inputs);
    const offerEnabled = inputs.offerEnabled ?? true;
    if (!this.inputs) {
      this.body = this.taken = inputs.current;
      this.owner = { sub, key, base: inputs.server?.version };
    }
    const recheck = !this.check || this.check.key !== key || this.check.offerEnabled !== offerEnabled;
    if (recheck) this.cancelCheck();
    // Before the new inputs: what is not stored yet belongs to the earlier key and what went with it.
    if (this.live && this.owner.key !== key) this.flush(this.owner.key);
    this.inputs = inputs;
    this.live = true;
    if (recheck) this.startCheck({ key, offerEnabled, cancelled: false });
    this.textChanged(key);
    this.ownerChanged({ sub, key, base: inputs.server?.version });
  }

  /** The page may be about to go: writes what is not stored yet, best effort. */
  leaving() {
    this.flush(this.owner.key);
  }

  /** Before a save is sent (#715): the text it sends is stored at once, not at the next due write. */
  writeNow(owner: DraftOwner, body: unknown) {
    if (!this.inputs) return;
    this.sent = { body, server: this.inputs.server };
    // Now, not only once the save has worked: an editor that stays, or was left, clears nothing (#1080).
    if (owner.key) void this.settle(owner.key, false);
    if (!this.inputs.dirty) return;
    this.body = body;
    this.edit++;
    void this.write(owner.key);
  }

  private slot(key: string) {
    return windowKey(key, this.page);
  }

  private time() {
    return this.inputs?.now?.() ?? Date.now();
  }

  /** The editor's comparison as the latest inputs have it. */
  private get equals() {
    return (this.inputs.equals ?? same) as Equals;
  }

  private show(shown: DraftShown) {
    this.shown = shown;
    this.onShow(shown);
  }

  private showOffers(offers: readonly Offered[]) {
    this.show({ ...this.shown, offers });
  }

  private cancelDue() {
    clearTimeout(this.due);
    this.due = undefined;
  }

  /** A write already due carries the latest text too (every five seconds, not after every key stroke). */
  private schedule(key: string | undefined) {
    this.due ??= setTimeout(() => void this.write(key), this.inputs.debounceMs ?? WRITE_DEBOUNCE_MS);
  }

  private setPaused(paused: boolean) {
    if (this.writing !== 'closed') this.writing = paused ? 'paused' : 'open';
  }

  /** What was typed while writing was paused is due now, not at the next key stroke. */
  private resume(key: string | undefined) {
    if (this.writing !== 'paused') return;
    this.writing = 'open';
    if (this.inputs.dirty) this.schedule(key);
  }

  private async write(key: string | undefined, kept?: true) {
    // This write stands for the due one, which must not come later: the editor may be gone by then.
    this.cancelDue();
    const { store } = this;
    if (!store || !key || this.writing !== 'open') return false;
    const { server, openCreate } = this.inputs;
    const edit = this.edit;
    try {
      this.hasRecord = true;
      this.wroteAt = this.time();
      this.written.add(this.wroteAt);
      await store.put(this.slot(key), {
        baseVersion: server?.version ?? null,
        savedAt: this.wroteAt,
        body: this.body,
        ...(openCreate?.current ? { create: openCreate.current } : null),
        ...(kept ? { kept } : null),
      });
      this.storedEdit = Math.max(this.storedEdit, edit);
      return true;
    } catch (error) {
      logDraftFailure('write', error);
      return false;
    }
  }

  private flush(key: string | undefined) {
    if (this.edit === this.storedEdit) return;
    void this.write(key);
  }

  private textChanged(key: string | undefined) {
    const { current, dirty } = this.inputs;
    const { seen } = this;
    if (seen && Object.is(seen.current, current) && seen.dirty === dirty && seen.key === key) return;
    this.seen = { current, dirty, key };
    this.body = current;
    if (!this.store || !key || this.writing === 'closed') return;
    if (!dirty) {
      // Every edit was reverted: nothing is left to protect, and the record written before would be offered stale next
      // time (NIT-3). A write that is still due is dropped.
      this.cancelDue();
      this.storedEdit = this.edit;
      if (this.hasRecord && this.writing === 'open') {
        this.hasRecord = false;
        void this.remove(this.slot(key));
      }
      return;
    }
    this.edit++;
    this.schedule(key);
  }

  /**
   * A save that left later changes unsaved: the text now starts from the stored version, under a new entity's own key.
   * An offer of an older text of this entity stays; one made for "new" waits for the next new one.
   */
  private ownerChanged(now: { sub: string | undefined; key: string | undefined; base: number | undefined }) {
    const before = this.owner;
    this.owner = now;
    // What was on offer belongs to the earlier key.
    if (before.key !== now.key) this.showOffers([]);
    // Another user's records are theirs: nothing of the earlier one is deleted or written.
    if (!this.store || !before.key || before.sub !== now.sub) return;
    if (before.key === now.key && before.base === now.base) return;
    if (before.key !== now.key) {
      // Only the record of "new" moves.
      if (before.key !== draftKey(now.sub, this.inputs.kind)) return;
      void this.remove(this.slot(before.key));
      void this.removeParked(before.key);
    }
    this.setPaused(false);
    if (this.inputs.dirty) void this.write(now.key);
  }

  private cancelCheck() {
    if (this.check) this.check.cancelled = true;
    this.check = undefined;
  }

  private startCheck(check: Check) {
    this.check = check;
    const { store } = this;
    if (!store || !check.key || !this.inputs.sub) return;
    this.setPaused(check.offerEnabled);
    void this.lookForOffers(store, check, check.key);
  }

  /** Purges old records, sets the records to offer aside, then lists what waits for an answer. */
  private async lookForOffers(store: DraftStore, check: Check, key: string) {
    const now = this.time();
    this.wroteAt ||= now;
    await purgeDrafts(store, { now });
    // Records that could not be set aside: offered where they are.
    const held: Offered[] = [];
    try {
      const written = check.offerEnabled ? (await store.keys()).filter((at) => isWritten(key, at)) : [];
      for (const from of written) {
        if (check.cancelled) return;
        await this.parkStored(store, check, { key, from }, held);
      }
    } catch (error) {
      logDraftFailure('read', error);
    }
    if (check.cancelled) return;
    try {
      const found = await this.listParked(store, key, held);
      if (check.cancelled) return;
      this.showOffers(found.sort((a, b) => b.record.savedAt - a.record.savedAt));
    } catch (error) {
      logDraftFailure('read', error);
    }
    if (check.cancelled) return;
    this.held = held.some((o) => o.at === this.slot(key));
    if (!this.held) this.resume(key);
  }

  /**
   * Sets a written record aside, read again with the write: its window may have written in between. Under the first time
   * from the record's own on where no other text is parked.
   */
  private async parkStored(store: DraftStore, check: Check, at: { key: string; from: string }, held: Offered[]) {
    const { key, from } = at;
    let holds: Offered | undefined;
    try {
      let time = (await store.get(from))?.savedAt;
      if (check.cancelled) return;
      while (time !== undefined) {
        const under: number = time;
        time = undefined;
        await store.change([from, parkedKey(key, under)], ([record, there]) => {
          const { server, start } = this.inputs;
          const plan = planSetAside({ key, from, time: under, record, there, server, start, equals: this.equals });
          time = plan.again;
          holds = plan.held;
          return plan.writes;
        });
      }
    } catch (error) {
      logDraftFailure('read', error);
      if (holds) held.push(holds);
    }
  }

  private async listParked(store: DraftStore, key: string, held: Offered[]) {
    const found = [...held];
    for (const [at, record] of await store.entries()) {
      if (!isParked(key, at)) continue;
      if (this.equals(record.body, this.inputs.start)) await store.delete(at);
      // Not the text the form has just been given, nor one that "Obnovit" replaced on this page.
      else if (record.shelvedOn !== this.page && !this.equals(record.body, this.taken)) found.push({ at, record });
    }
    return found;
  }

  /** A save that was still running when this editor opened has worked: its text is no longer on offer. */
  private readonly peerChanged: DraftListener = (at, record) => {
    const { key } = this.owner;
    if (key && at === this.slot(key) && !record) this.resume(key);
    const { offers } = this.shown;
    this.showOffers(record ? offers.map((o) => (o.at === at ? { at, record } : o)) : offers.filter((o) => o.at !== at));
  };

  private tell(key: string, record?: DraftRecord) {
    for (const told of this.peers) told(key, record);
  }

  private async remove(at: string, notAfter?: number) {
    const { store } = this;
    if (!store) return;
    try {
      let newer = false;
      if (notAfter === undefined) await store.delete(at);
      else {
        await store.change([at], ([record]) => {
          newer = (record?.savedAt ?? 0) > notAfter;
          if (!newer) return [[at, undefined]];
          return same(record!.body, this.body) ? [] : [keptAt(at, record!)];
        });
      }
      if (!newer) this.tell(at);
    } catch (error) {
      logDraftFailure('delete', error);
    }
  }

  /** Removes this editor's own texts that are set aside to be offered. */
  private async removeParked(of: string) {
    const { store } = this;
    if (!store) return;
    try {
      for (const at of await store.keys()) {
        if (!isParked(of, at)) continue;
        const own = this.written.has(Number(at.slice(of.length + 1))) && !this.setAside.has(at);
        if (own) await this.remove(at);
      }
    } catch (error) {
      logDraftFailure('delete', error);
    }
  }

  /** The copies that are not where this window writes: see `planSpare`; `saved` when the save has worked. */
  private async settle(key: string, saved: boolean) {
    const { store, sent } = this;
    if (!store || !sent) return;
    const { equals } = this;
    try {
      for (const at of await store.keys()) {
        const written = isWritten(key, at);
        if (at === this.slot(key) || !(written || isParked(key, at))) continue;
        let gone = false;
        await store.change([at], ([record]) => {
          const writes = planSpare({ at, record, written, sent, saved, equals });
          gone = writes.some(([, next]) => !next);
          return writes;
        });
        if (gone) this.tell(at);
      }
    } catch (error) {
      logDraftFailure('delete', error);
    }
  }

  /** The content was replaced, or the item is gone: every copy of it goes, whoever wrote it. */
  private async removeAll(key: string) {
    try {
      for (const at of (await this.store?.keys()) ?? []) {
        if (at === key || at.startsWith(`${key}~`)) await this.remove(at, isWritten(key, at) ? this.leftAt : undefined);
      }
    } catch (error) {
      logDraftFailure('delete', error);
    }
  }

  /** Removes the moved record if this editor wrote it; one of another tab stays. */
  private async removeMoved(key: string) {
    const at = this.slot(key);
    try {
      await this.store?.change([at], ([record]) =>
        record && this.written.has(record.savedAt) ? [[at, undefined]] : [],
      );
      await this.removeParked(key);
    } catch (error) {
      logDraftFailure('delete', error);
    }
  }

  /** "Obnovit": gives the editor the offered text. */
  restore(owner: DraftOwner, offered: Offered | undefined) {
    const { store } = this;
    const { key } = owner;
    if (!offered || !store || !key || this.restoring) return;
    const { at, record } = offered;
    const { openCreate, onRestore, server, start, dirty } = this.inputs;
    // As they are now, for the whole of it.
    const { equals } = this;
    const time = this.time();
    const { next, shelved } = textReplaced({
      key,
      record,
      body: this.body,
      taken: this.taken,
      start,
      equals,
      unsaved: dirty,
      server,
      openCreate,
      time,
      page: this.page,
    });
    const slot = this.slot(key);
    const overHeld = this.held && at !== slot;
    const give = () => {
      this.storedEdit = this.edit;
      this.setPaused(false);
      this.held = false;
      this.taken = record.body;
      this.showOffers([...(next && !shelved ? [next] : []), ...this.shown.offers.filter((o) => o.at !== at)]);
      if (openCreate && record.create) openCreate.current = record.create;
      onRestore(record.body as T);
    };
    // No write until the form holds the offered text.
    this.restoring = true;
    this.setPaused(true);
    this.cancelDue();
    // In one transaction: the offered text replaces the typed one only once that one is stored beside it.
    void store
      .change([slot], ([there]) => {
        // A record that could not be set aside, or a text another tab has written meanwhile: not written over.
        const other = there && (overHeld || this.writtenElsewhere(there, equals, record)) ? there : undefined;
        return restoreWrites({ key, slot, offered, next, time, other });
      })
      .then(
        () => {
          this.written.add(time);
          this.hasRecord = true;
          if (next) this.setAside.add(next.at);
          give();
        },
        (error: unknown) => {
          logDraftFailure('write', error);
          // Nothing that was typed would be lost: the form takes the text, though it is not stored anew.
          if (!next && !overHeld) return give();
          this.show({ ...this.shown, failed: { at, full: isStorageFull(error) } });
          if (!this.held) this.resume(key);
        },
      )
      .finally(() => (this.restoring = false));
  }

  /** Neither this editor's own text, nor the one being restored or given before. */
  private writtenElsewhere(there: DraftRecord, equals: Equals, restored: DraftRecord) {
    return this.isForeign(there) && ![restored.body, this.taken].some((body) => equals(there.body, body));
  }

  /** Another editor's text, which this one must not write over. */
  private readonly isForeign = (record: DraftRecord) =>
    !this.written.has(record.savedAt) && !same(record.body, this.body);

  /** "Zahodit". */
  discard(owner: DraftOwner, offered: Offered | undefined) {
    if (!offered) return;
    if (owner.key && offered.at === this.slot(owner.key)) {
      this.held = false;
      this.resume(owner.key);
    }
    this.showOffers(this.shown.offers.filter((o) => o !== offered));
    void this.remove(offered.at);
  }

  /** After a save, or when the person gives their text up; see `LocalDraft.clear`. */
  clear(owner: DraftOwner, offered: boolean, saved = false) {
    this.writing = 'closed';
    this.cancelDue();
    const { key } = owner;
    if (!key) return;
    void this.remove(this.slot(key), this.leftAt);
    void this.removeParked(key);
    // Without a save that worked (the person leaves unsaved work) only this window's own goes.
    if (offered) void this.removeAll(key);
    else if (saved) void this.settle(key, true);
    const moved = this.latestKey(owner)!;
    if (moved !== key && !this.unkept) void this.removeMoved(moved);
  }

  /** A save that moved the text to its new item (#1050) may end with a call of a render before the move. */
  private latestKey({ sub, key }: DraftOwner) {
    return (this.owner.sub === sub && this.owner.key) || key;
  }

  /** Before a message that the author's text stays; see `LocalDraft.keep`. */
  async keep(owner: DraftOwner, saved?: SavedAs) {
    const { dirty } = this.inputs;
    const { key } = owner;
    const left = this.leftAt !== undefined;
    // An open editor goes on as its render has it; one that was left has its text where the latest one put it.
    const own = left ? this.latestKey(owner) : key;
    const { store } = this;
    if (!store || !key || !own || this.writing === 'closed' || !dirty) return false;
    try {
      if (!saved && !left) {
        const held = await store.get(this.slot(key));
        if (held && held.savedAt > this.wroteAt && !same(held.body, this.body)) return false;
        return this.write(key, true);
      }
      return await this.moveKept(store, own, saved);
    } catch (error) {
      if (saved) this.unkept = true;
      logDraftFailure('write', error);
      return false;
    }
  }

  private async moveKept(store: DraftStore, key: string, saved: SavedAs | undefined) {
    // As the editor was when `keep` was called.
    const left = this.leftAt !== undefined;
    const now = this.inputs.now ?? Date.now;
    const base = saved ? draftKey(this.inputs.sub, this.inputs.kind, saved.id) : key;
    const own = this.slot(key);
    const to = this.slot(base);
    const aside = parkedKey(key, this.wroteAt);
    let stored: ReturnType<typeof planKeep>['stored'];
    await store.change([own, aside, to], (records) => {
      const { isForeign } = this;
      const plan = planKeep({ own, aside, to, base, records, body: this.body, left, saved, now, isForeign });
      stored = plan.stored;
      return plan.writes;
    });
    if (!stored) return false;
    // A "new" editor opened meanwhile offers the old text: saving it there would create it twice.
    const { from, at, record } = stored;
    if (from !== at) this.tell(from);
    else this.tell(at, record);
    return true;
  }
}
