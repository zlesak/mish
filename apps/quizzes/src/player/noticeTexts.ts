// The texts of the notices about a running attempt and of its state of saving, as plain functions of the state.
import type { TFunction } from '@mish/i18n';
import { isSignedOut } from './problem';
import type { SaveStatus } from './saves';

// check:i18n reads the namespace of a literal key from the key itself in a file without `useTranslation`.
type Translate = TFunction<'quiz-player'>;

/**
 * Answers of another window are shown (#716). 'gaveWay': a change not sent from here is gone with them; 'held' and
 * 'replaced' (the same two, after a press): the quiz waits to be handed in.
 */
export type Stale = false | 'loaded' | 'gaveWay' | 'held' | 'replaced';

export function saveText(t: Translate, status: SaveStatus | null): string {
  switch (status) {
    case 'saving':
      return t('quiz-player:player.save.saving');
    case 'saved':
      return t('quiz-player:player.save.saved');
    case 'draft':
      return t('quiz-player:player.save.draft');
    case 'retrying':
      return t('quiz-player:player.save.retrying');
    case 'failed':
      return t('quiz-player:player.save.failed');
    default:
      return '';
  }
}

export function staleText(t: Translate, stale: Exclude<Stale, false>): string {
  switch (stale) {
    case 'loaded':
      return t('quiz-player:player.stale.text');
    case 'gaveWay':
      return t('quiz-player:player.stale.gaveWay');
    case 'held':
      return t('quiz-player:player.stale.held');
    case 'replaced':
      return t('quiz-player:player.stale.replaced');
  }
}

/** Saves wait for the connection, or (`putOff`) for the sign-in. `kept`: the browser holds the answers too. */
export function offlineTexts(
  t: Translate,
  state: { putOff: boolean; kept: boolean; timed: boolean; sending: boolean; pending: number },
) {
  const { putOff, kept, timed, sending, pending } = state;
  const signedOut = () => (kept ? t('quiz-player:player.signedOut.kept') : t('quiz-player:player.signedOut.text'));
  const offline = () => (kept ? t('quiz-player:player.offline.kept') : t('quiz-player:player.offline.text'));
  return {
    title: putOff ? t('quiz-player:player.signedOut.title') : t('quiz-player:player.offline.title'),
    text: putOff ? signedOut() : offline(),
    late: putOff && timed && !sending ? `${t('quiz-player:player.signedOut.late')} ` : null,
    pending: t('quiz-player:player.offline.pending', { count: pending }),
  };
}

export interface SubmitErrorState {
  error: unknown;
  /** The server may hold the submission (submission.ts). */
  unsure: boolean;
  /** The next try is on its way or waits. */
  sending: boolean;
  putOff: boolean;
  signedIn: boolean;
  timed: boolean;
}

export function submitErrorTitle(t: Translate, { error, unsure, sending, putOff }: SubmitErrorState): string {
  if (unsure) return t('quiz-player:player.left.submitUnknown');
  if (sending && putOff) return t('quiz-player:player.signedOut.title');
  if (!sending && isSignedOut(error)) return t('quiz-player:player.submit.signedOutTitle');
  return t('quiz-player:player.submit.failedTitle');
}

export function submitErrorText(t: Translate, problemText: (error: unknown) => string, state: SubmitErrorState) {
  const { error, unsure, sending, putOff, signedIn, timed } = state;
  if (sending) {
    if (!putOff) return t('quiz-player:player.submit.retrying');
    return `${t('quiz-player:player.signedOut.submit')}${timed ? ` ${t('quiz-player:player.signedOut.late')}` : ''}`;
  }
  if (!unsure && isSignedOut(error))
    return signedIn ? t('quiz-player:player.submit.signedInAgainText') : t('quiz-player:player.submit.signedOutText');
  const failed = unsure ? t('quiz-player:player.submit.unknownText') : t('quiz-player:player.submit.failedText');
  // Signed in again, the session did not end any more.
  return `${failed}${signedIn && isSignedOut(error) ? '' : ` ${problemText(error)}`}`;
}
