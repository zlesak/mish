import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { MenuButton } from '../../../src/primitives/Menu/Menu';

describe('MenuButton', () => {
  it('#994: the keys of an item stand beside it and are not part of its name', async () => {
    render(
      <MenuButton items={[{ id: 'up', label: 'Posunout nahoru', shortcut: 'Alt ↑' }]} openOnMount>
        Akce
      </MenuButton>,
    );
    const item = await screen.findByRole('menuitem', { name: 'Posunout nahoru' });
    expect(item.textContent).toContain('Alt ↑');
    expect(item.getAttribute('aria-describedby')).toBeTruthy();
  });

  it('#994: the trigger takes an id and a class, for a caller whose trigger is more than a word', () => {
    render(
      <MenuButton items={[]} id="t" className="tile">
        Model
      </MenuButton>,
    );
    const trigger = screen.getByRole('button', { name: 'Model' });
    expect(trigger.id).toBe('t');
    expect(trigger.classList.contains('tile')).toBe(true);
  });

  it('openOnMount opens the menu with focus on the first item (lazy trigger in the shell header)', async () => {
    render(
      <MenuButton
        items={[
          { id: 'a', label: 'První' },
          { id: 'b', label: 'Druhá' },
        ]}
        openOnMount
      >
        Účet
      </MenuButton>,
    );
    const first = await screen.findByRole('menuitem', { name: 'První' });
    expect(document.activeElement).toBe(first);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    // React Aria restores focus on the next frame.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Účet' })));
  });

  it('defaultOpen alone does not focus an item (stories keep their snapshots)', async () => {
    render(
      <MenuButton items={[{ id: 'a', label: 'První' }]} defaultOpen>
        Účet
      </MenuButton>,
    );
    const first = await screen.findByRole('menuitem', { name: 'První' });
    expect(document.activeElement).not.toBe(first);
  });
});
