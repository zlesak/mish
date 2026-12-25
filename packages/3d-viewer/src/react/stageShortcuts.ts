import type { KeyboardEvent } from 'react';
import {
  ARIA_SHORTCUTS,
  shortcutFor,
  type CameraActions,
  type CameraCommand,
  type ViewPreset,
} from '../scene/CameraActions';

/** Fields that keep their own keys (text, sliders, selects, editable content): no viewer shortcut there. */
export function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.closest('input, select, textarea, [contenteditable]:not([contenteditable="false"])') !== null
  );
}

/** `aria-keyshortcuts` of the canvas: every key it handles; L (callouts, #286) only where callouts are offered. */
export function canvasShortcuts(callouts: boolean): string {
  const { callouts: calloutsKey, ...rest } = ARIA_SHORTCUTS;
  return Object.values(callouts ? { ...rest, callouts: calloutsKey } : rest).join(' ');
}

export interface StageKeys {
  actions: CameraActions | null;
  /** `true` when there was an area to fly to. */
  focusArea: () => boolean;
  callouts: { available: boolean; toggle: () => void };
  fullscreen: { toggle: () => unknown };
}

/**
 * #268: the keys work wherever focus is in the stage – the canvas and every panel button that names its key – except in
 * fields with keys of their own. A key the scene already handled on the canvas (camera operations,
 * `bindKeyboardControls`) arrives prevented and is not run twice; O and F are only handled here.
 */
export function onStageKey(event: KeyboardEvent<HTMLElement>, keys: StageKeys): void {
  if (event.defaultPrevented || isEditable(event.target)) return;
  const command = shortcutFor(event);
  if (!command) return;
  if (command === 'focusArea') {
    if (keys.focusArea()) event.preventDefault();
    return;
  }
  if (command === 'callouts') {
    // Only where callouts are offered (never in a quiz): elsewhere L is no key of the viewer.
    if (keys.callouts.available) {
      keys.callouts.toggle();
      event.preventDefault();
    }
    return;
  }
  if (command === 'fullscreen') void keys.fullscreen.toggle();
  else if (command.startsWith('view:')) keys.actions?.view(command.slice('view:'.length) as ViewPreset);
  else keys.actions?.[command as CameraCommand]();
  event.preventDefault();
}
