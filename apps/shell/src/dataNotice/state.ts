import { useSyncExternalStore } from 'react';
import { createStore, readPref, writePref } from '../prefs/storage';

/** Whether a user has put the notice about the data on learning away: per user, in this browser (AN-070). */
const dataNoticeKey = (userId: string) => `mish.data-notice.${userId}`;

/** Who put it away while this page is open, also when the browser keeps nothing. */
const putAway = createStore<string | null>(() => null);

export function putDataNoticeAway(userId: string): void {
  writePref(dataNoticeKey(userId), '1');
  putAway.set(userId);
}

/** The user has not put the notice away yet; the offer of the tour waits meanwhile. */
export function useDataNoticePending(userId: string | undefined): boolean {
  const away = useSyncExternalStore(putAway.subscribe, putAway.get, () => null);
  return userId !== undefined && away !== userId && readPref(dataNoticeKey(userId)) !== '1';
}
