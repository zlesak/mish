// @vitest-environment jsdom
// The shared parts of a form's save (#884): one at a time, and what is said after the form was left.
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@mish/api-client';
import { showToast } from '@mish/ui/toast';
import { toastSaved, useSaveRun, warnLeftSave, warnLeftStore } from '../src/save';
import type { SaveFailure } from '../src/storeItem';

vi.mock('@mish/ui/toast', () => ({ showToast: vi.fn() }));
beforeEach(() => void vi.mocked(showToast).mockClear());

const refusal = (status: number, code: string) => new ApiError({ type: 'x', title: code, status, code });

describe('useSaveRun', () => {
  it('does nothing for a press while a save runs, and takes the next one after it, a failed one too', async () => {
    const { result, rerender } = renderHook(useSaveRun);
    let fail!: (error: unknown) => void;
    const save = vi.fn(() => new Promise<void>((_, reject) => (fail = reject)));
    const first = result.current.run(save);
    rerender();
    expect(result.current.isRunning()).toBe(true);
    await result.current.run(save);
    expect(save).toHaveBeenCalledTimes(1);
    fail(new Error('refused'));
    await expect(first).rejects.toThrow('refused');
    expect(result.current.isRunning()).toBe(false);
    void result.current.run(save);
    expect(save).toHaveBeenCalledTimes(2);
  });
});

describe('the message of a save after its form was left', () => {
  const texts = { notSaved: 'not saved', saveUnknown: 'unknown', saveConflict: 'conflict' };

  it.each([
    ['a refusal', refusal(403, 'NOT_PERMITTED'), true, 'not saved'],
    ['a version conflict', refusal(409, 'VERSION_CONFLICT'), true, 'conflict'],
    ['no answer', new TypeError('Failed to fetch'), true, 'unknown'],
    ['a server error', refusal(500, 'INTERNAL_ERROR'), true, 'unknown'],
    ['a failure before anything was sent', new TypeError('Failed to fetch'), false, 'not saved'],
  ])('%s', (_, error, sent, title) => {
    warnLeftSave(error, sent, texts, 'Kost');
    expect(showToast).toHaveBeenCalledWith({ tone: 'warning', title, description: 'Kost' });
  });

  it('a success names what was saved only once the form is gone', () => {
    toastSaved('Saved', true, 'Kost');
    toastSaved('Saved', false, 'Kost');
    expect(vi.mocked(showToast).mock.calls).toEqual([
      [{ tone: 'success', title: 'Saved' }],
      [{ tone: 'success', title: 'Saved', description: 'Kost' }],
    ]);
  });
});

describe('warnLeftStore (#1050)', () => {
  const texts = { notSaved: 'not saved', saveUnknown: 'not known', saveConflict: 'conflict' };
  it.each<[SaveFailure['known'], boolean, string]>([
    ['unknown', true, 'not known'],
    ['unknown', false, 'not known'],
    ['otherUser', true, 'not known'],
    ['conflict', true, 'conflict'],
    ['conflict', false, 'not saved'],
    ['refused', true, 'not saved'],
    ['notStored', true, 'not saved'],
    ['notStored', false, 'not saved'],
  ])('%s, sent %s: %s', (known, sent, title) => {
    warnLeftStore({ failure: { known } as SaveFailure, sent }, texts, 'Femur');
    expect(showToast).toHaveBeenCalledWith({ tone: 'warning', title, description: 'Femur' });
  });
});
