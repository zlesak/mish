// @vitest-environment jsdom
import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ARIA_SHORTCUTS, SHORTCUT_LABELS, shortcutFor, type ShortcutCommand } from '../../src/scene/CameraActions';
import { ControlHelp } from '../../src/react/ControlHelp';
import { STEP_KEYS } from '../../src/react/cubeGeometry';
import { renderWithI18n } from '../i18n';

// #857: the help is one line for each action, and it lists every key that works.

afterEach(() => vi.unstubAllGlobals());

const listed = () =>
  [...document.querySelectorAll('[data-command]')].map((key) => [key.getAttribute('data-command'), key.textContent]);

describe('the control help', () => {
  it('lists every shortcut of the keymap once, with the keys drawn as keys', async () => {
    await renderWithI18n(<ControlHelp callouts orientation={{ front: '+z', up: '+y' }} />);
    const commands = Object.keys(ARIA_SHORTCUTS) as ShortcutCommand[];
    expect(listed().sort()).toEqual(commands.map((command) => [command, SHORTCUT_LABELS[command]]).sort());
    expect([...document.querySelectorAll('[data-command="panUp"] kbd')].map((k) => k.textContent)).toEqual([
      'Shift',
      '↑',
    ]);
  });

  it('every key the viewer answers to has a line: what the keymap returns is listed', async () => {
    await renderWithI18n(<ControlHelp callouts orientation={{ front: '+z', up: '+y' }} />);
    const shown = new Set(listed().map(([command]) => command));
    const keys = [
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
      '+',
      '=',
      '-',
      '_',
      ...'abcdefghijklmnopqrstuvwxyz',
    ];
    for (const key of keys) {
      for (const shiftKey of [false, true]) {
        const command = shortcutFor({ key, shiftKey, ctrlKey: false, metaKey: false, altKey: false });
        if (command) expect(shown).toContain(command);
      }
    }
    const caps = new Set([...document.querySelectorAll('kbd')].map((k) => k.textContent));
    const names: Record<string, string> = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };
    for (const key of STEP_KEYS) expect(caps).toContain(names[key] ?? key);
  });

  it('without callouts says nothing about labels or L', async () => {
    await renderWithI18n(<ControlHelp callouts={false} orientation={{ front: '+z', up: '+y' }} />);
    expect(listed().map(([command]) => command)).not.toContain('callouts');
    expect(document.body.textContent).not.toMatch(/popisky/i);
  });

  it.each([
    [false, ['Klávesy:', 'Myš:', 'Dotyk:']],
    [true, ['Dotyk:', 'Myš:', 'Klávesy:']],
  ])('on a touch screen (%s) puts the touch first', async (coarse, order) => {
    // A touch screen with a keyboard or a mouse at hand.
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: coarse && query === '(pointer: coarse)',
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    await renderWithI18n(<ControlHelp callouts orientation={{ front: '+z', up: '+y' }} />);
    const first = screen.getByText('Otočit model').nextElementSibling!;
    expect([...first.children].map((way) => way.textContent!.split(' ')[0])).toEqual(order);
  });

  it('#999: a device without a keyboard is told no keys', async () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    await renderWithI18n(<ControlHelp callouts orientation={{ front: '+z', up: '+y' }} />);
    expect(document.querySelectorAll('kbd')).toHaveLength(0);
    expect(document.body.textContent).not.toMatch(/Klávesy/);
    // No line is left without a way to do it.
    for (const line of document.querySelectorAll('dd')) expect(line.textContent).not.toBe('');
  });
});
