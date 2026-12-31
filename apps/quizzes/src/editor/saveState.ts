// The state of the editor's save (#553): what is on its way, how the last write ended, and what the dialog, the notices
// and the keyboard are told about it. Pure, so it is tested without React; useQuizSave holds the workflow.
import { isApiError } from '@mish/api-client';

export type Intent = 'save' | 'publish';
/** The button of the action bar that started a save: "Uložit jako koncept", or the main one (publish, save changes). */
export type SaveButton = 'draft' | 'main';

/**
 * Why the current version could not be read: refused for good (the quiz is gone, or no longer the viewer's to edit),
 * where "Zkusit znovu" cannot help, or anything else (network, 5xx), which a retry may get past.
 */
export type ReloadFailure = { reason: 'gone' | 'forbidden' | 'other' };
const failureReason = (error: unknown): ReloadFailure['reason'] => {
  const status = isApiError(error) ? error.status : 0;
  if (status === 404 || status === 410) return 'gone';
  return status === 403 ? 'forbidden' : 'other';
};

export type ReloadResult = { loaded: true } | { loaded: false; error: unknown };

export type SaveStatus =
  | { is: 'idle' }
  | { is: 'saving'; intent: Intent }
  | { is: 'failed'; error: unknown }
  /** The quiz is saved and publishing it failed or was refused. */
  | { is: 'publishFailed' };

/** What the dialog of a conflict is about. */
export type Conflict =
  /**
   * A save. `moved`: nothing was sent, the quiz turned out to be published or changed after an unknown publish. `kept`:
   * the unsaved text is stored in the browser.
   */
  | { about: 'write'; from: SaveButton; moved: boolean; kept: boolean }
  /** A publish of the saved quiz: someone else changed it since, or its result is unknown. */
  | { about: 'publish'; unknown: boolean };

export interface SaveState {
  status: SaveStatus;
  /**
   * The models are read again before a save. Not a status: the form stays editable meanwhile, and a second press (from
   * the question about leaving) may start a save while the first one still reads.
   */
  reading: Intent | null;
  /** What the last refused press asked for; it stays, and the notice goes once nothing blocks it. */
  blocked: Intent | null;
  /** Counts the refusals: each one gives the notice of what blocks the save the focus. */
  refusals: number;
  /** Publishes of the stored quiz the server refused with findings: the check's list opens, the focus stays. */
  publishRefusals: number;
  conflict: Conflict | null;
  /** The dialog was closed: the button to focus. A new object for each time, so the same button is focused again. */
  returnTo: { button: SaveButton } | null;
  /** "Načíst aktuální verzi": on its way, and the last failure (a new object for each, #438). */
  reload: { pending: boolean; failure: ReloadFailure | null };
}

export type SaveAction =
  /** A save button pressed: what an earlier save failed with is no longer said. */
  | { type: 'saveAsked' }
  | { type: 'modelsReadStarted'; intent: Intent }
  | { type: 'modelsReadEnded' }
  | { type: 'saveStarted'; intent: Intent }
  | { type: 'saveEnded' }
  | { type: 'saveRefused'; intent: Intent }
  | { type: 'saveFailed'; error: unknown }
  /** `found`: the server named what is wrong, which blocks publishing like the editor's own check. */
  | { type: 'publishFailed'; found: boolean }
  | { type: 'conflictMet'; conflict: Conflict }
  | { type: 'conflictClosed' }
  | { type: 'reloadStarted' }
  /** Without `error`: the current version was read. */
  | { type: 'reloadEnded'; failed?: { error: unknown } };

export const startSaveState: SaveState = {
  status: { is: 'idle' },
  reading: null,
  blocked: null,
  refusals: 0,
  publishRefusals: 0,
  conflict: null,
  returnTo: null,
  reload: { pending: false, failure: null },
};

export const savingOf = (status: SaveStatus) => (status.is === 'saving' ? status.intent : null);
export const errorOf = (status: SaveStatus): unknown => (status.is === 'failed' ? status.error : null);

export function saveStateReducer(state: SaveState, action: SaveAction): SaveState {
  switch (action.type) {
    case 'saveAsked':
      return state.status.is === 'failed' ? { ...state, status: { is: 'idle' } } : state;
    case 'modelsReadStarted':
      return { ...state, reading: action.intent };
    case 'modelsReadEnded':
      return { ...state, reading: null };
    case 'saveStarted':
      return { ...state, status: { is: 'saving', intent: action.intent } };
    case 'saveEnded':
      return state.status.is === 'saving' ? { ...state, status: { is: 'idle' } } : state;
    case 'saveRefused':
      return { ...state, blocked: action.intent, refusals: state.refusals + 1 };
    case 'saveFailed':
      return { ...state, status: { is: 'failed', error: action.error } };
    case 'publishFailed':
      return {
        ...state,
        status: { is: 'publishFailed' },
        blocked: action.found ? 'publish' : state.blocked,
        publishRefusals: state.publishRefusals + (action.found ? 1 : 0),
      };
    case 'conflictMet':
      return { ...state, conflict: action.conflict };
    case 'conflictClosed': {
      const { conflict } = state;
      if (!conflict) return state;
      return { ...state, conflict: null, returnTo: { button: conflict.about === 'write' ? conflict.from : 'main' } };
    }
    case 'reloadStarted':
      return { ...state, reload: { ...state.reload, pending: true } };
    case 'reloadEnded':
      return {
        ...state,
        reload: {
          pending: false,
          failure: action.failed ? { reason: failureReason(action.failed.error) } : null,
        },
      };
  }
}
