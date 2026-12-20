import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AppHeader, type AppHeaderProps } from '../../../src/patterns/AppHeader/AppHeader';

const props: AppHeaderProps = {
  brand: { label: 'MISH', href: '/' },
  navigationLabel: 'Hlavní navigace',
  skipLinkLabel: 'Přeskočit na obsah',
  navItems: [
    { id: 'c', label: 'Kapitoly', href: '/chapters', isCurrent: true },
    { id: 'm', label: 'Modely', href: '/models' },
  ],
  actions: <a href="/profile">Můj profil</a>,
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

describe('AppHeader logo (#254)', () => {
  it('without a logo the word mark is the text only', () => {
    render(<AppHeader {...props} />);
    expect(document.querySelector('header img')).toBeNull();
  });

  it('the logo is decorative (empty alt), keeps its size as attributes and the link is still named by the text', () => {
    render(
      <AppHeader {...props} brand={{ ...props.brand, logo: { src: '/icons/logo.png', width: 32, height: 32 } }} />,
    );
    const image = document.querySelector('header img')!;
    expect(image.getAttribute('alt')).toBe('');
    expect(image.getAttribute('src')).toBe('/icons/logo.png');
    expect([image.getAttribute('width'), image.getAttribute('height')]).toEqual(['32', '32']);
    const link = screen.getByRole('link', { name: 'MISH' });
    expect(link.contains(image)).toBe(true);
    expect(link.getAttribute('href')).toBe('/');
  });
});
