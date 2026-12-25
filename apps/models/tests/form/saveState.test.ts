import { describe, expect, it } from 'vitest';
import { saveStateReducer as reduce, startSaveState, type SaveAction, type SaveState } from '../../src/form/saveState';

const after = (...actions: SaveAction[]): SaveState => actions.reduce(reduce, startSaveState(false));
const operation = { id: 'p', kind: 'model-processing', state: 'running', created: 'x' } as const;

describe('the state of the model form’s save', () => {
  it('a save takes back what was said before it and about reading the current version', () => {
    const before = after(
      { type: 'publishAsked', open: true },
      { type: 'impactAsked', impact: {} as never },
      { type: 'saveFailed', error: 'e' },
      { type: 'filesFailed', failed: true },
      { type: 'publishFailed', failure: {} },
      { type: 'reloadStarted' },
      { type: 'reloadEnded', error: 'gone' },
    );
    const saving = reduce({ ...before, loadedNotice: true }, { type: 'saveStarted', publish: true });
    expect(saving).toEqual({ ...startSaveState(false), saving: { publish: true } });
  });

  it('a save keeps what is known about files and a publish without an answer', () => {
    const saving = after(
      { type: 'filesUnknown', unknown: true },
      { type: 'publishUnanswered', version: 3, known: false },
      { type: 'saveStarted', publish: false },
    );
    expect(saving.filesUnknown).toBe(true);
    expect(saving.unanswered).toEqual({ version: 3, known: false });
  });

  it('a press waiting for the server stays beside the save it starts', () => {
    const state = after(
      { type: 'previewStarted', button: 'main' },
      { type: 'saveStarted', publish: true },
      { type: 'progressed', publish: true, operation },
    );
    expect(state.checking).toBe('main');
    expect(state.saving).toEqual({ publish: true, operation });
    expect(reduce(state, { type: 'checkEnded' })).toMatchObject({ checking: false, saving: { publish: true } });
    expect(reduce(state, { type: 'saveStopped' }).saving).toBeNull();
  });

  it('asking about new files takes the earlier error back, a read of the model does not', () => {
    const failed = after({ type: 'saveFailed', error: 'e' });
    expect(reduce(failed, { type: 'readStarted', button: 'draft' }).error).toBe('e');
    expect(reduce(failed, { type: 'previewStarted', button: 'draft' }).error).toBeNull();
  });

  it('a failed preview does not take back the failed publish', () => {
    const state = after({ type: 'publishFailed', failure: {} }, { type: 'saveFailed', error: 'e' });
    expect(state).toMatchObject({ publishError: {}, error: 'e' });
    expect(reduce(state, { type: 'previewStarted', button: 'main' }).publishError).toEqual({});
  });

  it('a publish found stored takes both of its marks back', () => {
    const state = after({ type: 'publishUnanswered', version: 2, known: true }, { type: 'publishFailed', failure: {} });
    expect(reduce(state, { type: 'publishLookedUp' })).toMatchObject({ unanswered: null, publishError: {} });
    expect(reduce(state, { type: 'publishStored' })).toMatchObject({ unanswered: null, publishError: null });
  });

  it('a button is asked to take the focus anew each time', () => {
    const once = after({ type: 'focusAsked', button: 'draft' });
    const twice = reduce(once, { type: 'focusAsked', button: 'draft' });
    expect(twice.returnTo).toEqual(once.returnTo);
    expect(twice.returnTo).not.toBe(once.returnTo);
    expect(after({ type: 'conflictMet', saved: true }, { type: 'conflictDismissed', button: 'main' })).toMatchObject({
      conflict: null,
      returnTo: { button: 'main' },
    });
    expect(
      after({ type: 'impactAsked', impact: {} as never }, { type: 'impactDismissed', button: 'draft' }),
    ).toMatchObject({ impact: null, returnTo: { button: 'draft' } });
  });

  it('reading the current version closes the conflict, keeps the last failure meanwhile and says each anew', () => {
    const failed = after({ type: 'reloadStarted' }, { type: 'reloadEnded', error: 'e' });
    const again = reduce({ ...failed, conflict: { saved: false } }, { type: 'reloadStarted' });
    expect(again).toMatchObject({ conflict: null, reload: { pending: true, failure: { error: 'e' } } });
    expect(reduce(again, { type: 'reloadEnded', error: 'e' }).reload.failure).not.toBe(failed.reload.failure);
    expect(reduce(again, { type: 'reloadEnded', error: null }).reload).toEqual({ pending: false, failure: null });
  });

  it('an action that changes nothing keeps the state', () => {
    const state = startSaveState(false);
    for (const action of [
      { type: 'pressed' },
      { type: 'checkEnded' },
      { type: 'saveStopped' },
      { type: 'publishStored' },
      { type: 'saveFailed', error: null },
    ] satisfies SaveAction[])
      expect(reduce(state, action)).toBe(state);
  });

  it('a form started from the version just read says so', () => {
    expect(startSaveState(true).loadedNotice).toBe(true);
  });
});
