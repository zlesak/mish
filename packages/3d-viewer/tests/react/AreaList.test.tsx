import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { areaCombobox, chooseArea, chosenOption, offeredAreaNames } from '../areas';
import { renderWithI18n } from '../i18n';
import type { ViewerArea } from '../../src/react/areas';
import { ModelViewer, type ModelViewerProps } from '../../src/react/ModelViewer';

// #243, #668: the areas are chosen in a list with a search that stays open in the panel of the scene. ARIA 1.2 combobox
// with list autocomplete: the focus stays in the text box, ↓/↑ move the active option, Enter chooses.

const areas: ViewerArea[] = [
  { textureId: 'mask', color: '#ff0000', label: 'Hlavice' },
  { textureId: 'mask', color: '#00ff00', label: 'Krček' },
  { textureId: 'mask', color: '#0000ff', label: 'Velký chocholík' },
];

const viewer = (props: Partial<ModelViewerProps> = {}) => (
  <ModelViewer models={[]} activeModelId={null} areas={areas} detectWebGL2={() => false} {...props} />
);

describe('#243 area combobox', () => {
  it('is a labelled combobox over a listbox that is always open', async () => {
    await renderWithI18n(viewer());
    const box = areaCombobox();
    expect(box.getAttribute('aria-expanded')).toBe('true');
    expect(box.getAttribute('aria-autocomplete')).toBe('list');
    const list = document.getElementById(box.getAttribute('aria-controls')!)!;
    expect(list.getAttribute('role')).toBe('listbox');
    expect(
      within(list)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Hlavice', 'Krček', 'Velký chocholík']);
  });

  it('works with the keyboard alone: one Tab stop, ↓/↑ move the active option, Enter chooses and reports it', async () => {
    const user = userEvent.setup();
    const onAreaSelect = vi.fn();
    await renderWithI18n(viewer({ onAreaSelect }));
    await user.tab();
    const box = areaCombobox();
    expect(document.activeElement).toBe(box);

    await user.keyboard('{ArrowDown}');
    const active = () => document.getElementById(box.getAttribute('aria-activedescendant') ?? '')?.textContent;
    expect(active()).toBe('Hlavice');
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
    expect(active()).toBe('Velký chocholík'); // stops at the last option
    await user.keyboard('{ArrowUp}');
    expect(active()).toBe('Krček');
    await user.keyboard('{Enter}');

    expect(onAreaSelect).toHaveBeenCalledWith(areas[1]);
    expect(chosenOption()).toBe('Krček');
    expect(document.activeElement).toBe(box);
    expect(screen.getByText('Vybraná oblast: Krček')).toBeTruthy();
  });

  it('typing filters without case and diacritics and announces the count; Enter takes the first match', async () => {
    const user = userEvent.setup();
    const onAreaSelect = vi.fn();
    await renderWithI18n(viewer({ onAreaSelect }));
    await user.type(areaCombobox(), 'CHOCH');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Velký chocholík']);
    expect(screen.getByText('1 oblast')).toBeTruthy();
    await user.clear(areaCombobox());
    await user.type(areaCombobox(), 'krcek');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Krček']);
    await user.keyboard('{Enter}');
    expect(onAreaSelect).toHaveBeenCalledWith(areas[1]);
  });

  it('a search without a match says so and offers nothing to choose', async () => {
    const user = userEvent.setup();
    const onAreaSelect = vi.fn();
    await renderWithI18n(viewer({ onAreaSelect }));
    await user.type(areaCombobox(), 'xyz');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByText('Hledání neodpovídá žádná oblast.')).toBeTruthy();
    await user.keyboard('{Enter}');
    expect(onAreaSelect).not.toHaveBeenCalled();
  });

  it('Escape empties the search and lists every area again; the selection stays', async () => {
    const user = userEvent.setup();
    const onAreaSelect = vi.fn();
    await renderWithI18n(viewer({ onAreaSelect }));
    await chooseArea(user, 'Hlavice');
    await user.type(areaCombobox(), 'kr');
    await user.keyboard('{Escape}');
    expect((areaCombobox() as HTMLInputElement).value).toBe('');
    expect(await offeredAreaNames(user)).toHaveLength(3);
    expect(chosenOption()).toBe('Hlavice');
    expect(onAreaSelect).toHaveBeenCalledTimes(1);
  });

  it('heads the areas by their textures when they come from more than one, and only then', async () => {
    const two: ViewerArea[] = [
      { textureId: 'a', color: '#ff0000', label: 'Hlavice', textureName: 'Části' },
      { textureId: 'b', color: '#00ff00', label: 'Krček', textureName: 'Plochy' },
    ];
    const groups = () => within(screen.getByRole('listbox', { name: 'Oblasti modelu' })).queryAllByRole('group');
    const first = await renderWithI18n(viewer({ areas: two }));
    expect(groups().map((g) => g.getAttribute('aria-label'))).toEqual(['Části', 'Plochy']);
    expect(within(screen.getByRole('group', { name: 'Plochy' })).getByRole('option').textContent).toBe('Krček');
    // The search goes through every group and hides the empty ones.
    await userEvent.type(areaCombobox(), 'krc');
    expect(groups().map((g) => g.getAttribute('aria-label'))).toEqual(['Plochy']);
    first.unmount();
    await renderWithI18n(viewer({ areas: two.slice(0, 1) }));
    expect(groups()).toEqual([]);
  });

  it('marks the chosen option and deselects only with "Zrušit výběr oblasti"', async () => {
    const user = userEvent.setup();
    const onAreaSelect = vi.fn();
    await renderWithI18n(viewer({ onAreaSelect }));
    expect(screen.queryByRole('button', { name: 'Zrušit výběr oblasti' })).toBeNull();
    await chooseArea(user, 'Krček');
    await user.click(areaCombobox());
    expect(chosenOption()).toBe('Krček');
    // Choosing the chosen area again keeps it (no toggle).
    await user.click(screen.getByRole('option', { name: 'Krček' }));
    expect(onAreaSelect).toHaveBeenLastCalledWith(areas[1]);

    await user.click(screen.getByRole('button', { name: 'Zrušit výběr oblasti' }));
    expect(onAreaSelect).toHaveBeenLastCalledWith(null);
    expect(chosenOption()).toBeNull();
    expect(document.activeElement).toBe(areaCombobox());
  });

  it('letters mode: options are named "Oblast A…" only, never by the label (answer-key rule, #41)', async () => {
    const user = userEvent.setup();
    const lettered: ViewerArea[] = [
      { textureId: 'mask', color: '#ff0000', label: 'KANAREK-1', letter: 'A' },
      { textureId: 'mask', color: '#00ff00', label: 'KANAREK-1', letter: 'B' },
      { textureId: 'mask', color: '#0000ff', label: 'KANAREK-1' },
    ];
    const { container } = await renderWithI18n(viewer({ areas: lettered, areaLabels: 'letters' }));
    expect(await offeredAreaNames(user)).toEqual(['Oblast A', 'Oblast B']);
    await user.type(areaCombobox(), 'KANAREK');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    await user.clear(areaCombobox());
    await chooseArea(user, 'Oblast B');
    expect(container.innerHTML).not.toContain('KANAREK-1');
  });
});
