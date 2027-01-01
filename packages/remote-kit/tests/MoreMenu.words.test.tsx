// A menu that says what it offers (QZ-052, "Přidat otázku"): the button shows its own words, before and after the menu
// loads, and a full list disables it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MoreMenu } from '../src/MoreMenu';

afterEach(cleanup);

describe('MoreMenu with its own words', () => {
  const run = vi.fn();
  const menu = (isDisabled?: boolean) => (
    <MoreMenu label="Přidat otázku" text="Přidat otázku" isDisabled={isDisabled} actions={[{ label: 'Typ', run }]} />
  );

  it('shows the words and runs the chosen action', async () => {
    render(menu());
    const button = screen.getByRole('button', { name: 'Přidat otázku' });
    expect(button.textContent).toBe('Přidat otázku');
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Typ' }));
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    expect(screen.getByRole('button', { name: 'Přidat otázku' }).textContent).toContain('Přidat otázku');
  });

  it('is disabled when nothing more can be added', () => {
    render(menu(true));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Přidat otázku' }).disabled).toBe(true);
  });
});
