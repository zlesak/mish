import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AppHeader, type AppHeaderProps } from './AppHeader';

const props: AppHeaderProps = {
  brand: { label: 'MISH', href: '/' },
  navigationLabel: 'Hlavní navigace',
  skipLinkLabel: 'Přeskočit na obsah',
  navItems: [
    { id: 'c', label: 'Kapitoly', href: '/chapters', isCurrent: true },
    { id: 'm', label: 'Modely', href: '/models' },
  ],
  actions: <a href="/profil">Můj profil</a>,
};
const menu = { label: 'Menu', name: 'Menu: navigace a účet' };

describe('AppHeader mobile menu (#61: on a phone everything is behind "Menu")', () => {
  it('without mobileMenu there is no menu button (the header stays as before)', () => {
    render(<AppHeader {...props} />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('the button names what it opens, controls the panel with navigation and actions, and toggles aria-expanded', () => {
    render(<AppHeader {...props} mobileMenu={menu} />);
    const button = screen.getByRole('button', { name: menu.name });
    expect(button.textContent).toBe('Menu');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    const panel = document.getElementById(button.getAttribute('aria-controls')!)!;
    expect(panel.contains(screen.getByRole('navigation', { name: 'Hlavní navigace' }))).toBe(true);
    expect(panel.contains(screen.getByRole('link', { name: 'Můj profil' }))).toBe(true);
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(panel.getAttribute('data-open')).toBe('true');
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('Escape closes the open menu and returns focus to the button', () => {
    render(<AppHeader {...props} mobileMenu={menu} />);
    const button = screen.getByRole('button', { name: menu.name });
    fireEvent.click(button);
    fireEvent.keyDown(screen.getByRole('link', { name: 'Modely' }), { key: 'Escape' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button);
    // Also when the focus is still on the button that opened it.
    fireEvent.click(button);
    fireEvent.keyDown(button, { key: 'Escape' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('following a link closes the menu (the next page starts with it closed)', () => {
    render(<AppHeader {...props} mobileMenu={menu} />);
    const button = screen.getByRole('button', { name: menu.name });
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('link', { name: 'Modely' }));
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });
});
