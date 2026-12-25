import { act, renderHook, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { CameraActions } from '../../src/scene/CameraActions';
import { renderWithI18n } from '../i18n';
import { useRef } from 'react';
import { useFullscreen } from '../../src/react/fullscreen';
import { TIP_DELAY_MS } from '../../src/react/useHoverIntent';
import { ViewerControls, type ViewerControlsProps } from '../../src/react/ViewerControls';

// Ported from the old core/GUIManager.test.ts (10 tests). The DOM panel with Czech literals became a React component
// over @mish/ui Button with texts from the `viewer` namespace; window events and window.THREEJS_MASK_OPACITY became
// callbacks. The old inline-style assertions (transform, hover colours, grid width in px) have no counterpart in a CSS
// Module component; the 44 px target and the pad layout are pinned against the stylesheet instead (last tests).

function actions() {
  const calls: string[] = [];
  const track = (name: string) => vi.fn(() => void calls.push(name));
  const a: CameraActions = {
    rotateUp: track('up'),
    rotateDown: track('down'),
    rotateLeft: track('left'),
    rotateRight: track('right'),
    zoomIn: track('in'),
    zoomOut: track('out'),
    panUp: track('panUp'),
    panDown: track('panDown'),
    panLeft: track('panLeft'),
    panRight: track('panRight'),
    reset: track('reset'),
    view: vi.fn((preset) => void calls.push(`view:${preset}`)),
  };
  return { actions: a, calls };
}

/** #280: the panel starts closed; most tests are about its contents, so `setup` opens it unless told not to. */
const openPanel = () => userEvent.click(screen.getByRole('button', { name: 'Zobrazit ovládání modelu' }));
const panMode = () => screen.getByRole('button', { name: 'Posun místo otáčení' });

async function setup(props: Partial<ViewerControlsProps> = {}, { open = true } = {}) {
  const { actions: a, calls } = actions();
  await renderWithI18n(
    <>
      <ViewerControls actions={a} {...props} />
      <button type="button">Za panelem</button>
    </>,
  );
  const pad = await screen.findByTestId('camera-pad');
  if (open) await openPanel();
  return { actions: a, calls, pad };
}

const padLabels = [
  'Otočit nahoru',
  'Otočit dolů',
  'Otočit vlevo',
  'Otočit vpravo',
  'Přiblížit',
  'Oddálit',
  'Výchozí pohled',
];

/** The tooltip shows when the mouse rests (useHoverIntent), not at once: hover and wait that long. */
async function hoverAndRest(element: Element) {
  await userEvent.hover(element);
  await act(() => new Promise((resolve) => setTimeout(resolve, TIP_DELAY_MS + 50)));
}

describe('ViewerControls (old GUIManager)', () => {
  it('collapses and expands the panel', async () => {
    await setup();
    const toggle = screen.getByRole('button', { name: 'Skrýt ovládání modelu' });

    await userEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Zobrazit ovládání modelu' })).toHaveProperty('ariaExpanded', 'false');
    expect(screen.queryByRole('button', { name: 'Přiblížit' })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Zobrazit ovládání modelu' }));
    expect(screen.getByTestId('camera-pad')).toBeTruthy();
    // VUI: the appearance has its own panel (AppearancePanel), no longer in this one.
    expect(screen.queryByRole('button', { name: 'Zobrazit vzhled' })).toBeNull();
  });

  it('runs the centring action once and repeats a held button until it is released', async () => {
    const { actions: a, calls } = await setup();

    await userEvent.click(screen.getByRole('button', { name: 'Výchozí pohled' }));
    expect(a.reset).toHaveBeenCalledTimes(1);

    const user = userEvent.setup();
    const zoomIn = screen.getByRole('button', { name: 'Přiblížit' });
    await user.pointer({ keys: '[MouseLeft>]', target: zoomIn });
    await new Promise((resolve) => setTimeout(resolve, 450));
    await user.pointer({ keys: '[/MouseLeft]', target: zoomIn });
    const held = calls.filter((c) => c === 'in').length;
    expect(held).toBeGreaterThan(2);

    // Once released, holding stops: the timer must not keep zooming on its own.
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(calls.filter((c) => c === 'in').length).toBe(held);
  });

  it('executes directional controls and zoom controls across the whole pad', async () => {
    const { calls } = await setup();
    for (const name of ['Otočit nahoru', 'Otočit dolů', 'Otočit vlevo', 'Otočit vpravo', 'Přiblížit', 'Oddálit']) {
      await userEvent.click(screen.getByRole('button', { name }));
    }
    expect(calls).toEqual(['up', 'down', 'left', 'right', 'in', 'out']);
  });

  it('every arrow and magnifier works from the keyboard, one step per key press', async () => {
    const { calls } = await setup();
    for (const name of ['Otočit nahoru', 'Otočit dolů', 'Otočit vlevo', 'Otočit vpravo', 'Přiblížit', 'Oddálit']) {
      screen.getByRole('button', { name }).focus();
      await userEvent.keyboard('{Enter}');
    }
    await userEvent.keyboard(' ');
    expect(calls).toEqual(['up', 'down', 'left', 'right', 'in', 'out', 'out']);
  });

  it('names every control and groups them', async () => {
    const { pad } = await setup();
    expect(screen.getByRole('group', { name: 'Ovládání modelu' })).toBeTruthy();
    for (const name of padLabels) {
      // A glyph is not an accessible name: each button is named by aria-label, its icon is hidden.
      const button = within(pad).getByRole('button', { name });
      expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
      // W13: the design system's icon set (Lucide), not hand-drawn paths.
      expect(button.querySelector('svg')?.classList.contains('lucide')).toBe(true);
    }
    // #280: one pad holds everything – 4 directions, zoom ±, the rotate/pan switch, the default view and the area.
    expect(within(pad).getAllByRole('button')).toHaveLength(9);
    expect(screen.queryByRole('group', { name: 'Posun' })).toBeNull();
  });

  it('the collapse control says whether the panel is open', async () => {
    await setup();
    const toggle = screen.getByRole('button', { name: 'Skrýt ovládání modelu' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await userEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Zobrazit ovládání modelu' }).getAttribute('aria-expanded')).toBe(
      'false',
    );
  });

  it('before the scene exists the pad does nothing; once it exists the same buttons drive it', async () => {
    // Replaces the old "says which keys work" test, which moved with the hint to ModelViewer (canvas description).
    const { actions: a, calls } = actions();
    const view = await renderWithI18n(<ViewerControls actions={null} />);
    await screen.findByTestId('camera-pad');
    await openPanel();
    await userEvent.click(await screen.findByRole('button', { name: 'Přiblížit' }));
    expect(calls).toEqual([]);

    view.rerender(<ViewerControls actions={a} />);
    // The rerender mounts the panel anew (the i18n wrapper is not part of it): closed again.
    await screen.findByTestId('camera-pad');
    await openPanel();
    await userEvent.click(await screen.findByRole('button', { name: 'Přiblížit' }));
    expect(calls).toEqual(['in']);
  });

  it('N1: Tab walks the pad in visual order (rows of the grid, left to right)', async () => {
    const { pad } = await setup();
    const order = within(pad)
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label'));
    expect(order).toEqual([
      'Oddálit',
      'Otočit nahoru',
      'Přiblížit',
      'Otočit vlevo',
      'Posun místo otáčení',
      'Otočit vpravo',
      'Výchozí pohled',
      'Otočit dolů',
      'Zaměřit oblast',
    ]);
  });

  it('F6: every icon-only button has a tooltip with its name, shown on hover and focus and dismissed by Escape', async () => {
    await setup();
    // The tooltip is visual (aria-hidden): the accessible name is the button's aria-label, read once, not twice.
    const tipOf = (button: HTMLElement) =>
      button.closest('[data-tip-anchor]')?.querySelector<HTMLElement>('[data-tooltip]');
    for (const name of [...padLabels, 'Skrýt ovládání modelu']) {
      const tip = tipOf(screen.getByRole('button', { name }));
      expect(tip?.textContent?.startsWith(name)).toBe(true);
      expect(tip?.getAttribute('aria-hidden')).toBe('true');
    }
    const zoomIn = screen.getByRole('button', { name: 'Přiblížit' });
    expect(tipOf(zoomIn)!.hidden).toBe(true);
    await hoverAndRest(zoomIn);
    expect(tipOf(zoomIn)!.hidden).toBe(false);
    // WCAG 1.4.13: dismissible without moving the pointer.
    await userEvent.keyboard('{Escape}');
    expect(tipOf(zoomIn)!.hidden).toBe(true);
    await userEvent.unhover(zoomIn);
    act(() => zoomIn.focus());
    expect(tipOf(zoomIn)!.hidden).toBe(false);
    act(() => zoomIn.blur());
    expect(tipOf(zoomIn)!.hidden).toBe(true);
  });

  it('N5: an area colour is shown as a small square next to its name (stylesheet)', () => {
    const css = readFileSync(path.join(import.meta.dirname, '../../src/react/SpecimenPanel.module.css'), 'utf8');
    const swatch = /\.swatch \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(swatch).toContain('inline-size: 1rem');
    expect(swatch).toContain('block-size: 1rem');
    expect(swatch).not.toContain('border-radius');
  });

  it('pad buttons are 44 px targets laid out as a 3 × 3 grid (stylesheet)', () => {
    const css = readFileSync(path.join(import.meta.dirname, '../../src/react/ModelViewer.module.css'), 'utf8');
    const pad = /\.pad \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(pad).toContain('grid-template-columns: repeat(3, var(--mish-size-target-min))');
    expect(pad).toContain('grid-auto-rows: var(--mish-size-target-min)');
  });

  describe('#280 closed by default on every screen (#255: a phone keeps its bar below the model)', () => {
    /** The viewer's narrow layout (ModelViewer.module.css); the panel no longer asks for it. */
    const screenWidth = (narrow: boolean) =>
      vi.stubGlobal(
        'matchMedia',
        vi.fn((query: string) => ({
          matches: query === '(width < 40rem)' ? narrow : false,
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        })),
      );

    it.each([
      ['a wide screen', false],
      ['a phone', true],
    ])(
      '#280 starts closed on %s: only the toggle and fullscreen show; the toggle opens the pad',
      async (_name, narrow) => {
        screenWidth(narrow);
        try {
          await setup({ fullscreen: { active: false, onToggle: vi.fn() } }, { open: false });
          const toggle = screen.getByRole('button', { name: 'Zobrazit ovládání modelu' });
          expect(toggle.getAttribute('aria-expanded')).toBe('false');
          const panel = document.getElementById(toggle.getAttribute('aria-controls')!)!;
          expect(panel.hidden).toBe(true);
          expect(panel.contains(screen.getByTestId('camera-pad'))).toBe(true);
          const visible = within(screen.getByRole('group', { name: 'Ovládání modelu' }))
            .getAllByRole('button')
            .map((b) => b.getAttribute('aria-label'));
          expect(visible).toEqual(['Zobrazit ovládání modelu', 'Celá obrazovka']);
          await userEvent.click(toggle);
          expect(panel.hidden).toBe(false);
          expect(screen.getByRole('button', { name: 'Skrýt ovládání modelu' }).getAttribute('aria-expanded')).toBe(
            'true',
          );
        } finally {
          vi.unstubAllGlobals();
        }
      },
    );

    it('pressing the toggle hides its tooltip (its name and size change; no stale, re-measured tooltip)', async () => {
      await setup({}, { open: false });
      const toggle = screen.getByRole('button', { name: 'Zobrazit ovládání modelu' });
      await hoverAndRest(toggle);
      const tip = () =>
        screen
          .getByRole('button', { name: /ovládání modelu/ })
          .closest('[data-tip-anchor]')!
          .querySelector('[data-tooltip]') as HTMLElement;
      expect(tip().hidden).toBe(false);
      expect(tip().textContent).toBe('Zobrazit ovládání modelu');
      await userEvent.click(toggle);
      expect(tip().hidden).toBe(true);
    });

    it('stylesheet: on a phone the scene is a full-width square below 70 % of the screen height, the controls below it', () => {
      const css = readFileSync(path.join(import.meta.dirname, '../../src/react/ModelViewer.module.css'), 'utf8');
      const narrow = css.slice(css.indexOf('@media (width < 40rem)'));
      const canvas = /\.canvas \{([^}]*)\}/.exec(narrow)?.[1] ?? '';
      expect(canvas).toContain('aspect-ratio: 1');
      expect(canvas).toContain('max-block-size: 70vh');
      expect(/\.controls \{([^}]*)\}/.exec(narrow)?.[1]).toContain('grid-area: below');
    });
  });
});

describe('#268 control panel', () => {
  const tipOf = (button: HTMLElement) =>
    button.closest('[data-tip-anchor]')?.querySelector<HTMLElement>('[data-tooltip]')?.textContent;

  it('#280 one pad: the middle switch turns the four directions from rotating to panning and back', async () => {
    const { calls, pad } = await setup();
    const directions = () =>
      ['up', 'left', 'right', 'down'].map((area) => pad.querySelector(`[data-area="${area}"] button`) as HTMLElement);
    const names = () => directions().map((b) => b.getAttribute('aria-label'));
    expect(panMode().getAttribute('aria-pressed')).toBe('false');
    expect(panMode().closest('[data-area]')?.getAttribute('data-area')).toBe('mode');
    expect(names()).toEqual(['Otočit nahoru', 'Otočit vlevo', 'Otočit vpravo', 'Otočit dolů']);
    const before = directions();
    before[1]!.focus();

    await userEvent.click(panMode());
    expect(panMode().getAttribute('aria-pressed')).toBe('true');
    expect(names()).toEqual(['Posunout nahoru', 'Posunout vlevo', 'Posunout vpravo', 'Posunout dolů']);
    // The same four buttons (a focused one keeps the focus), with the pan arrows instead of the rotation chevrons.
    expect(directions()).toEqual(before);
    expect(directions()[1]!.querySelector('svg')?.classList.contains('lucide-arrow-left')).toBe(true);
    for (const button of directions()) await userEvent.click(button);
    expect(calls).toEqual(['panUp', 'panLeft', 'panRight', 'panDown']);

    // Held buttons repeat in this mode too.
    const user = userEvent.setup();
    await user.pointer({ keys: '[MouseLeft>]', target: directions()[0]! });
    await new Promise((resolve) => setTimeout(resolve, 450));
    await user.pointer({ keys: '[/MouseLeft]', target: directions()[0]! });
    expect(calls.filter((c) => c === 'panUp').length).toBeGreaterThan(2);

    calls.length = 0;
    await userEvent.click(panMode());
    expect(panMode().getAttribute('aria-pressed')).toBe('false');
    expect(directions()[1]!.querySelector('svg')?.classList.contains('lucide-chevron-left')).toBe(true);
    for (const button of directions()) await userEvent.click(button);
    expect(calls).toEqual(['up', 'left', 'right', 'down']);
    // Zoom, the default view and the area are there in both modes.
    for (const name of ['Přiblížit', 'Oddálit', 'Výchozí pohled', 'Zaměřit oblast']) {
      expect(within(pad).getByRole('button', { name })).toBeTruthy();
    }
  });

  it('VUI the preset views and the appearance left the panel (view cube, appearance panel)', async () => {
    await setup();
    expect(screen.queryByRole('group', { name: 'Předvolené pohledy' })).toBeNull();
    for (const name of ['Zepředu', 'Zboku', 'Shora', 'Zezadu', 'Zobrazit vzhled']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
  });

  it('#280 "Zaměřit oblast" sits in the pad’s bottom row opposite "Výchozí pohled", disabled without an area', async () => {
    const onFocusArea = vi.fn();
    await setup({ onFocusArea, canFocusArea: false });
    const focus = screen.getByRole('button', { name: 'Zaměřit oblast' });
    expect(focus.closest('[data-area]')?.getAttribute('data-area')).toBe('focus');
    expect(within(screen.getByTestId('camera-pad')).getByRole('button', { name: 'Zaměřit oblast' })).toBe(focus);
    expect(
      screen.getByRole('button', { name: 'Výchozí pohled' }).closest('[data-area]')?.getAttribute('data-area'),
    ).toBe('reset');
    expect(focus.hasAttribute('disabled')).toBe(true);
    await userEvent.click(focus);
    expect(onFocusArea).not.toHaveBeenCalled();
  });

  it('#268 with a selected area "Zaměřit oblast" flies to it, once per press', async () => {
    const onFocusArea = vi.fn();
    await setup({ onFocusArea, canFocusArea: true });
    const focus = screen.getByRole('button', { name: 'Zaměřit oblast' });
    expect(focus.hasAttribute('disabled')).toBe(false);
    await userEvent.click(focus);
    focus.focus();
    await userEvent.keyboard('{Enter}');
    expect(onFocusArea).toHaveBeenCalledTimes(2);
  });

  it('#268 fullscreen sits next to the panel toggle and stays there when the panel is folded', async () => {
    const onToggle = vi.fn();
    // #280: reachable from the start, without opening the panel.
    await setup({ fullscreen: { active: false, onToggle } }, { open: false });
    const button = screen.getByRole('button', { name: 'Celá obrazovka' });
    expect(screen.getByTestId('camera-pad').contains(button)).toBe(false);
    expect(button.closest('[hidden]')).toBeNull();
    await userEvent.click(button);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('#268 in fullscreen the same button is named "Ukončit celou obrazovku"', async () => {
    await setup({ fullscreen: { active: true, onToggle: vi.fn() } });
    expect(screen.getByRole('button', { name: 'Ukončit celou obrazovku' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Celá obrazovka' })).toBeNull();
  });

  it('#268 tooltips name the keyboard shortcut, and every button declares it (aria-keyshortcuts)', async () => {
    await setup({ fullscreen: { active: false, onToggle: vi.fn() }, onFocusArea: vi.fn(), canFocusArea: true });
    const expected: Record<string, [string, string]> = {
      'Otočit nahoru': ['Otočit nahoru (↑)', 'ArrowUp'],
      Přiblížit: ['Přiblížit (+)', 'Plus'],
      Oddálit: ['Oddálit (−)', 'Minus'],
      'Výchozí pohled': ['Výchozí pohled (R)', 'R'],
      'Otočit vlevo': ['Otočit vlevo (←)', 'ArrowLeft'],
      'Zaměřit oblast': ['Zaměřit oblast (O)', 'O'],
      'Celá obrazovka': ['Celá obrazovka (F)', 'F'],
    };
    for (const [name, [tip, keys]] of Object.entries(expected)) {
      const button = screen.getByRole('button', { name });
      expect(tipOf(button), name).toBe(tip);
      expect(button.getAttribute('aria-keyshortcuts'), name).toBe(keys);
    }
    // #280: in the pan mode the same button names the pan key; the switch itself has no key (Shift is the switch).
    await userEvent.click(panMode());
    const pan = screen.getByRole('button', { name: 'Posunout vlevo' });
    expect(tipOf(pan)).toBe('Posunout vlevo (Shift + ←)');
    expect(pan.getAttribute('aria-keyshortcuts')).toBe('Shift+ArrowLeft');
    expect(tipOf(panMode())).toBe('Posun místo otáčení');
    expect(panMode().hasAttribute('aria-keyshortcuts')).toBe(false);
  });

  it('#268 keyboard only: Tab walks every control once in visual order and leaves the panel (no trap)', async () => {
    const user = userEvent.setup();
    await setup({ fullscreen: { active: false, onToggle: vi.fn() }, onFocusArea: vi.fn(), canFocusArea: false });
    (document.activeElement as HTMLElement | null)?.blur();
    const seen: string[] = [];
    for (let i = 0; i < 40; i++) {
      await user.tab();
      const el = document.activeElement as HTMLElement;
      const name = el.getAttribute('aria-label') ?? el.textContent ?? '';
      seen.push(name);
      if (name === 'Za panelem') break;
    }
    expect(seen).toEqual([
      'Skrýt ovládání modelu',
      'Celá obrazovka',
      'Oddálit',
      'Otočit nahoru',
      'Přiblížit',
      'Otočit vlevo',
      'Posun místo otáčení',
      'Otočit vpravo',
      'Výchozí pohled',
      'Otočit dolů',
      // "Zaměřit oblast" is disabled without an area: skipped, not a dead stop.
      'Za panelem',
    ]);
    // And back: Shift+Tab from after the panel returns into it.
    await user.tab({ shift: true });
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Otočit dolů');
  });

  it('#280 closed, Tab walks the toggle and fullscreen only and leaves (the folded pad is no tab stop)', async () => {
    const user = userEvent.setup();
    await setup({ fullscreen: { active: false, onToggle: vi.fn() } }, { open: false });
    const seen: string[] = [];
    for (let i = 0; i < 10; i++) {
      await user.tab();
      const el = document.activeElement as HTMLElement;
      seen.push(el.getAttribute('aria-label') ?? el.textContent ?? '');
      if (seen.at(-1) === 'Za panelem') break;
    }
    expect(seen).toEqual(['Zobrazit ovládání modelu', 'Celá obrazovka', 'Za panelem']);
  });

  it('#268 stylesheet: on a phone the folded bar is a row (toggle + fullscreen), opened a column beside the one 3 × 3 pad', () => {
    const css = readFileSync(path.join(import.meta.dirname, '../../src/react/ModelViewer.module.css'), 'utf8');
    const narrow = css.slice(css.indexOf('@media (width < 40rem)'));
    expect(/\.controls \{([^}]*)\}/.exec(narrow)?.[1]).toContain('flex-wrap: wrap');
    expect(/\.bar \{([^}]*)\}/.exec(narrow)?.[1]).toContain('flex-flow: row wrap');
    // #280: opened, the bar is a column beside the pad (52 px lower than the bar above the pad).
    expect(/\.controls\[data-open='true'\] \{([^}]*)\}/.exec(narrow)?.[1]).toContain('flex-wrap: nowrap');
    expect(/\.controls\[data-open='true'\] \.bar \{([^}]*)\}/.exec(narrow)?.[1]).toContain('flex-flow: column nowrap');
    // #280: one pad – the second pad and the row that held the two side by side are gone.
    expect(css).not.toContain('.panPad');
    expect(css).not.toContain('.pads');
    expect(/\.pad \{([^}]*)\}/.exec(css)?.[1]).toContain("'reset down focus'");
  });
});

describe('#268 fullscreen (useFullscreen)', () => {
  function stage(native: boolean | 'reject') {
    const element = document.createElement('div');
    document.body.append(element);
    const request = vi.fn(() => {
      if (native === 'reject') return Promise.reject(new Error('denied'));
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: element });
      document.dispatchEvent(new Event('fullscreenchange'));
      return Promise.resolve();
    });
    const exit = vi.fn(() => {
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });
      document.dispatchEvent(new Event('fullscreenchange'));
      return Promise.resolve();
    });
    if (native) Object.assign(element, { requestFullscreen: request });
    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: !!native });
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });
    Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: exit });
    const hook = renderHook(() => {
      const ref = useRef<HTMLElement | null>(element);
      return useFullscreen(ref);
    });
    return { element, request, exit, hook };
  }

  it('#268 uses the Fullscreen API where it exists, and follows the browser leaving it (Esc)', async () => {
    const { request, exit, hook } = stage(true);
    await act(() => hook.result.current.toggle());
    expect(request).toHaveBeenCalledTimes(1);
    expect(hook.result.current).toMatchObject({ active: true, mode: 'native' });

    // The browser's own Esc: only the event tells.
    act(() => {
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });
      document.dispatchEvent(new Event('fullscreenchange'));
    });
    expect(hook.result.current).toMatchObject({ active: false, mode: null });

    await act(() => hook.result.current.toggle());
    await act(() => hook.result.current.toggle());
    expect(exit).toHaveBeenCalledTimes(1);
    expect(hook.result.current.active).toBe(false);
  });

  it('#268 without the API (iPhone Safari) the stage fills the window instead; Esc and the button leave it', async () => {
    const { hook } = stage(false);
    await act(() => hook.result.current.toggle());
    expect(hook.result.current).toMatchObject({ active: true, mode: 'fallback' });
    act(() => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(hook.result.current.active).toBe(false);

    await act(() => hook.result.current.toggle());
    await act(() => hook.result.current.toggle());
    expect(hook.result.current.active).toBe(false);
  });

  it('#268 a refused request (permissions, iframe) falls back too, never an error', async () => {
    const { request, hook } = stage('reject');
    await act(() => hook.result.current.toggle());
    expect(request).toHaveBeenCalledTimes(1);
    expect(hook.result.current).toMatchObject({ active: true, mode: 'fallback' });
  });
});

describe('#268 tooltip placement at the stage edge', () => {
  it('#268 a tooltip at the right edge is moved inside the stage once, with no measure-and-shift feedback loop', async () => {
    // Layout stub: the stage spans 0–300 px, every tooltip is 120 px wide, the "Otočit vpravo" button is centred at
    // 290 px. A tooltip's own box jitters by a fraction of a pixel with its shift (subpixel rounding of the transform,
    // what crashed the viewer on the release with React #185): placement must not depend on it.
    let jitter = 0;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const box = (left: number, right: number) =>
        ({ left, right, top: 0, bottom: 10, width: right - left }) as DOMRect;
      if (this.hasAttribute('data-tip-bounds')) return box(0, 300);
      if (this.hasAttribute('data-tooltip')) {
        const shift = parseFloat(this.style.getPropertyValue('--tip-shift')) || 0;
        jitter = jitter ? 0 : 0.3;
        return box(230 + shift + jitter, 350 + shift + jitter);
      }
      if (this.hasAttribute('data-tip-anchor')) return box(268, 312);
      return box(0, 0);
    });
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-tooltip') ? 120 : 0;
    });
    const { actions: a } = actions();
    await renderWithI18n(
      <div data-tip-bounds="">
        <ViewerControls actions={a} />
      </div>,
    );
    await openPanel();
    const button = await screen.findByRole('button', { name: 'Otočit vpravo' });
    act(() => button.focus());
    const tip = button.closest('[data-tip-anchor]')!.querySelector<HTMLElement>('[data-tooltip]')!;
    expect(tip.hidden).toBe(false);
    // Centred at 290 it would end at 350: moved 50 px left, to end at the stage edge.
    expect(tip.style.getPropertyValue('--tip-shift')).toBe('-50px');
  });
});

describe('#268 fullscreen details (DEVCR m6)', () => {
  function fallbackStage() {
    const page = document.createElement('main');
    const viewer = document.createElement('div');
    const element = document.createElement('div');
    const sibling = document.createElement('p');
    const outside = document.createElement('footer');
    viewer.append(element, sibling);
    page.append(viewer);
    document.body.append(page, outside);
    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: false });
    const hook = renderHook(() => useFullscreen(useRef<HTMLElement | null>(element)));
    return { element, sibling, outside, hook, cleanup: () => (page.remove(), outside.remove()) };
  }

  it('#268 an Escape an inner control already handled (defaultPrevented) does not leave the fallback', async () => {
    const { hook, cleanup } = fallbackStage();
    await act(() => hook.result.current.toggle());
    const handled = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    handled.preventDefault();
    act(() => void document.body.dispatchEvent(handled));
    expect(hook.result.current.mode).toBe('fallback');
    act(() => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(hook.result.current.mode).toBeNull();
    cleanup();
  });

  it('#268 in the fallback the rest of the page is inert and does not scroll; both are restored on leaving', async () => {
    const { hook, sibling, outside, element, cleanup } = fallbackStage();
    document.documentElement.style.overflow = 'auto';
    await act(() => hook.result.current.toggle());
    expect(sibling.hasAttribute('inert')).toBe(true);
    expect(outside.hasAttribute('inert')).toBe(true);
    expect(element.closest('[inert]')).toBeNull();
    expect(document.documentElement.style.overflow).toBe('hidden');
    await act(() => hook.result.current.toggle());
    expect(sibling.hasAttribute('inert')).toBe(false);
    expect(outside.hasAttribute('inert')).toBe(false);
    expect(document.documentElement.style.overflow).toBe('auto');
    cleanup();
  });

  it('#268 a failing exitFullscreen leaves the native mode quietly (no unhandled rejection)', async () => {
    const element = document.createElement('div');
    document.body.append(element);
    Object.assign(element, { requestFullscreen: vi.fn(() => Promise.resolve()) });
    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: true });
    Object.defineProperty(document, 'exitFullscreen', {
      configurable: true,
      value: vi.fn(() => Promise.reject(new Error('not in fullscreen'))),
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const hook = renderHook(() => useFullscreen(useRef<HTMLElement | null>(element)));
    await act(() => hook.result.current.toggle());
    expect(hook.result.current.mode).toBe('native');
    await expect(act(() => hook.result.current.toggle())).resolves.toBeUndefined();
    expect(hook.result.current.mode).toBeNull();
    element.remove();
  });

  it('#268 stylesheet: native fullscreen is styled through data-fullscreen too (Safari’s prefixed API misses :fullscreen)', () => {
    const css = readFileSync(path.join(import.meta.dirname, '../../src/react/ModelViewer.module.css'), 'utf8');
    expect(css).toMatch(/\.fullscreenRoot\[data-fullscreen\] \{/);
    expect(css).toMatch(/\.fullscreenRoot\[data-fullscreen='fallback'\] \{/);
    expect(css).toMatch(/\.stage\[data-fullscreen\] \{/);
    expect(css).not.toMatch(/\S:fullscreen/); // no selector relies on :fullscreen (comments may name it)
    const narrow = css.slice(css.indexOf('@media (width < 40rem)'));
    expect(narrow).toContain('.stage[data-fullscreen] .canvas');
  });
});

describe('#268 tooltip and toggle details (DEVCR m4, coordinator)', () => {
  it('#268 Escape that hides a tooltip is consumed, so it does not also leave fullscreen', async () => {
    await setup();
    const zoomIn = screen.getByRole('button', { name: 'Přiblížit' });
    act(() => zoomIn.focus());
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    act(() => void zoomIn.dispatchEvent(escape));
    expect(escape.defaultPrevented).toBe(true);
    // Nothing shown: Escape is left alone.
    const again = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    act(() => void zoomIn.dispatchEvent(again));
    expect(again.defaultPrevented).toBe(false);
  });

  it('#268 a shown tooltip is placed again when focus changes (the panel may have been laid out anew)', async () => {
    let anchorLeft = 268;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const box = (left: number, right: number) =>
        ({ left, right, top: 0, bottom: 10, width: right - left }) as DOMRect;
      if (this.hasAttribute('data-tip-bounds')) return box(0, 300);
      if (this.hasAttribute('data-tip-anchor')) return box(anchorLeft, anchorLeft + 44);
      return box(0, 0);
    });
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-tooltip') ? 120 : 0;
    });
    const { actions: a } = actions();
    await renderWithI18n(
      <div data-tip-bounds="">
        <ViewerControls actions={a} />
      </div>,
    );
    await openPanel();
    const button = await screen.findByRole('button', { name: 'Otočit vpravo' });
    const tip = button.closest('[data-tip-anchor]')!.querySelector<HTMLElement>('[data-tooltip]')!;
    await hoverAndRest(button); // shown by hover: -50 px at the right edge
    expect(tip.style.getPropertyValue('--tip-shift')).toBe('-50px');
    anchorLeft = 100; // the layout changed (narrow ↔ wide) while it stays shown
    act(() => button.focus());
    expect(tip.style.getPropertyValue('--tip-shift')).toBe('0px');
  });

  it('#280 the panel toggle carries the controller icon in both states; the folded bar of a phone also says it in words', async () => {
    await setup({}, { open: false });
    const toggle = () => screen.getByRole('button', { name: /ovládání modelu/ });
    const icons = () => [...toggle().querySelectorAll('svg')].map((svg) => svg.getAttribute('class'));
    expect(icons()).toHaveLength(1);
    expect(icons()[0]).toContain('lucide-gamepad-2');
    expect(toggle().querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    await userEvent.click(toggle());
    expect(icons()).toHaveLength(1);
    expect(icons()[0]).toContain('lucide-gamepad-2');
    // Not the palette of "Vzhled", and no chevrons left over from the sideways fold.
    expect(toggle().querySelector('.lucide-palette, [class*="lucide-chevron"]')).toBeNull();
    const css = readFileSync(path.join(import.meta.dirname, '../../src/react/ModelViewer.module.css'), 'utf8');
    const narrow = css.slice(css.indexOf('@media (width < 40rem)'));
    // On a phone the folded bar says in words what the icon opens (no hover tooltip on touch, #255); opened, the
    // pad beside it says it.
    expect(/\n {2}\.collapseText \{([^}]*)\}/.exec(narrow)?.[1]).toContain('display: inline');
    expect(/\.controls\[data-open='true'\] \.collapseText \{([^}]*)\}/.exec(narrow)?.[1]).toContain('display: none');
    expect(css).not.toContain('.wideIcon');
    expect(css).not.toContain('.narrowIcon');
  });
});

describe('#452 toggles show their state, the control help sits behind "?"', () => {
  const css = readFileSync(path.join(import.meta.dirname, '../../src/react/ModelViewer.module.css'), 'utf8');
  const block = (selector: string, source = css) => {
    const start = source.indexOf(`${selector} {`);
    return start < 0 ? undefined : source.slice(start + selector.length + 2, source.indexOf('}', start));
  };

  it('the pan switch wears the shared pressed style of the viewer’s toggles; its name stays, the state is aria-pressed', async () => {
    await setup();
    expect(panMode().className).toMatch(/toggle/);
    expect(panMode().getAttribute('aria-pressed')).toBe('false');
    await userEvent.click(panMode());
    expect(panMode().getAttribute('aria-pressed')).toBe('true');
    expect(panMode().getAttribute('aria-label')).toBe('Posun místo otáčení');
    // Buttons that are no toggle (no aria-pressed) do not get it.
    expect(screen.getByRole('button', { name: 'Přiblížit' }).className).not.toMatch(/toggle/);
  });

  it('stylesheet: pressed is filled navy (hovered too), and in forced colours it is the system highlight, not a hue', () => {
    expect(block(".toggle[aria-pressed='true']")).toMatch(/background: var\(--mish-color-navy\);/);
    expect(block(".toggle[aria-pressed='true']")).toMatch(/color: var\(--mish-color-on-navy\);/);
    // The secondary/quiet button's hover background must not wash the pressed fill out.
    expect(css).toMatch(
      /\.toggle\[aria-pressed='true'\]\[data-hovered\],\s*\.toggle\[aria-pressed='true'\]\[data-pressed\] \{[^}]*background: var\(--mish-color-navy-strong\);/,
    );
    const forced = css.slice(css.indexOf('@media (forced-colors: active)'));
    expect(css).toContain('@media (forced-colors: active)');
    const pressed = block(".toggle[aria-pressed='true']", forced);
    expect(pressed).toContain('forced-color-adjust: none');
    expect(pressed).toMatch(/background: highlight;/);
    expect(pressed).toMatch(/color: highlighttext;/);
    // The old one-off rule of the pan switch is gone (one shared style).
    expect(css).not.toContain(".padButton[aria-pressed='true']");
  });

  it('with help, a "?" button named "Nápověda k ovládání" sits in the bar after fullscreen and opens the help text', async () => {
    const user = userEvent.setup();
    await setup(
      { fullscreen: { active: false, onToggle: vi.fn() }, help: { content: 'Šipky otáčejí modelem.' } },
      { open: false },
    );
    const help = screen.getByRole('button', { name: 'Nápověda k ovládání' });
    const bar = screen.getByRole('button', { name: 'Celá obrazovka' }).closest('[data-tip-anchor]')!.parentElement!;
    expect(bar.contains(help)).toBe(true);
    // Inside the camera panel, which the area labels' layout keeps clear of (#451).
    expect(help.closest('[data-callout-obstacle]')).not.toBeNull();
    expect(help.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(help.getAttribute('aria-expanded')).toBe('false');
    await user.click(help);
    expect(help.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(help.getAttribute('aria-controls')!)?.textContent).toBe('Šipky otáčejí modelem.');
    // Tab order: the toggle, fullscreen, help.
    const names = [...bar.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
    expect(names).toEqual(['Zobrazit ovládání modelu', 'Celá obrazovka', 'Nápověda k ovládání']);
  });

  it('without help there is no "?" button (the bar stays as it was)', async () => {
    await setup({}, { open: false });
    expect(screen.queryByRole('button', { name: 'Nápověda k ovládání' })).toBeNull();
  });

  it('QA D2: the folded toggle shows a short word that is part of its name (label in name), so three buttons fit 320 px', async () => {
    await setup({ fullscreen: { active: false, onToggle: vi.fn() }, help: { content: 'Nápověda' } }, { open: false });
    const toggle = screen.getByRole('button', { name: 'Zobrazit ovládání modelu' });
    const word = toggle.querySelector('[class*="collapseText"]')!.textContent!;
    expect(word).toBe('Ovládání');
    expect(toggle.getAttribute('aria-label')!.toLowerCase()).toContain(word.toLowerCase());
  });

  it('stylesheet: the word is never cut; a bar too wide for the stage takes a second line instead (#720)', () => {
    const css = readFileSync(path.join(import.meta.dirname, '../../src/react/ModelViewer.module.css'), 'utf8');
    expect(css).not.toMatch(/\.collapseText \{[^}]*(ellipsis|nowrap)/);
    expect(css).toMatch(/\.collapseText \{[^}]*overflow-wrap: anywhere;/);
  });
});
