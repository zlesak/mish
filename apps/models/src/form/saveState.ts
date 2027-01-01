// The state of the form's save (#553): what is on its way, how the last write ended, and what the dialogs, the notices
// and the keyboard are told about it. Pure, so it is tested without React; useModelSave holds the workflow.
import { type SavedBy } from '@mish/api-client';
import type { Operation } from '@mish/api-client/operations';
import type { PendingImpact } from './ImpactDialog';

/** The button of the save bar that started a save: the draft one, or the main one ("Publikovat"). */
export type SaveButton = 'draft' | 'main';

export type Saving = { publish: boolean; operation?: Operation };

export interface SaveState {
  saving: Saving | null;
  /**
   * The button whose press waits for the server before anything is saved (the question about the impact of the new
   * files, a read of the model). Not a part of `saving`: the save it leads to starts while it is still set.
   */
  checking: SaveButton | false;
  /** Why the last press saved nothing, or did not save everything. */
  error: unknown;
  /** The edit was taken, but the new files could not be processed. */
  filesFailed: boolean;
  /** #563: files were sent and how their processing ended is not known, so the next save sends them again. */
  filesUnknown: boolean;
  /**
   * The model is saved and only publishing it failed (#525), with the error when it happened on this page. `edited`:
   * the same press stored the author's changes before its publish failed. It stays beside a later `error`.
   */
  publishError: { error?: unknown; edited?: boolean } | null;
  /** #563: a publish of the author's `version` that had no answer; `known` = the model could be read after it. */
  unanswered: { version: number; known: boolean } | null;
  /** The dialog of warnings before a publish is open. */
  askPublish: boolean;
  /** Someone else changed the model: `saved` = after this save's edit. */
  conflict: { saved: boolean; by?: SavedBy } | null;
  impact: PendingImpact | null;
  /** A button to focus. A new object for each time, so the same button is focused again. */
  returnTo: { button: SaveButton } | null;
  /** The form started from the version just read, and says so until a save. */
  loadedNotice: boolean;
  /** "Načíst aktuální verzi": on its way, and the last failure (a new object for each, #638). */
  reload: { pending: boolean; failure: { error: unknown } | null };
}

export type SaveAction =
  /** A save button pressed. */
  | { type: 'pressed' }
  /** The question about the impact of new files is asked: what an earlier save failed with is no longer said. */
  | { type: 'previewStarted'; button: SaveButton }
  | { type: 'readStarted'; button: SaveButton }
  | { type: 'checkEnded' }
  | { type: 'saveStarted'; publish: boolean }
  | { type: 'progressed'; publish: boolean; operation: Operation }
  | { type: 'saveStopped' }
  | { type: 'saveFailed'; error: unknown }
  | { type: 'filesFailed'; failed: boolean }
  | { type: 'filesUnknown'; unknown: boolean }
  /** The server was found to hold the files of a save whose end was not known. */
  | { type: 'filesSettled' }
  | { type: 'publishFailed'; failure: NonNullable<SaveState['publishError']> }
  | { type: 'publishUnanswered'; version: number; known: boolean }
  /** An earlier publish without an answer was looked up. */
  | { type: 'publishLookedUp' }
  /** A publish that was said to have failed turns out to be stored. */
  | { type: 'publishStored' }
  | { type: 'publishAsked'; open: boolean }
  | { type: 'conflictMet'; saved: boolean; by?: SavedBy }
  | { type: 'conflictDismissed'; button: SaveButton }
  | { type: 'impactAsked'; impact: PendingImpact }
  | { type: 'impactDismissed'; button: SaveButton }
  | { type: 'focusAsked'; button: SaveButton }
  | { type: 'reloadStarted' }
  /** Without `error`: the current version was read. */
  | { type: 'reloadEnded'; error: unknown };

export const startSaveState = (reloaded: boolean): SaveState => ({
  saving: null,
  checking: false,
  error: null,
  filesFailed: false,
  filesUnknown: false,
  publishError: null,
  unanswered: null,
  askPublish: false,
  conflict: null,
  impact: null,
  returnTo: null,
  loadedNotice: reloaded,
  reload: { pending: false, failure: null },
});

/** The same state when nothing changes, so that an action without an effect renders nothing. */
const patch = (state: SaveState, change: Partial<SaveState>): SaveState =>
  Object.entries(change).every(([key, value]) => Object.is(state[key as keyof SaveState], value))
    ? state
    : { ...state, ...change };

export function saveStateReducer(state: SaveState, action: SaveAction): SaveState {
  switch (action.type) {
    case 'pressed':
      return patch(state, { askPublish: false });
    case 'previewStarted':
      return patch(state, { error: null, checking: action.button });
    case 'readStarted':
      return patch(state, { checking: action.button });
    case 'checkEnded':
      return patch(state, { checking: false });
    case 'saveStarted':
      // What was said before this save, and about reading the current version, does not hold after it.
      return patch(state, {
        saving: { publish: action.publish },
        askPublish: false,
        impact: null,
        error: null,
        filesFailed: false,
        publishError: null,
        loadedNotice: false,
        reload: state.reload.failure ? { ...state.reload, failure: null } : state.reload,
      });
    case 'progressed':
      return patch(state, { saving: { publish: action.publish, operation: action.operation } });
    case 'saveStopped':
      return patch(state, { saving: null });
    case 'saveFailed':
      return patch(state, { error: action.error });
    case 'filesFailed':
      return patch(state, { filesFailed: action.failed });
    case 'filesUnknown':
      return patch(state, { filesUnknown: action.unknown });
    case 'filesSettled':
      return patch(state, { filesUnknown: false, error: null });
    case 'publishFailed':
      return patch(state, { publishError: action.failure });
    case 'publishUnanswered':
      return patch(state, { unanswered: { version: action.version, known: action.known } });
    case 'publishLookedUp':
      return patch(state, { unanswered: null });
    case 'publishStored':
      return patch(state, { unanswered: null, publishError: null });
    case 'publishAsked':
      return patch(state, { askPublish: action.open });
    case 'conflictMet':
      return patch(state, { conflict: { saved: action.saved, ...(action.by ? { by: action.by } : {}) } });
    case 'conflictDismissed':
      return patch(state, { conflict: null, returnTo: { button: action.button } });
    case 'impactAsked':
      return patch(state, { impact: action.impact });
    case 'impactDismissed':
      return patch(state, { impact: null, returnTo: { button: action.button } });
    case 'focusAsked':
      return patch(state, { returnTo: { button: action.button } });
    case 'reloadStarted':
      return patch(state, { conflict: null, reload: { ...state.reload, pending: true } });
    case 'reloadEnded':
      return patch(state, { reload: { pending: false, failure: action.error ? { error: action.error } : null } });
  }
}
