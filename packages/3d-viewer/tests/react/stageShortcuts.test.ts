import type { KeyboardEvent } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { CameraActions } from '../../src/scene/CameraActions';
import { canvasShortcuts, isEditable, onStageKey, type StageKeys } from '../../src/react/stageShortcuts';

function press(key: string, keys: Partial<StageKeys> = {}, init: { prevented?: boolean; target?: Element } = {}) {
  const preventDefault = vi.fn();
  const actions = { view: vi.fn(), reset: vi.fn() } as unknown as CameraActions;
  const all: StageKeys = {
    actions,
    focusArea: vi.fn(() => true),
    callouts: { available: true, toggle: vi.fn() },
    fullscreen: { toggle: vi.fn() },
    ...keys,
  };
  onStageKey(
    {
      key,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      defaultPrevented: !!init.prevented,
      target: init.target ?? document.createElement('div'),
      preventDefault,
    } as unknown as KeyboardEvent<HTMLElement>,
    all,
  );
  return { ...all, actions, preventDefault };
}

describe('the keys of the stage', () => {
  it('runs a command of the camera, of a view, of the area, of the callouts and of fullscreen', () => {
    expect(press('r').actions.reset).toHaveBeenCalled();
    expect(press('p').actions.view).toHaveBeenCalledWith('+z');
    expect(press('o').preventDefault).toHaveBeenCalled();
    expect(press('l').callouts.toggle).toHaveBeenCalled();
    expect(press('f').fullscreen.toggle).toHaveBeenCalled();
  });

  it('leaves a key it has nothing for, one handled already and one typed into a field', () => {
    expect(press('o', { focusArea: () => false }).preventDefault).not.toHaveBeenCalled();
    expect(press('l', { callouts: { available: false, toggle: vi.fn() } }).callouts.toggle).not.toHaveBeenCalled();
    expect(press('q').preventDefault).not.toHaveBeenCalled();
    expect(press('r', {}, { prevented: true }).actions.reset).not.toHaveBeenCalled();
    expect(press('r', {}, { target: document.createElement('input') }).actions.reset).not.toHaveBeenCalled();
    expect(isEditable(null)).toBe(false);
  });

  it('names L on the canvas only where callouts are offered', () => {
    expect(canvasShortcuts(true).split(' ')).toContain('L');
    expect(canvasShortcuts(false).split(' ')).not.toContain('L');
  });
});
