import { screen } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';

/** The area combobox of the viewer (#243), by its label. */
export const areaCombobox = () => screen.getByRole('combobox', { name: 'Oblasti modelu' });

/** Chooses an area in the combobox the way a mouse user does: open the list, click the option. */
export async function chooseArea(user: UserEvent, name: string): Promise<void> {
  await user.click(areaCombobox());
  await user.click(screen.getByRole('option', { name }));
}

/** The names of the options the combobox offers now (opens the list if needed). */
export async function offeredAreaNames(user: UserEvent): Promise<string[]> {
  const box = screen.queryByRole('combobox', { name: 'Oblasti modelu' });
  if (!box) return [];
  if (box.getAttribute('aria-expanded') !== 'true') await user.click(box);
  return screen.queryAllByRole('option').map((option) => option.textContent ?? '');
}

/** The option marked as chosen (`aria-selected`), or `null`. */
export const chosenOption = (): string | null =>
  document.querySelector('[role="option"][aria-selected="true"]')?.textContent ?? null;
