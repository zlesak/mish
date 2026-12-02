import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { CameraActions } from '../scene/CameraActions';
import { renderWithI18n } from '../test/i18n';
import { NARROW_QUERY, ViewerControls } from './ViewerControls';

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
    reset: track('reset'),
  };
  return { actions: a, calls };
}

async function setup() {
  const { actions: a, calls } = actions();
  const onMaskOpacityChange = vi.fn();
  const onBackgroundChange = vi.fn();
  await renderWithI18n(
    <ViewerControls
      actions={a}
      maskOpacity={0.5}
      onMaskOpacityChange={onMaskOpacityChange}
      onBackgroundChange={onBackgroundChange}
    />,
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
  'Vycentrovat kameru na model',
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

    await userEvent.click(screen.getByRole('button', { name: 'Vycentrovat kameru na model' }));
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
      'Vycentrovat kameru na model',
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
      expect(tip?.textContent).toBe(name);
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
      // Open on a phone: the pad and the appearance button side by side, not stacked.
      expect(/\.panel \{([^}]*)\}/.exec(narrow)?.[1]).toContain('grid-template-columns: auto auto');
    });
  });
});
