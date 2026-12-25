import { screen, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';

/** The area combobox of the viewer (#243), by its label. */
export const areaCombobox = () => screen.getByRole('combobox', { name: 'Oblasti modelu' });

/** Chooses an area the way a mouse user does: in the open list of the panel, click the option. */
export async function chooseArea(user: UserEvent, name: string): Promise<void> {
  await user.click(areaCombobox());
  await user.click(screen.getByRole('option', { name }));
}

/** The names of the areas the list offers now. */
export async function offeredAreaNames(_user?: UserEvent): Promise<string[]> {
  const box = screen.queryByRole('combobox', { name: 'Oblasti modelu' });
  if (!box) return [];
  const list = screen.getByRole('listbox', { name: 'Oblasti modelu' });
  return within(list)
    .queryAllByRole('option')
    .map((option) => option.textContent ?? '');
}

/** The area marked as chosen (`aria-selected`) in the list of areas, or `null`. */
export function chosenOption(): string | null {
  const list = screen.queryByRole('listbox', { name: 'Oblasti modelu' });
  return list?.querySelector('[role="option"][aria-selected="true"]')?.textContent ?? null;
}

/** What the row of the selection says (#668), the one announcement of a change. */
export const rowText = (): string => document.querySelector('[data-selection-row] [role="status"]')?.textContent ?? '';
