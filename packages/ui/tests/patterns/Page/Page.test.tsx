import { readFileSync } from 'node:fs';
import { lazy, Suspense, useLayoutEffect } from 'react';
import path from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppFooter, type AppFooterProps } from '../../../src/patterns/AppFooter/AppFooter';
import { AppHeader } from '../../../src/patterns/AppHeader/AppHeader';
import { PAGE_TITLE_ID } from '../../../src/patterns/Page/ids';
import { Page } from '../../../src/patterns/Page/Page';
import { PAGE_SHOWN_AGAIN_EVENT } from '../../../src/patterns/Page/useDocumentTitle';

const footer: AppFooterProps = {
  navigationLabel: 'Povinné informace',
  operator: 'Provozovatel',
  contact: { label: 'Kontakt', href: 'mailto:x@example.invalid' },
  links: {
    accessibility: { label: 'Prohlášení o přístupnosti', href: '/accessibility' },
    privacy: { label: 'Ochrana osobních údajů', href: '/privacy' },
    cookies: { label: 'Cookies', href: '/cookies' },
    licences: { label: 'Licence a autorství', href: '/licences' },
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
    expect(document.title).toBe('MISH – Modely');
  });

  it('renders exactly one h1 with the title and all landmarks', () => {
    renderPage('Modely');
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Modely']);
    for (const role of ['banner', 'main', 'contentinfo']) expect(screen.getByRole(role)).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Hlavní navigace' })).toBeTruthy();
  });

  it('renders a notice at the top of main, before the h1 (an offer the fixed cookie bar must not cover, #474)', () => {
    render(
      <Page title="Přehled" siteName="MISH" header={null} footer={null} notice={<p>Nabídka</p>}>
        <p>Obsah</p>
      </Page>,
    );
    const main = screen.getByRole('main');
    const notice = screen.getByText('Nabídka');
    expect(main.firstElementChild).toBe(notice);
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(notice.compareDocumentPosition(h1) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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

  it('a scene whose content places the h1 keeps one h1, the notice before it and the full width', () => {
    render(
      <Page
        title="Úvod"
        siteName="MISH"
        header={null}
        footer={null}
        notice={<p>Nabídka</p>}
        sceneContent={(heading) => <section aria-label="hero">{heading}</section>}
      />,
    );
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('region', { name: 'hero' }).contains(h1)).toBe(true);
    expect(h1.id).toBe(PAGE_TITLE_ID);
    const main = screen.getByRole('main');
    expect(main.firstElementChild?.textContent).toBe('Nabídka');
    // The shell's story does not snap while a notice stands above it (#611).
    expect(main.firstElementChild?.hasAttribute('data-scene-notice')).toBe(true);
    expect(main.parentElement?.getAttribute('data-page')).toBe('scene');
  });

  it('refuses an empty title', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => renderPage('  ')).toThrow(/title must not be empty/);
  });

  it('#443 the h1 is a focus target for script, out of the tab order (a successful retry of the page lands there)', () => {
    renderPage('Modely');
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1.id).toBe(PAGE_TITLE_ID);
    expect(h1.getAttribute('tabindex')).toBe('-1');
    h1.focus();
    expect(document.activeElement).toBe(h1);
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
    expect(hrefs).toEqual(['/accessibility', '/privacy', '/cookies', '/licences']);
    expect(screen.getByRole('link', { name: 'Kontakt' }).getAttribute('href')).toBe('mailto:x@example.invalid');
  });
});

describe('Page of a screen with a scene (#659)', () => {
  const page = (scene: boolean) =>
    render(
      <Page title="Femur" siteName="MISH" header={null} footer={null} scene={scene}>
        <p>Obsah</p>
      </Page>,
    ).container.firstElementChild!;

  it('is marked for the header to stay at the top, and keeps its one h1 and main', () => {
    expect(page(true).getAttribute('data-page')).toBe('scene');
    expect(screen.getByRole('main').id).toBe('main-content');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('is not the default', () => {
    expect(page(false).hasAttribute('data-page')).toBe(false);
  });
});

describe('a page whose content is on its way (#667) and the height of its scenes (#661)', () => {
  it('titleHidden keeps the one h1 and its title, read but not shown', () => {
    render(
      <Page title="Načítám…" siteName="MISH" header={null} footer={null} titleHidden>
        x
      </Page>,
    );
    const heading = screen.getByRole('heading', { level: 1, name: 'Načítám…' });
    expect(heading.className).toContain('visuallyHidden');
    expect(document.title).toBe('MISH – Načítám…');
  });

  it('a page with a scene gives the scene heights that leave the cookie bar free', () => {
    const css = readFileSync(path.join(import.meta.dirname, '../../../src/patterns/Page/Page.module.css'), 'utf8');
    for (const name of ['--mish-scene-height', '--mish-scene-height-narrow']) {
      const value = new RegExp(`${name}:([^;]*);`).exec(css)?.[1];
      expect(value).toContain('var(--mish-cookie-bar-height, 0rem)');
    }
  });
});

describe('#775: the title and the focus follow the page on screen', () => {
  const page = (title: string) => (
    <Page title={title} siteName="MISH" header={null} footer={null}>
      x
    </Page>
  );
  const again = vi.fn((event: Event) => (event.target as HTMLElement).querySelector('h1')?.textContent);
  const listen = () => {
    again.mockClear();
    document.addEventListener(PAGE_SHOWN_AGAIN_EVENT, again);
  };
  afterEach(() => {
    document.removeEventListener(PAGE_SHOWN_AGAIN_EVENT, again);
    cleanup();
  });

  it('writes the title in the commit that shows the page, not after it', () => {
    let seen = '';
    function Reads() {
      useLayoutEffect(() => {
        seen = document.title;
      });
      return null;
    }
    document.title = 'MISH';
    render(
      <>
        {page('Skupiny')}
        <Reads />
      </>,
    );
    expect(seen).toBe('MISH – Skupiny');
  });

  it('of two pages the first one in the document is shown, whichever changes', () => {
    listen();
    const two = (over: boolean, left: string) => (
      <>
        {over ? page('Načítám…') : null}
        <div>{page(left)}</div>
      </>
    );
    const view = render(two(false, 'Kurzy'));
    view.rerender(two(true, 'Kurzy'));
    expect(document.title).toBe('MISH – Načítám…');
    view.rerender(two(true, 'Moje kurzy'));
    expect(document.title).toBe('MISH – Načítám…');
    expect(again).not.toHaveBeenCalled();
    view.rerender(two(false, 'Moje kurzy'));
    expect(document.title).toBe('MISH – Moje kurzy');
    expect(again).toHaveBeenCalledOnce();
    expect(again).toHaveReturnedWith('Moje kurzy');
  });

  it('a page hidden by its loading page and revealed gets its title back and says so', async () => {
    listen();
    const Never = lazy(() => new Promise<never>(() => undefined));
    const route = (away: boolean) => (
      <Suspense fallback={page('Kurzy')}>
        {page('Moje kurzy')}
        {away ? <Never /> : null}
      </Suspense>
    );
    const view = render(route(false));
    view.rerender(route(true));
    expect(document.title).toBe('MISH – Kurzy');
    // #823: the hidden page stays in the document; the id of the content (the skip link's) is the shown one's alone.
    expect(document.querySelectorAll('#main-content')).toHaveLength(1);
    expect(document.getElementById('main-content')!.textContent).toContain('Kurzy');
    expect(document.getElementById('main-content')!.textContent).not.toContain('Moje kurzy');
    expect(again).not.toHaveBeenCalled();
    view.rerender(route(false));
    expect(document.title).toBe('MISH – Moje kurzy');
    expect(document.getElementById('main-content')!.textContent).toContain('Moje kurzy');
    expect(again).toHaveBeenCalledOnce();
  });

  it('a page that takes the place of another, or changes its title, is not shown again', () => {
    listen();
    const view = render(<div key="a">{page('Kurz')}</div>);
    view.rerender(<div key="a">{page('Mozek')}</div>);
    view.rerender(<div key="b">{page('Lebka')}</div>);
    expect(document.title).toBe('MISH – Lebka');
    expect(again).not.toHaveBeenCalled();
  });
});
