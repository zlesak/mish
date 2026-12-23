import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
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
/** A sheet whose code arrives when `arrive` / `fail` says. */
function phoneMenu() {
  let arrive: () => void = () => undefined;
  let fail: () => void = () => undefined;
  const load = vi.fn(
    () =>
      new Promise<(close: () => void) => ReactNode>((resolve, reject) => {
        arrive = () =>
          resolve((close) => (
            <button type="button" onClick={close}>
              zavřít list
            </button>
          ));
        fail = () => reject(new Error('chunk'));
      }),
  );
  return {
    load,
    arrive: () => act(async () => arrive()),
    fail: () => act(async () => fail()),
    menu: { label: 'Kapitoly', name: 'Kapitoly – menu: navigace a účet', load },
  };
}
const panelOf = () => screen.getByRole('link', { name: 'Modely' }).closest('[data-open]')!;

describe('AppHeader phone menu (#655: a narrow header has the logo and one button that opens a sheet)', () => {
  it('without phoneMenu there is no button (a visitor keeps the actions in the header)', () => {
    render(<AppHeader {...props} />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('the button shows the module, names what it opens, and is the tour target of the navigation and the account', () => {
    render(<AppHeader {...props} phoneMenu={phoneMenu().menu} />);
    const button = screen.getByRole('button', { name: 'Kapitoly – menu: navigace a účet' });
    expect(button.textContent).toBe('Kapitoly');
    expect(button.getAttribute('aria-haspopup')).toBe('dialog');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.getAttribute('data-tour')).toBe('nav');
    expect(button.parentElement!.getAttribute('data-tour')).toBe('account');
  });

  it('loads the sheet only on demand, once, and closing it returns the focus to the button', async () => {
    const sheet = phoneMenu();
    render(<AppHeader {...props} phoneMenu={sheet.menu} />);
    const button = screen.getByRole('button', { name: sheet.menu.name });
    expect(sheet.load).not.toHaveBeenCalled();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(sheet.load).toHaveBeenCalledTimes(1);
    // Safari does not focus a clicked button: the sheet must have something to return the focus to.
    expect(document.activeElement).toBe(button);
    await sheet.arrive();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'zavřít list' }));
    expect(screen.queryByRole('button', { name: 'zavřít list' })).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('when the sheet does not arrive, the button opens navigation and actions in the header instead', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const sheet = phoneMenu();
    render(<AppHeader {...props} phoneMenu={sheet.menu} />);
    const button = screen.getByRole('button', { name: sheet.menu.name });
    fireEvent.click(button);
    await sheet.fail();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.getAttribute('aria-haspopup')).toBeNull();
    const panel = panelOf();
    expect(panel.getAttribute('data-open')).toBe('true');
    expect(button.getAttribute('aria-controls')).toBe(panel.id);
    expect(panel.contains(screen.getByRole('link', { name: 'Můj profil' }))).toBe(true);
    // Escape and a followed link close it, the button toggles it.
    fireEvent.keyDown(screen.getByRole('link', { name: 'Modely' }), { key: 'Escape' });
    expect(panel.getAttribute('data-open')).toBe('false');
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('link', { name: 'Modely' }));
    expect(panel.getAttribute('data-open')).toBe('false');
  });
});

describe('AppHeader on scrolling (#655: on a narrow window it leaves and comes back)', () => {
  const scrollTo = (y: number) => {
    Object.defineProperty(window, 'scrollY', { value: y, configurable: true });
    fireEvent.scroll(window);
  };
  const away = () => screen.getByRole('banner').hasAttribute('data-away');

  it('is marked away while scrolling down and back after a short scroll up (the stylesheet acts on it)', () => {
    scrollTo(0);
    render(<AppHeader {...props} />);
    scrollTo(300);
    expect(away()).toBe(true);
    scrollTo(280);
    expect(away()).toBe(true);
    scrollTo(240);
    expect(away()).toBe(false);
    scrollTo(400);
    expect(away()).toBe(true);
    scrollTo(0);
    expect(away()).toBe(false);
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
