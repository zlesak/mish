// What is known after a save that failed, and what a form that was left says about it (#584). Pure but for the messages.
import type { warnLeftStore } from '@mish/remote-kit/save';
import { isPictureNotSaved } from './pictureSave';
import type { useSaveToasts } from './useSaveToasts';

/** How far a save got. */
export interface Reached {
  publish: boolean;
  /** The model this save created: it is on the server. */
  created: string | null;
  /** The server took the edit (and raised the version), however its processing ends. */
  accepted: boolean;
  /** How the processing ended, as far as it is known. */
  processing: string | undefined;
  /** The model is on the server as edited: what fails from here on is only its publishing. */
  saved: boolean;
  /** The write itself left the browser; false while only a read before it runs. */
  sent: boolean;
}

/** The form as the save started from it. */
export interface Before {
  /** There was something to save. */
  dirtyForm: boolean;
  /** The model was published already. */
  published: boolean;
}

export type LeftNews = 'publish' | 'nothing' | 'filesFailed' | 'filesUnknown' | 'notSaved' | 'saveUnknown' | 'error';

export function leftNews(reached: Reached, before: Before, error: unknown): LeftNews {
  const { publish, created, accepted, processing, saved } = reached;
  // The model is on the server, or only its publishing was asked for: the message is about publishing.
  if (created !== null || saved || (publish && !before.dirtyForm && !before.published)) return 'publish';
  // Publishing alone of an already published model: there was nothing to save.
  if (publish && !before.dirtyForm) return 'nothing';
  // #584: the edit was taken, so the details are saved; the new files are another matter.
  if (accepted) return processing === 'failed' ? 'filesFailed' : 'filesUnknown';
  // A new model whose processing failed is removed again; while it runs, nothing is known.
  if (processing === 'failed') return 'notSaved';
  if (processing !== undefined) return 'saveUnknown';
  return isPictureNotSaved(error) ? 'notSaved' : 'error';
}

/** Says `news` in a message. */
export function tellLeft(
  news: LeftNews,
  { error, ...failed }: Parameters<typeof warnLeftStore>[0] & { error: unknown },
  toasts: ReturnType<typeof useSaveToasts>,
  texts: Record<'filesFailed' | 'filesUnknown' | 'notSaved' | 'saveUnknown', string>,
) {
  if (news === 'nothing') return;
  if (news === 'publish') toasts.warnPublishLeft(error);
  else if (news === 'error') toasts.warnNotSaved(failed);
  else toasts.toastLeft(texts[news]);
}
