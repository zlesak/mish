// What the saving of chapters, models and quizzes does alike (#884): one save of a form at a time, and the messages of a
// save that ends after the form was left. The workflows, their texts and what is kept in the browser stay with the forms.
import { useState } from 'react';
import { isApiError, isUnanswered } from '@mish/api-client';
import { showToast } from '@mish/ui/toast';
import type { SaveFailure } from './storeItem';

/** One save of a form at a time: while `run`'s `save` is on its way, another press does nothing. */
export function useSaveRun() {
  // A ref-like value, known at once: the state of the form follows only with the next render.
  const [saveRun] = useState(() => {
    let running = false;
    return {
      isRunning: () => running,
      run: async (save: () => Promise<void>): Promise<void> => {
        if (running) return;
        running = true;
        try {
          await save();
        } finally {
          running = false;
        }
      },
    };
  });
  return saveRun;
}

/** Something did not end well and the form was left: nothing on screen shows it any more (#574, #584). */
export const warnLeft = (title: string, description: string) => showToast({ tone: 'warning', title, description });

export interface LeftSaveTexts {
  notSaved: string;
  /** No answer: it may be saved all the same. */
  saveUnknown: string;
  /** Someone else changed it meanwhile. */
  saveConflict: string;
}

/** The warning of a save that failed after its form was left; `sent` = the write itself left the browser. */
export function warnLeftSave(error: unknown, sent: boolean, texts: LeftSaveTexts, description: string) {
  const title = !sent
    ? texts.notSaved
    : isUnanswered(error)
      ? texts.saveUnknown
      : isApiError(error) && error.code === 'VERSION_CONFLICT'
        ? texts.saveConflict
        : texts.notSaved;
  warnLeft(title, description);
}

/**
 * The warning of a failed `storeItem` after its form was left. It says no more than `failure` knows: "not saved" only
 * when nothing was sent or the server said no.
 */
export function warnLeftStore(
  { failure: { known }, sent }: { failure: SaveFailure; sent: boolean },
  texts: LeftSaveTexts,
  description: string,
) {
  const title =
    known === 'unknown' || known === 'otherUser'
      ? texts.saveUnknown
      : known === 'conflict' && sent
        ? texts.saveConflict
        : texts.notSaved;
  warnLeft(title, description);
}

/** The message of a save that succeeded; only one that ends after the form was left names what was saved (#574). */
export const toastSaved = (title: string, isOpen: boolean, description: string) =>
  showToast({ tone: 'success', title, ...(isOpen ? null : { description }) });
