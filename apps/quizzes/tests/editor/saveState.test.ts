// The state of the editor's save (#553): which states exclude each other and which stay side by side.
import { describe, expect, it } from 'vitest';
import { ApiError } from '@mish/api-client';
import {
  errorOf,
  saveStateReducer,
  savingOf,
  startSaveState,
  type SaveAction,
  type SaveState,
} from '../../src/editor/saveState';

const after = (...actions: SaveAction[]) => actions.reduce(saveStateReducer, startSaveState);
const save: SaveAction = { type: 'saveStarted', intent: 'save' };
const ended: SaveAction = { type: 'saveEnded' };
const failed: SaveAction = { type: 'saveFailed', error: 'e' };
const notPublished: SaveAction = { type: 'publishFailed', found: false };

describe('how the last save ended', () => {
  it('a new save drops the earlier failure, of the save and of the publish', () => {
    for (const earlier of [failed, notPublished]) {
      const state = after(save, ended, earlier, { type: 'saveStarted', intent: 'publish' });
      expect(savingOf(state.status)).toBe('publish');
      expect(errorOf(state.status)).toBeNull();
      expect(state.status.is).toBe('saving');
    }
  });

  it('a press takes back the failed save, not the notice of a failed publish', () => {
    expect(errorOf(after(failed, { type: 'saveAsked' }).status)).toBeNull();
    expect(after(notPublished, { type: 'saveAsked' }).status.is).toBe('publishFailed');
  });

  it('the end of a save changes nothing but a save on its way', () => {
    expect(after(save, ended).status.is).toBe('idle');
    expect(after(notPublished, ended).status.is).toBe('publishFailed');
    expect(errorOf(after(failed, ended).status)).toBe('e');
  });
});

describe('what stays beside the save', () => {
  it('a read of the models goes on beside a save that a second press started', () => {
    const state = after({ type: 'modelsReadStarted', intent: 'publish' }, save);
    expect([state.reading, savingOf(state.status)]).toEqual(['publish', 'save']);
    expect(saveStateReducer(state, { type: 'modelsReadEnded' }).reading).toBeNull();
  });

  it('each refusal is counted; a failed publish blocks only when the server named what is wrong', () => {
    const refused: SaveAction = { type: 'saveRefused', intent: 'save' };
    expect(after(refused, refused)).toMatchObject({ blocked: 'save', refusals: 2 });
    expect(after(refused, save, ended).blocked).toBe('save');
    expect(after(refused, notPublished).blocked).toBe('save');
    expect(after(refused, { type: 'publishFailed', found: true }).blocked).toBe('publish');
  });
});

describe('the dialog of a conflict', () => {
  const met = (conflict: NonNullable<SaveState['conflict']>): SaveAction => ({ type: 'conflictMet', conflict });
  const close: SaveAction = { type: 'conflictClosed' };

  it('closed, it sends the keyboard back to the button whose save met it, each time anew', () => {
    const write = met({ about: 'write', from: 'draft', moved: false, kept: true });
    const first = after(write, close);
    expect([first.conflict, first.returnTo]).toEqual([null, { button: 'draft' }]);
    const second = [write, close].reduce(saveStateReducer, first);
    expect(second.returnTo).not.toBe(first.returnTo);
    expect(after(met({ about: 'publish', unknown: true }), close).returnTo).toEqual({ button: 'main' });
    // Closed twice: "Načíst aktuální verzi" closes it, and so does the dialog.
    expect(saveStateReducer(first, close)).toBe(first);
  });
});

describe('reading the current version', () => {
  const failure = (status: number): SaveAction => ({
    type: 'reloadEnded',
    failed: { error: new ApiError({ status, code: 'X', title: 'X' } as never) },
  });

  it('says why it failed, keeps saying it while it is tried again, and stops once it was read', () => {
    for (const [status, reason] of [
      [404, 'gone'],
      [410, 'gone'],
      [403, 'forbidden'],
      [500, 'other'],
    ] as const) {
      const state = after({ type: 'reloadStarted' }, failure(status));
      expect(state.reload, String(status)).toEqual({ pending: false, failure: { reason } });
    }
    expect(after({ type: 'reloadEnded', failed: { error: new TypeError() } }).reload.failure?.reason).toBe('other');
    const again = after(failure(500), { type: 'reloadStarted' });
    expect(again.reload).toEqual({ pending: true, failure: { reason: 'other' } });
    expect(saveStateReducer(again, { type: 'reloadEnded' }).reload).toEqual({ pending: false, failure: null });
  });
});
