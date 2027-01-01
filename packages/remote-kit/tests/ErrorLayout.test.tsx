// @vitest-environment jsdom
// #993: the whole-page states: one card per kind with a picture that is not read out. The looks come later, into the
// same elements; when they cannot be fetched the words and the ways out are there all the same.
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PAGE_TITLE_ID, type PageStateKind } from '@mish/ui/page';
import { ErrorLayout } from '../src/ErrorLayout';
import { failureKind, StatePage } from '../src/StatePage';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('failureKind', () => {
  it.each<[unknown, PageStateKind]>([
    [{ status: 403 }, 'forbidden'],
    [{ status: 429 }, 'busy'],
    [{ status: 503 }, 'busy'],
    [{ status: 500 }, 'server'],
    [new TypeError('x'), 'failed'],
  ])('%j', (error, kind) => {
    expect(failureKind(error)).toBe(kind);
  });

  it('offline whatever the error', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(failureKind({ status: 500 })).toBe('offline');
  });
});

const card = (kind: PageStateKind, more = {}) =>
  render(<ErrorLayout kind={kind} heading={<h1>Heading</h1>} text="Text" {...more} />);

describe('ErrorLayout', () => {
  it.each<PageStateKind>([
    'not-found',
    'unavailable',
    'forbidden',
    'server',
    'part',
    'offline',
    'sign-in',
    'sign-in-down',
    'busy',
    'failed',
  ])('%s: a picture hidden from a screen reader, the heading, the sentence', async (kind) => {
    const { container } = card(kind);
    await waitFor(() => expect(container.querySelector('svg')?.closest('[aria-hidden="true"]')).toBeTruthy(), {
      timeout: 5000,
    });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Heading');
    expect(screen.getByText('Text')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a failure nothing moves the focus to is an alert', () => {
    card('failed', { alert: true });
    expect(screen.getByRole('alert').textContent).toBe('Text');
  });
});

describe('#993: the code of a fault', () => {
  it('without a request of its own stands under the card', async () => {
    const { createI18n, I18nextProvider } = await import('@mish/i18n');
    const i18n = await createI18n({ namespaces: [] });
    render(
      <I18nextProvider i18n={i18n}>
        <ErrorLayout kind="part" heading={<h1>Heading</h1>} text="Text" code="7B1E-00FA" />
      </I18nextProvider>,
    );
    expect((await screen.findByText('7B1E-00FA', undefined, { timeout: 5000 })).tagName).toBe('CODE');
  });
});

describe('StatePage', () => {
  const Page = ({ title, sceneContent }: { title: string; sceneContent?: (h: React.ReactNode) => React.ReactNode }) => (
    <main>
      {sceneContent?.(
        <h1 id={PAGE_TITLE_ID} tabIndex={-1}>
          {title}
        </h1>,
      )}
    </main>
  );

  it('puts the h1 of the page into the card, with the focus when asked to', () => {
    render(<StatePage Page={Page} kind="unavailable" title="Title" text="Text" focusHeading />);
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Title' }));
  });

  it('leaves the focus alone otherwise (a retry has its own rules)', () => {
    render(<StatePage Page={Page} kind="failed" title="Title" text="Text" />);
    expect(document.activeElement).toBe(document.body);
  });
});

describe('the looks of the card', () => {
  const page = (Layout: typeof ErrorLayout) => (
    <Layout
      kind="server"
      heading={
        <h1 id={PAGE_TITLE_ID} tabIndex={-1}>
          Title
        </h1>
      }
      text="Text"
      actions={<button type="button">Retry</button>}
      error={{ status: 500, instance: '3f9ac21b-7d44-4c0e-9a51-0d2b8e6f1a77' }}
    />
  );

  /** A fresh module: it keeps the card once fetched. */
  const fresh = async (loadErrorCard: () => Promise<unknown>) => {
    vi.resetModules();
    vi.doMock('@mish/ui/page', () => ({ loadErrorCard }));
    return (await import('../src/ErrorLayout')).ErrorLayout;
  };

  it('arrive into the same heading, which keeps the focus; the words were there before them', async () => {
    let arrive!: () => void;
    const card = new Promise<void>((resolve) => (arrive = resolve));
    const { loadErrorCard } = await import('@mish/ui/page');
    const Layout = await fresh(async () => {
      await card;
      return loadErrorCard();
    });
    const { container } = render(page(Layout));
    const heading = screen.getByRole('heading', { level: 1 });
    heading.focus();
    expect(screen.getByText('Text')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(container.querySelector('svg')).toBeNull();
    arrive();
    await waitFor(() => expect(container.querySelector('svg')).not.toBeNull());
    expect(screen.getByRole('heading', { level: 1 })).toBe(heading);
    expect(document.activeElement).toBe(heading);
    vi.doUnmock('@mish/ui/page');
  });

  it('that cannot be fetched leave the plain words and the retry', async () => {
    const load = vi.fn(async () => Promise.reject(new TypeError('Failed to fetch dynamically imported module')));
    const Layout = await fresh(load);
    const { container } = render(page(Layout));
    await waitFor(() => expect(load).toHaveBeenCalled());
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Title');
    expect(screen.getByText('Text')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(container.querySelector('[data-error-view="server"]')).not.toBeNull();
    vi.doUnmock('@mish/ui/page');
  });
});
