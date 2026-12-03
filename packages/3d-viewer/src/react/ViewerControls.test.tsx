import { act, fireEvent, renderHook, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { CameraActions } from '../scene/CameraActions';
import { renderWithI18n } from '../test/i18n';
import { useRef } from 'react';
import { useFullscreen } from './fullscreen';
import { NARROW_QUERY, ViewerControls, type ViewerControlsProps } from './ViewerControls';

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

async function setup(props: Partial<ViewerControlsProps> = {}) {
  const { actions: a, calls } = actions();
  const onMaskOpacityChange = vi.fn();
  const onBackgroundChange = vi.fn();
  await renderWithI18n(
    <>
      <ViewerControls
        actions={a}
        maskOpacity={0.5}
        onMaskOpacityChange={onMaskOpacityChange}
        onBackgroundChange={onBackgroundChange}
        {...props}
      />
      <button type="button">Za panelem</button>
    </>,
  );
  const pad = await screen.findByTestId('camera-pad');
  return { actions: a, calls, onMaskOpacityChange, onBackgroundChange, pad };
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

describe('ViewerControls (old GUIManager)', () => {
  it('collapses and expands the panel and reports the opacity change', async () => {
    const { onMaskOpacityChange } = await setup();
    const toggle = screen.getByRole('button', { name: 'Skrýt ovládání modelu' });

    await userEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Zobrazit ovládání modelu' })).toHaveProperty('ariaExpanded', 'false');
    expect(screen.queryByRole('button', { name: 'Přiblížit' })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Zobrazit ovládání modelu' }));
    expect(screen.getByTestId('camera-pad')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Zobrazit vzhled' }));
    const slider = screen.getByLabelText('Průhlednost zvýraznění');
    fireEvent.change(slider, { target: { value: '30' } });
    // The slider is the transparency: 30 % transparent = 0.7 opacity (as window.THREEJS_MASK_OPACITY was).
    expect(onMaskOpacityChange).toHaveBeenCalledWith(0.7);
  });

  it('reports background changes and shows the field that belongs to the choice', async () => {
    const { onBackgroundChange } = await setup();
    await userEvent.click(screen.getByRole('button', { name: 'Zobrazit vzhled' }));
    const select = screen.getByLabelText('Pozadí');

    expect(screen.queryByLabelText('Barva pozadí')).toBeNull();
    expect(screen.queryByLabelText('Obrázek pozadí')).toBeNull();

    await userEvent.selectOptions(select, 'color');
    expect(onBackgroundChange).toHaveBeenLastCalledWith({ type: 'color', value: '#000000' });
    fireEvent.change(screen.getByLabelText('Barva pozadí'), { target: { value: '#112233' } });
    expect(onBackgroundChange).toHaveBeenLastCalledWith({ type: 'color', value: '#112233' });

    await userEvent.selectOptions(select, 'default');
    expect(onBackgroundChange).toHaveBeenLastCalledWith(null);

    await userEvent.selectOptions(select, 'image');
    expect(screen.getByLabelText('Obrázek pozadí')).toBeTruthy();
  });

  it('reads a background image upload as a data URL', async () => {
    const { onBackgroundChange } = await setup();
    await userEvent.click(screen.getByRole('button', { name: 'Zobrazit vzhled' }));
    await userEvent.selectOptions(screen.getByLabelText('Pozadí'), 'image');

    await userEvent.upload(screen.getByLabelText('Obrázek pozadí'), new File(['x'], 'bg.png', { type: 'image/png' }));

    await vi.waitFor(() =>
      expect(onBackgroundChange).toHaveBeenLastCalledWith({
        type: 'image',
        value: expect.stringMatching(/^data:image\/png;base64,/),
      }),
    );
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
    expect(within(pad).getAllByRole('button')).toHaveLength(7);
  });

  it('the collapse control and the appearance panel say whether they are open', async () => {
    await setup();
    const toggle = screen.getByRole('button', { name: 'Skrýt ovládání modelu' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await userEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Zobrazit ovládání modelu' }).getAttribute('aria-expanded')).toBe(
      'false',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Zobrazit ovládání modelu' }));

    const appearance = screen.getByRole('button', { name: 'Zobrazit vzhled' });
    expect(appearance.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(appearance);
    expect(screen.getByRole('button', { name: 'Skrýt vzhled' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('every field in the appearance panel is attached to its own label', async () => {
    await setup();
    await userEvent.click(screen.getByRole('button', { name: 'Zobrazit vzhled' }));
    expect(screen.getByLabelText('Průhlednost zvýraznění').tagName).toBe('INPUT');
    expect(screen.getByLabelText('Pozadí').tagName).toBe('SELECT');
    await userEvent.selectOptions(screen.getByLabelText('Pozadí'), 'color');
    expect(screen.getByLabelText('Barva pozadí').getAttribute('type')).toBe('color');
    await userEvent.selectOptions(screen.getByLabelText('Pozadí'), 'image');
    expect(screen.getByLabelText('Obrázek pozadí').getAttribute('type')).toBe('file');
  });

  it('before the scene exists the pad does nothing; once it exists the same buttons drive it', async () => {
    // Replaces the old "says which keys work" test, which moved with the hint to ModelViewer (canvas description).
    const { actions: a, calls } = actions();
    const props = { maskOpacity: 0.5, onMaskOpacityChange: vi.fn(), onBackgroundChange: vi.fn() };
    const view = await renderWithI18n(<ViewerControls actions={null} {...props} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Přiblížit' }));
    expect(calls).toEqual([]);

    view.rerender(<ViewerControls actions={a} {...props} />);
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
      'Výchozí pohled',
      'Otočit vpravo',
      'Otočit dolů',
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
    await userEvent.hover(zoomIn);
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
    const css = readFileSync(path.join(import.meta.dirname, 'ModelViewer.module.css'), 'utf8');
    const swatch = /\.swatch \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(swatch).toContain('inline-size: 1rem');
    expect(swatch).toContain('block-size: 1rem');
    expect(swatch).not.toContain('border-radius');
  });

  it('pad buttons are 44 px targets laid out as a 3 × 3 grid (stylesheet)', () => {
    const css = readFileSync(path.join(import.meta.dirname, 'ModelViewer.module.css'), 'utf8');
    const pad = /\.pad \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(pad).toContain('grid-template-columns: repeat(3, var(--mish-size-target-min))');
    expect(pad).toContain('grid-auto-rows: var(--mish-size-target-min)');
  });

  describe('#255 phone (narrow screen, 40rem as the viewer layout)', () => {
    const screenWidth = (narrow: boolean) =>
      vi.stubGlobal(
        'matchMedia',
        vi.fn((query: string) => ({
          matches: query === NARROW_QUERY ? narrow : false,
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        })),
      );

    it('starts collapsed on a phone, so the model gets the space; the toggle opens the pad', async () => {
      screenWidth(true);
      await setup();
      const toggle = screen.getByRole('button', { name: 'Zobrazit ovládání modelu' });
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(screen.getByTestId('camera-pad').closest('[hidden]')).not.toBeNull();
      await userEvent.click(toggle);
      expect(screen.getByTestId('camera-pad').closest('[hidden]')).toBeNull();
      expect(screen.getByRole('button', { name: 'Skrýt ovládání modelu' }).getAttribute('aria-expanded')).toBe('true');
      vi.unstubAllGlobals();
    });

    it('pressing the toggle hides its tooltip (its name and size change; no stale, re-measured tooltip)', async () => {
      screenWidth(true);
      await setup();
      const toggle = screen.getByRole('button', { name: 'Zobrazit ovládání modelu' });
      await userEvent.hover(toggle);
      const tip = () =>
        screen
          .getByRole('button', { name: /ovládání modelu/ })
          .closest('[data-tip-anchor]')!
          .querySelector('[data-tooltip]') as HTMLElement;
      expect(tip().hidden).toBe(false);
      await userEvent.click(toggle);
      expect(tip().hidden).toBe(true);
      vi.unstubAllGlobals();
    });

    it('starts open on a wide screen, as before', async () => {
      screenWidth(false);
      await setup();
      expect(screen.getByTestId('camera-pad').closest('[hidden]')).toBeNull();
      vi.unstubAllGlobals();
    });

    it('stylesheet: on a phone the scene is a full-width square below 70 % of the screen height, the controls below it', () => {
      const css = readFileSync(path.join(import.meta.dirname, 'ModelViewer.module.css'), 'utf8');
      const narrow = css.slice(css.indexOf('@media (width < 40rem)'));
      const canvas = /\.canvas \{([^}]*)\}/.exec(narrow)?.[1] ?? '';
      expect(canvas).toContain('aspect-ratio: 1');
      expect(canvas).toContain('max-block-size: 70vh');
      expect(/\.controls \{([^}]*)\}/.exec(narrow)?.[1]).toContain('grid-area: below');
      // Open on a phone: the two pads side by side (#268: the panel wraps below the bar at full width).
      expect(/\.pads \{([^}]*)\}/.exec(css)?.[1]).toContain('display: flex');
    });
  });
});

describe('#268 control panel', () => {
  const tipOf = (button: HTMLElement) =>
    button.closest('[data-tip-anchor]')?.querySelector<HTMLElement>('[data-tooltip]')?.textContent;

  it('#268 the pan pad pans in all four directions, held buttons repeat', async () => {
    const { calls } = await setup();
    const pan = screen.getByTestId('pan-pad');
    expect(screen.getByRole('group', { name: 'Posun' })).toBe(pan);
    for (const name of ['Posunout nahoru', 'Posunout vlevo', 'Posunout vpravo', 'Posunout dolů']) {
      await userEvent.click(within(pan).getByRole('button', { name }));
    }
    expect(calls).toEqual(['panUp', 'panLeft', 'panRight', 'panDown']);

    const user = userEvent.setup();
    const up = within(pan).getByRole('button', { name: 'Posunout nahoru' });
    await user.pointer({ keys: '[MouseLeft>]', target: up });
    await new Promise((resolve) => setTimeout(resolve, 450));
    await user.pointer({ keys: '[/MouseLeft]', target: up });
    expect(calls.filter((c) => c === 'panUp').length).toBeGreaterThan(2);
  });

  it('#268 the preset views show the model from the front, side, top and back', async () => {
    const { calls } = await setup();
    const views = screen.getByRole('group', { name: 'Předvolené pohledy' });
    for (const name of ['Zepředu', 'Zboku', 'Shora', 'Zezadu']) {
      await userEvent.click(within(views).getByRole('button', { name }));
    }
    expect(calls).toEqual(['view:front', 'view:side', 'view:top', 'view:back']);
  });

  it('#268 "Zaměřit oblast" sits in the middle of the pan pad, level with "Výchozí pohled", disabled without an area', async () => {
    const onFocusArea = vi.fn();
    await setup({ onFocusArea, canFocusArea: false });
    const focus = screen.getByRole('button', { name: 'Zaměřit oblast' });
    expect(focus.closest('[data-area]')?.getAttribute('data-area')).toBe('focus');
    expect(within(screen.getByTestId('pan-pad')).getByRole('button', { name: 'Zaměřit oblast' })).toBe(focus);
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
    await setup({ fullscreen: { active: false, onToggle } });
    await userEvent.click(screen.getByRole('button', { name: 'Skrýt ovládání modelu' }));
    const button = screen.getByRole('button', { name: 'Celá obrazovka' });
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
      'Posunout vlevo': ['Posunout vlevo (Shift + ←)', 'Shift+ArrowLeft'],
      'Zaměřit oblast': ['Zaměřit oblast (O)', 'O'],
      Zepředu: ['Zepředu (P)', 'P'],
      Zboku: ['Zboku (B)', 'B'],
      Shora: ['Shora (H)', 'H'],
      Zezadu: ['Zezadu (Z)', 'Z'],
      'Celá obrazovka': ['Celá obrazovka (F)', 'F'],
    };
    for (const [name, [tip, keys]] of Object.entries(expected)) {
      const button = screen.getByRole('button', { name });
      expect(tipOf(button), name).toBe(tip);
      expect(button.getAttribute('aria-keyshortcuts'), name).toBe(keys);
    }
  });

  it('#268 keyboard only: Tab walks every control once in visual order and leaves the panel (no trap)', async () => {
    const user = userEvent.setup();
    await setup({ fullscreen: { active: false, onToggle: vi.fn() }, onFocusArea: vi.fn(), canFocusArea: false });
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
      'Výchozí pohled',
      'Otočit vpravo',
      'Otočit dolů',
      'Posunout nahoru',
      'Posunout vlevo',
      // "Zaměřit oblast" is disabled without an area: skipped, not a dead stop.
      'Posunout vpravo',
      'Posunout dolů',
      'Zepředu',
      'Zboku',
      'Shora',
      'Zezadu',
      'Zobrazit vzhled',
      'Za panelem',
    ]);
    // And back: Shift+Tab from after the panel returns into it.
    await user.tab({ shift: true });
    expect(document.activeElement?.textContent).toBe('Zobrazit vzhled');
  });

  it('#268 on a narrow screen the panel starts folded to one bar: the toggle and fullscreen, nothing else visible', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({ matches: query === NARROW_QUERY, media: query, addEventListener: vi.fn() })),
    );
    await setup({ fullscreen: { active: false, onToggle: vi.fn() } });
    const group = screen.getByRole('group', { name: 'Ovládání modelu' });
    const visible = within(group)
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label'));
    expect(visible).toEqual(['Zobrazit ovládání modelu', 'Celá obrazovka']);
  });

  it('#268 the panel holds pan pad and views in the same panel the toggle folds', async () => {
    await setup();
    await userEvent.click(screen.getByRole('button', { name: 'Skrýt ovládání modelu' }));
    expect(screen.getByTestId('pan-pad').closest('[hidden]')).not.toBeNull();
    expect(screen.queryByRole('group', { name: 'Předvolené pohledy' })).toBeNull();
  });

  it('#268 stylesheet: on a phone the bar (toggle + fullscreen) wraps above the full-width panel; pads are 44 px grids', () => {
    const css = readFileSync(path.join(import.meta.dirname, 'ModelViewer.module.css'), 'utf8');
    const narrow = css.slice(css.indexOf('@media (width < 40rem)'));
    expect(/\.controls \{([^}]*)\}/.exec(narrow)?.[1]).toContain('flex-wrap: wrap');
    expect(/\.panel \{([^}]*)\}/.exec(narrow)?.[1]).toContain('flex-basis: 100%');
    expect(/\.bar \{([^}]*)\}/.exec(narrow)?.[1]).toContain('flex-direction: row');
    const pan = /\.panPad \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(pan).toContain('grid-template-columns: repeat(3, var(--mish-size-target-min))');
    expect(pan).toContain('grid-auto-rows: var(--mish-size-target-min)');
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
    // Layout stub: the stage spans 0–300 px, every tooltip is 120 px wide, the "Posunout vpravo" button is centred at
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
        <ViewerControls actions={a} maskOpacity={0.5} onMaskOpacityChange={vi.fn()} onBackgroundChange={vi.fn()} />
      </div>,
    );
    const button = await screen.findByRole('button', { name: 'Posunout vpravo' });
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
    const css = readFileSync(path.join(import.meta.dirname, 'ModelViewer.module.css'), 'utf8');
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
        <ViewerControls actions={a} maskOpacity={0.5} onMaskOpacityChange={vi.fn()} onBackgroundChange={vi.fn()} />
      </div>,
    );
    const button = await screen.findByRole('button', { name: 'Posunout vpravo' });
    const tip = button.closest('[data-tip-anchor]')!.querySelector<HTMLElement>('[data-tooltip]')!;
    await userEvent.hover(button); // shown by hover: -50 px at the right edge
    expect(tip.style.getPropertyValue('--tip-shift')).toBe('-50px');
    anchorLeft = 100; // the layout changed (narrow ↔ wide) while it stays shown
    act(() => button.focus());
    expect(tip.style.getPropertyValue('--tip-shift')).toBe('0px');
  });

  it('#268 the panel toggle shows a fold-up chevron while open and a fold-down one while folded (phones: panel below)', async () => {
    await setup();
    const toggle = () => screen.getByRole('button', { name: /ovládání modelu/ });
    const narrowIcon = () => toggle().querySelector('[data-narrow-icon]');
    expect(narrowIcon()?.classList.contains('lucide-chevron-up')).toBe(true);
    await userEvent.click(toggle());
    expect(narrowIcon()?.classList.contains('lucide-chevron-down')).toBe(true);
    const css = readFileSync(path.join(import.meta.dirname, 'ModelViewer.module.css'), 'utf8');
    const narrow = css.slice(css.indexOf('@media (width < 40rem)'));
    // On a phone the toggle always says in words what it does, open or folded.
    expect(/\n {2}\.collapseText \{([^}]*)\}/.exec(narrow)?.[1]).toContain('display: inline');
  });
});
