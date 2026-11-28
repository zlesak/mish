import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppFooter, type AppFooterProps } from '../AppFooter/AppFooter';
import { AppHeader } from '../AppHeader/AppHeader';
import { Page } from './Page';

const footer: AppFooterProps = {
  navigationLabel: 'Povinné informace',
  operator: 'Provozovatel',
  contact: { label: 'Kontakt', href: 'mailto:x@example.invalid' },
  links: {
    accessibility: { label: 'Prohlášení o přístupnosti', href: '/prohlaseni' },
    privacy: { label: 'Ochrana osobních údajů', href: '/osobni-udaje' },
    cookies: { label: 'Cookies', href: '/cookies' },
    licences: { label: 'Licence a autorství', href: '/licence' },
  },
};

const renderPage = (title: string, content: React.ReactNode = null) =>
  render(
    <Page
      title={title}
      siteName="MISH"
      header={
        <AppHeader
          brand={{ label: 'MISH', href: '/' }}
          navigationLabel="Hlavní navigace"
          skipLinkLabel="Přeskočit na obsah"
          navItems={[{ id: 'm', label: 'Modely', href: '/models', isCurrent: true }]}
        />
      }
      footer={<AppFooter {...footer} />}
    >
      {content}
    </Page>,
  );

afterEach(() => vi.restoreAllMocks());

describe('Page template (#39)', () => {
  it('sets a unique document title "page – site"', () => {
    renderPage('Modely');
    expect(document.title).toBe('Modely – MISH');
  });

  it('renders exactly one h1 with the title and all landmarks', () => {
    renderPage('Modely');
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Modely']);
    for (const role of ['banner', 'main', 'contentinfo']) expect(screen.getByRole(role)).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Hlavní navigace' })).toBeTruthy();
  });

  it('makes the skip link the first focusable element and points it at main', () => {
    const { container } = renderPage('Modely');
    const first = container.querySelector('a, button, input, [tabindex]:not([tabindex="-1"])');
    expect(first?.textContent).toBe('Přeskočit na obsah');
    expect(document.querySelector(first?.getAttribute('href') ?? '')).toBe(screen.getByRole('main'));
  });

  it('marks the current navigation item', () => {
    renderPage('Modely');
    expect(screen.getByRole('link', { name: 'Modely' }).getAttribute('aria-current')).toBe('page');
  });

  it('refuses an empty title', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => renderPage('  ')).toThrow(/title must not be empty/);
  });

  it('reports a second h1 from the content', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    renderPage('Modely', <h1>Druhý</h1>);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('expected exactly one h1, found 2'));
  });
});

describe('AppFooter (#39 mandatory links)', () => {
  it('links the four mandatory pages and the operator contact', () => {
    render(<AppFooter {...footer} />);
    const nav = screen.getByRole('navigation', { name: 'Povinné informace' });
    const hrefs = [...nav.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual(['/prohlaseni', '/osobni-udaje', '/cookies', '/licence']);
    expect(screen.getByRole('link', { name: 'Kontakt' }).getAttribute('href')).toBe('mailto:x@example.invalid');
  });
});
