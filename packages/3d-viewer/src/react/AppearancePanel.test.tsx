import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithI18n } from '../test/i18n';
import { AppearancePanel } from './AppearancePanel';

// VUI: "Vzhled" left the control panel for its own panel on the left edge of the stage, folded by default. The
// behaviour of its fields is the one ported from the old GUIManager (moved here from ViewerControls.test).

async function setup() {
  const onMaskOpacityChange = vi.fn();
  const onBackgroundChange = vi.fn();
  await renderWithI18n(
    <AppearancePanel
      maskOpacity={0.5}
      onMaskOpacityChange={onMaskOpacityChange}
      onBackgroundChange={onBackgroundChange}
    />,
  );
  const toggle = screen.getByRole('button', { name: 'Zobrazit vzhled' });
  return { onMaskOpacityChange, onBackgroundChange, toggle };
}

describe('VUI appearance panel', () => {
  it('starts folded; its toggle says whether it is open and which panel it opens', async () => {
    const { toggle } = await setup();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    const panel = document.getElementById(toggle.getAttribute('aria-controls')!)!;
    expect(panel.hidden).toBe(true);

    await userEvent.click(toggle);
    const hide = screen.getByRole('button', { name: 'Skrýt vzhled' });
    expect(hide).toBe(toggle);
    expect(hide.getAttribute('aria-expanded')).toBe('true');
    expect(panel.hidden).toBe(false);
    expect(screen.getByRole('group', { name: 'Vzhled scény' })).toBe(panel);

    await userEvent.click(hide);
    expect(panel.hidden).toBe(true);
  });

  it('the toggle is an icon button with a tooltip and a hidden glyph', async () => {
    const { toggle } = await setup();
    expect(toggle.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    const tip = toggle.closest('[data-tip-anchor]')?.querySelector<HTMLElement>('[data-tooltip]');
    expect(tip?.textContent).toBe('Zobrazit vzhled');
  });

  it('reports the opacity change (the slider is the transparency)', async () => {
    const { onMaskOpacityChange, toggle } = await setup();
    await userEvent.click(toggle);
    fireEvent.change(screen.getByLabelText('Průhlednost zvýraznění'), { target: { value: '30' } });
    // 30 % transparent = 0.7 opacity (as window.THREEJS_MASK_OPACITY was).
    expect(onMaskOpacityChange).toHaveBeenCalledWith(0.7);
  });

  it('reports background changes and shows the field that belongs to the choice', async () => {
    const { onBackgroundChange, toggle } = await setup();
    await userEvent.click(toggle);
    const select = screen.getByLabelText('Pozadí');

    expect(screen.queryByLabelText('Barva pozadí')).toBeNull();

    await userEvent.selectOptions(select, 'color');
    expect(onBackgroundChange).toHaveBeenLastCalledWith({ type: 'color', value: '#000000' });
    fireEvent.change(screen.getByLabelText('Barva pozadí'), { target: { value: '#112233' } });
    expect(onBackgroundChange).toHaveBeenLastCalledWith({ type: 'color', value: '#112233' });

    await userEvent.selectOptions(select, 'default');
    expect(onBackgroundChange).toHaveBeenLastCalledWith(null);
    expect(screen.queryByLabelText('Barva pozadí')).toBeNull();
  });

  it('#280 the background is the default or a colour: no image choice and no file field', async () => {
    const { onBackgroundChange, toggle } = await setup();
    await userEvent.click(toggle);
    const select = screen.getByLabelText<HTMLSelectElement>('Pozadí');
    expect([...select.options].map((option) => [option.value, option.textContent])).toEqual([
      ['default', 'Výchozí'],
      ['color', 'Barva'],
    ]);
    await userEvent.selectOptions(select, 'color');
    const panel = screen.getByRole('group', { name: 'Vzhled scény' });
    expect(panel.querySelector('input[type="file"]')).toBeNull();
    expect(onBackgroundChange.mock.calls.every(([spec]) => spec === null || spec.type === 'color')).toBe(true);
  });

  it('every field is attached to its own label', async () => {
    const { toggle } = await setup();
    await userEvent.click(toggle);
    expect(screen.getByLabelText('Průhlednost zvýraznění').tagName).toBe('INPUT');
    expect(screen.getByLabelText('Pozadí').tagName).toBe('SELECT');
    await userEvent.selectOptions(screen.getByLabelText('Pozadí'), 'color');
    expect(screen.getByLabelText('Barva pozadí').getAttribute('type')).toBe('color');
  });
});
