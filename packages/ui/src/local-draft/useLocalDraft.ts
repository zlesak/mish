import { useEffect, useState } from 'react';
import type { SavedAs } from './decisions';
import { DraftKeeper, draftOwner, NOTHING_SHOWN, type DraftInputs, type DraftShown } from './DraftKeeper';
import { browserStore, isOutdated, type DraftStore } from './store';

export type { SavedAs } from './decisions';
export { WRITE_DEBOUNCE_MS } from './DraftKeeper';

export interface UseLocalDraftOptions<T> extends DraftInputs<T> {
  store?: DraftStore | undefined;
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
   * After a successful save (`saved`), or when the author gives their text up: deletes the record and stops writing for the rest of this editor's life. A save that ends
   * after the editor was left keeps a record written since then: it is a newer editor's (#574). A text on offer stays,
   * unless `offered`: the person confirmed that unsaved changes go, or the entity is gone. Only with `saved` do equal
   * copies of other windows go too.
   */
  clear: (options?: { offered?: boolean; saved?: boolean }) => void;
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

/**
 * The editors' local draft (R57, NAV-007): purges old records at start, offers a newer stored version, and writes the
 * current body at most every five seconds while there are unsaved changes, also while an offer is open. An offered
 * record stays until the person answers, over a reload too; several are offered one after another, the newest first.
 * Storage failures are logged, never thrown. `DraftKeeper` does all that; this connects it to the editor.
 */
export function useLocalDraft<T>(options: UseLocalDraftOptions<T>): LocalDraft {
  const [shown, setShown] = useState<DraftShown>(NOTHING_SHOWN);
  const [keeper] = useState(() => new DraftKeeper<T>({ store: options.store ?? browserStore(), onShow: setShown }));

  // What is returned acts on the draft and the offer of this render.
  const owner = draftOwner(options);
  const { key } = owner;

  useEffect(() => {
    keeper.connect();
    return () => keeper.disconnect();
  }, [keeper]);

  // Leaving the page (a reload, a closed tab) writes what is not stored yet. Already when the browser starts to ask
  // (`beforeunload`) or the tab is hidden: a write begun on `pagehide` alone does not finish on a reload (#715).
  // Listened for anew with another key: editors then write in the order in which they came to their keys.
  useEffect(() => {
    const leaving = () => keeper.leaving();
    const hidden = () => {
      if (document.visibilityState === 'hidden') keeper.leaving();
    };
    window.addEventListener('pagehide', leaving);
    window.addEventListener('beforeunload', leaving);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', leaving);
      window.removeEventListener('beforeunload', leaving);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [keeper, key]);

  useEffect(() => keeper.update(options));

  const [offered] = shown.offers;
  const failed = offered !== undefined && shown.failed?.at === offered.at;
  return {
    offer: offered
      ? {
          savedAt: offered.record.savedAt,
          outdated: isOutdated(offered.record, options.server),
          failed,
          full: failed && shown.failed!.full,
        }
      : null,
    writeNow: (body) => keeper.writeNow(owner, body),
    restore: () => keeper.restore(owner, offered),
    discard: () => keeper.discard(owner, offered),
    clear: ({ offered: all = false, saved = false } = {}) => keeper.clear(owner, all, saved),
    keep: (saved) => keeper.keep(owner, saved),
  };
}
