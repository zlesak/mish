// @vitest-environment jsdom
// #482: the end of the guided tour returns the focus to the account menu of the page that is there now. The tour walks
// to another page, so the element that opened it (the trigger in the old page's header) is gone, and the page it ends
// on may still be loading: the overview is a lazy chunk whose placeholder is a page of its own (ShellPage with its own
// header). When the loaded page replaces the placeholder, the account button the focus went to leaves with it; the focus
// must follow to the new page's account button, not drop to <body>.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureAuth, getAuthClient } from '@mish/auth';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { tourSeenKey } from '@mish/ui/tour';
import { fakeKeycloak, tokensFor } from '../auth';
import { NavigationFocusRequest } from '../../src/layout/navigationFocus';
import { ShellPage } from '../../src/layout/ShellPage';
import { stopTour, tourRunning } from '../../src/tour/state';
import { TourGate } from '../../src/tour/TourGate';
import { TourOfferSlot } from '../../src/tour/TourOfferSlot';

let i18n: I18n;
const t = (key: string, options?: Record<string, unknown>) => i18n.t(key, { ns: 'shell', ...options });
const TEACHER = 'alice-sub';

beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  configureAuth(
    { authority: 'https://app/auth/realms/mish', clientId: 'mish-spa' },
    fakeKeycloak(tokensFor(TEACHER, ['student', 'teacher'], 'Alice')).environment,
  );
  await getAuthClient().restore();
  await import('@mish/ui/menu');
  await import('@mish/ui/tour');
});
beforeEach(() => {
  window.localStorage.clear();
  // The notice about the data on learning (AN-070) comes before the offer: put away here.
  window.localStorage.setItem(`mish.data-notice.${TEACHER}`, '1');
  Element.prototype.scrollIntoView = () => undefined;
  window.scrollTo = vi.fn() as typeof window.scrollTo;
  // A wide header: jsdom applies no stylesheet, so the phone's menu button (#655) is told to be hidden.
  Element.prototype.checkVisibility = function () {
    return (
      this.querySelector(':scope > [aria-haspopup="dialog"]') === null && !this.matches('[aria-haspopup="dialog"]')
    );
  };
});
afterEach(() => {
  cleanup();
  delete (Element.prototype as Partial<Element>).checkVisibility;
  act(() => stopTour());
});

/** The overview's chunk, released by the test: until then its route shows the loading page (as App's PageLoading). */
let releaseOverview: () => void = () => undefined;
let Overview: ComponentType = () => null;
function slowOverview() {
  const gate = new Promise<void>((resolve) => (releaseOverview = resolve));
  Overview = lazy(async () => {
    await gate;
    return {
      default: function OverviewPage() {
        return (
          <ShellPage title="Přehled" notice={<TourOfferSlot />}>
            <p>přehled</p>
          </ShellPage>
        );
      },
    };
  });
}

/** Every page of the app is a ShellPage: its own header with the account menu, which remounts with the page. */
function Plain({ title, children }: { title: string; children?: ReactNode }) {
  return <ShellPage title={title}>{children ?? <p>{title}</p>}</ShellPage>;
}

/** A link out of the tour's page into another one, as the user follows one (an ordinary navigation). */
function GoTo({ to }: { to: string }) {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => void navigate(to)}>
      jinam
    </button>
  );
}

function App({ initial }: { initial: string }) {
  return (
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={[initial]}>
        <NavigationFocusRequest />
        <Routes>
          <Route
            path="/dashboard"
            element={
              <Suspense
                fallback={
                  <ShellPage title="Načítám…" placeholder>
                    <p role="status">Načítám…</p>
                  </ShellPage>
                }
              >
                <Overview />
              </Suspense>
            }
          />
          <Route
            path="/models"
            element={
              <Plain title="Modely">
                <div data-tour="models-create">nový model</div>
                <div data-tour="search">hledat</div>
                <GoTo to="/quizzes" />
              </Plain>
            }
          />
          <Route path="/chapters" element={<Plain title="Kapitoly" />} />
          <Route path="/quizzes" element={<Plain title="Kvízy" />} />
        </Routes>
        <TourGate />
      </MemoryRouter>
    </I18nextProvider>
  );
}

const accountButton = () =>
  within(screen.getByRole('banner')).getByRole('button', { name: t('account.signedInAs', { name: 'Alice' }) });
const step = (id: string) => t(`tour:steps.${id}.title`);

/** On /models: "Prohlídka systému" in the account menu; the tour goes to the overview and shows its welcome. */
async function startFromAccountMenu() {
  window.localStorage.setItem(tourSeenKey(TEACHER), '{"intro":1,"teacher":1}');
  render(<App initial="/models" />);
  fireEvent.click(accountButton());
  fireEvent.click(await screen.findByRole('menuitem', { name: t('account.tour') }));
  const welcome = await screen.findByRole('dialog', { name: step('welcome') });
  await waitFor(() => expect(welcome.contains(document.activeElement)).toBe(true));
  return welcome;
}

describe('the end of the tour returns the focus to the account menu of the page shown now (#482)', () => {
  it('Escape while the overview is still loading: the focus follows to the account button of the loaded overview', async () => {
    slowOverview();
    await startFromAccountMenu();
    // The overview's placeholder is up (its own header), the tour stands on its welcome.
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Načítám…');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(accountButton());
    const placeholderButton = accountButton();
    // The overview's chunk arrives: the loaded page replaces the placeholder, header and account button included.
    await act(async () => releaseOverview());
    await screen.findByRole('heading', { level: 1, name: 'Přehled' });
    expect(placeholderButton.isConnected).toBe(false);
    expect(document.activeElement).toBe(accountButton());
  });

  it('Ukončit while the overview is still loading: the same', async () => {
    slowOverview();
    const welcome = await startFromAccountMenu();
    fireEvent.click(within(welcome).getByRole('button', { name: t('tour:close') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await act(async () => releaseOverview());
    await screen.findByRole('heading', { level: 1, name: 'Přehled' });
    expect(document.activeElement).toBe(accountButton());
  });

  it('Escape after the overview has loaded: the account button of the overview (the opener left with /models)', async () => {
    slowOverview();
    await startFromAccountMenu();
    await act(async () => releaseOverview());
    await screen.findByRole('heading', { level: 1, name: 'Přehled' });
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(accountButton());
  });

  it('Escape on a later step after another page change: the account button of that page', async () => {
    slowOverview();
    await startFromAccountMenu();
    await act(async () => releaseOverview());
    for (const id of ['nav', 'account', 'models']) {
      fireEvent.click(screen.getByRole('button', { name: t('tour:next') }));
      await screen.findByRole('dialog', { name: step(id) });
    }
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Modely');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(accountButton());
  });

  it('a page change the user starts after the end is not undone: the new page takes the focus as usual', async () => {
    slowOverview();
    await startFromAccountMenu();
    await act(async () => releaseOverview());
    for (const id of ['nav', 'account', 'models']) {
      fireEvent.click(screen.getByRole('button', { name: t('tour:next') }));
      await screen.findByRole('dialog', { name: step(id) });
    }
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'jinam' }));
    await screen.findByRole('heading', { level: 1, name: 'Kvízy' });
    expect(document.activeElement?.id).toBe('main-content');
  });

  it('on a phone the account menu is in the collapsed menu (hidden): the main content takes the focus (#474)', async () => {
    const proto = Element.prototype as Element & { checkVisibility?: () => boolean };
    proto.checkVisibility = function (this: Element) {
      return !['nav', 'account'].includes(this.getAttribute('data-tour') ?? '');
    };
    try {
      slowOverview();
      const welcome = await startFromAccountMenu();
      await act(async () => releaseOverview());
      await screen.findByRole('heading', { level: 1, name: 'Přehled' });
      fireEvent.click(within(welcome).getByRole('button', { name: t('tour:close') }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(document.activeElement?.id).toBe('main-content');
    } finally {
      Reflect.deleteProperty(Element.prototype, 'checkVisibility');
    }
  });

  it('started from the offer on the overview: the offer is gone (seen), so the focus goes to the account button', async () => {
    slowOverview();
    render(<App initial="/dashboard" />);
    await act(async () => releaseOverview());
    const offer = await screen.findByRole('region', { name: t('tour:offer.title') });
    fireEvent.click(within(offer).getByRole('button', { name: t('tour:offer.start') }));
    const welcome = await screen.findByRole('dialog', { name: step('welcome') });
    fireEvent.click(within(welcome).getByRole('button', { name: t('tour:close') }));
    await waitFor(() => expect(tourRunning.get()).toBe(false));
    expect(screen.queryByRole('region', { name: t('tour:offer.title') })).toBeNull();
    expect(document.activeElement).toBe(accountButton());
  });
});
