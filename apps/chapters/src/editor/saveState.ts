// The state of the editor's save (#552): what is on its way, what the last write ended with, and what the dialogs and
// notices say about it. Pure, so it is tested without React; useChapterSave holds the workflow.
import type { PublishFailure } from '../access/publish-choice';
import type { SaveIntent } from './EditorActionBar';

export interface SaveFailure {
  error: unknown;
  /** What failed. 'delete-unknown': without an answer, so the chapter may be deleted all the same (#638). */
  of: 'save' | 'delete' | 'delete-unknown';
}

/**
 * `blocked`: errors keep the chapter from being saved. A save of the content is never on its way while blocked or with
 * an earlier failure shown. A delete can be: it leaves the block as it is (#638), and a save that fails under its open
 * dialog is still said while the delete runs.
 */
export type SaveStatus =
  | { is: 'idle'; blocked: boolean }
  | { is: 'failed'; blocked: boolean; failure: SaveFailure }
  | { is: 'saving'; kind: SaveIntent }
  | { is: 'saving'; kind: 'delete'; blocked: boolean; failure: SaveFailure | null };

/** What "Kapitola se mezitím změnila" is about. */
export type Conflict =
  /**
   * A save or a delete. `moved`: nothing was sent, the chapter turned out to be published or changed after an unknown
   * publish. `kept`: the unsaved text is stored in the browser.
   */
  | { about: 'write'; moved: boolean; kept: boolean }
  /** A publish of the saved chapter: someone else changed it since, or its result is unknown. */
  | { about: 'publish'; unknown: boolean };

export interface SaveState {
  status: SaveStatus;
  /** The chapter is saved and publishing it failed or was refused; the next save of the content takes it back. */
  publishFailure: PublishFailure | undefined;
  /** Why the last publish was refused, repeated in the dialog until the choice of readers changes. */
  refusal: string | null;
  /** Kept while the dialog is closed; the next conflict replaces it. */
  conflict: Conflict;
  differencesShown: boolean;
  /** Counts the saves refused by what blocks them: each takes the keyboard to the notice. */
  refusals: number;
}

export type SaveAction =
  /** "Uložit", "Publikovat" or "Smazat" pressed: what an earlier write failed with is no longer said. */
  | { type: 'writeAsked' }
  | { type: 'checkFailed' }
  | { type: 'checkPassed' }
  | { type: 'saveStarted'; kind: SaveIntent }
  | { type: 'deleteStarted' }
  /** What was on its way has ended. */
  | { type: 'ended' }
  /** `blocked`: the server refused it with findings, which block the chapter as the editor's own check does. */
  | { type: 'failed'; failure: SaveFailure; blocked?: boolean }
  | { type: 'publishFailed'; problem: string }
  | { type: 'readersChanged' }
  | { type: 'conflictMet'; conflict: Conflict }
  | { type: 'differencesToggled'; shown: boolean };

export const startSaveState: SaveState = {
  status: { is: 'idle', blocked: false },
  publishFailure: undefined,
  refusal: null,
  conflict: { about: 'write', moved: false, kept: false },
  differencesShown: false,
  refusals: 0,
};

export const savingOf = (status: SaveStatus) => (status.is === 'saving' ? status.kind : null);
export const blockedOf = (status: SaveStatus): boolean => ('blocked' in status ? status.blocked : false);
export const failureOf = (status: SaveStatus): SaveFailure | null => ('failure' in status ? status.failure : null);

const resting = (blocked: boolean, failure: SaveFailure | null): SaveStatus =>
  failure ? { is: 'failed', blocked, failure } : { is: 'idle', blocked };

function statusAfter(status: SaveStatus, action: SaveAction): SaveStatus {
  switch (action.type) {
    case 'writeAsked':
      return status.is === 'failed' ? { is: 'idle', blocked: status.blocked } : status;
    case 'checkFailed':
    case 'checkPassed': {
      const blocked = action.type === 'checkFailed';
      return 'blocked' in status && status.blocked !== blocked ? { ...status, blocked } : status;
    }
    case 'saveStarted':
      return { is: 'saving', kind: action.kind };
    case 'deleteStarted':
      return { is: 'saving', kind: 'delete', blocked: blockedOf(status), failure: failureOf(status) };
    case 'ended':
      return status.is === 'saving' ? resting(blockedOf(status), failureOf(status)) : status;
    case 'failed':
      return resting(action.blocked === true || blockedOf(status), action.failure);
    default:
      return status;
  }
}

export function saveStateReducer(state: SaveState, action: SaveAction): SaveState {
  switch (action.type) {
    case 'saveStarted':
      return { ...state, status: statusAfter(state.status, action), publishFailure: undefined };
    case 'publishFailed':
      return { ...state, publishFailure: { problem: action.problem }, refusal: action.problem };
    case 'readersChanged':
      return state.refusal === null ? state : { ...state, refusal: null };
    case 'conflictMet':
      return { ...state, conflict: action.conflict, differencesShown: false };
    case 'differencesToggled':
      return { ...state, differencesShown: action.shown };
    default: {
      const status = statusAfter(state.status, action);
      const refused = action.type === 'checkFailed' || (action.type === 'failed' && action.blocked === true);
      if (refused) return { ...state, status, refusals: state.refusals + 1 };
      return status === state.status ? state : { ...state, status };
    }
  }
}
