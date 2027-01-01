// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { type ReactNode } from 'react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { configureAuth, getAuthClient } from '@mish/auth';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { LEAVE_GUARD_CHECK_EVENT, useLeaveGuard } from '@mish/ui/leave-guard';
import { showToast } from '@mish/ui/toast';
import { isTourSeen, tourSeenKey } from '@mish/ui/tour';
import { fakeKeycloak, tokensFor } from '../auth';
import { AccountMenu } from '../../src/layout/AccountMenu';
import { NavigationFocusRequest, useFocusAfterNavigation } from '../../src/layout/navigationFocus';
import { composeTour } from '../../src/tour/definitions';
import { startTour, stopTour, tourRunning } from '../../src/tour/state';
import { TourGate } from '../../src/tour/TourGate';
import { LEAVE_GUARD_CHECK } from '../../src/tour/TourHost';
import { TourOfferSlot } from '../../src/tour/TourOfferSlot';

vi.mock('@mish/ui/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/ui/toast')>()),
  showToast: vi.fn(),
}));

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
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  act(() => stopTour());
  vi.mocked(showToast).mockClear();
});

function Where() {
  return <output data-testid="path">{useLocation().pathname}</output>;
}

/** Pages standing in for the shell's and the remotes' pages, each with the `data-tour` targets the real one has. */
const pages: Record<string, string[]> = {
  '/dashboard': ['nav'],
  '/models': ['models-create', 'search'],
  // Every listing has the search (FilterBar): the tour must point at the one on its page, not the one leaving.
  '/chapters': ['chapters-create', 'chapters-list', 'search'],
  '/quizzes': ['quizzes-create'],
  '/courses/groups': ['groups-create'],
  '/courses': ['courses-create', 'courses-join'],
};

/** The page's main content, which takes the focus after an ordinary navigation (as the shell's pages do). */
function Main({ path, children }: { path: string; children: ReactNode }) {
  useFocusAfterNavigation(true);
  return (
    <main id="main-content" tabIndex={-1} data-page={path}>
      {children}
    </main>
  );
}

let formSaving = false;
/** A form with unsaved changes (the chapter, quiz and model editors). */
function DirtyForm() {
  useLeaveGuard(true, useNavigate(), formSaving);
  return <Main path="/chapters/new">rozepsaná kapitola</Main>;
}

function App({ initial = '/dashboard' }: { initial?: string }) {
  return (
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={[initial]}>
        <NavigationFocusRequest />
        <AccountMenu />
        <Routes>
          {Object.entries(pages).map(([path, targets]) => (
            <Route
              key={path}
              path={path}
              element={
                <Main path={path}>
                  {path === '/dashboard' ? <TourOfferSlot /> : null}
                  {targets.map((name) => (
                    <div key={name} data-tour={name}>
                      {name}
                    </div>
                  ))}
                </Main>
              }
            />
          ))}
          <Route path="/chapters/new" element={<DirtyForm />} />
        </Routes>
        <Where />
        <TourGate />
      </MemoryRouter>
    </I18nextProvider>
  );
}

const step = (id: string) => t(`tour:steps.${id}.title`);
const path = () => screen.getByTestId('path').textContent;

describe('the guided tour in the shell (#456)', () => {
  it('walks the teacher across the pages of the remotes, step by step, and back', async () => {
    render(<App initial="/courses" />);
    act(() => startTour());
    // The first step is on the overview: the shell navigates there first.
    await screen.findByRole('dialog', { name: step('welcome') });
    await waitFor(() => expect(path()).toBe('/dashboard'));
    const expected: [string, string][] = [
      ['nav', '/dashboard'],
      ['account', '/dashboard'],
      ['models', '/models'],
      ['search', '/models'],
      ['chapters', '/chapters'],
      ['quizzes', '/quizzes'],
      ['groups', '/courses/groups'],
      ['courses', '/courses'],
      ['sharing', '/chapters'],
    ];
    for (const [id, page] of expected) {
      fireEvent.click(screen.getByRole('button', { name: t('tour:next') }));
      await screen.findByRole('dialog', { name: step(id) });
      await waitFor(() => expect(path(), id).toBe(page));
    }
    fireEvent.click(screen.getByRole('button', { name: t('tour:back') }));
    await screen.findByRole('dialog', { name: step('courses') });
    expect(path()).toBe('/courses');
    fireEvent.click(screen.getByRole('button', { name: t('tour:next') }));
    await screen.findByRole('dialog', { name: step('sharing') });
    fireEvent.click(screen.getByRole('button', { name: t('tour:finish') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(tourRunning.get()).toBe(false);
    expect(isTourSeen(TEACHER, composeTour(['student', 'teacher']).versions)).toBe(true);
  });

  it('a step on another page points at the target on that page, not at the same target of the page it leaves', async () => {
    render(<App />);
    act(() => startTour());
    await screen.findByRole('dialog', { name: step('welcome') });
    for (const id of ['nav', 'account', 'models', 'search', 'chapters']) {
      fireEvent.click(screen.getByRole('button', { name: t('tour:next') }));
      await screen.findByRole('dialog', { name: step(id) });
    }
    fireEvent.click(screen.getByRole('button', { name: t('tour:back') }));
    await screen.findByRole('dialog', { name: step('search') });
    // The highlight comes in an effect, after the dialog: look for it again on every try (#573).
    await waitFor(() =>
      expect(document.querySelector('[data-tour-active]')?.closest('main')?.getAttribute('data-page')).toBe('/models'),
    );
  });

  it('#1058: on a device with nothing but touch, the steps say it for touch', async () => {
    onTestFinished(() => void vi.unstubAllGlobals());
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(hover: none) and (pointer: coarse)',
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    render(<App />);
    act(() => startTour());
    const dialog = await screen.findByRole('dialog', { name: step('welcome') });
    expect(dialog.textContent).toContain(t('tour:steps.welcome.bodyTouch'));
  });

  it('the "Zkusit" link of a step opens the real form and ends the tour', async () => {
    render(<App />);
    act(() => startTour());
    await screen.findByRole('dialog', { name: step('welcome') });
    for (const id of ['nav', 'account']) {
      fireEvent.click(screen.getByRole('button', { name: t('tour:next') }));
      await screen.findByRole('dialog', { name: step(id) });
    }
    fireEvent.click(screen.getByRole('button', { name: t('tour:next') }));
    const dialog = await screen.findByRole('dialog', { name: step('models') });
    expect(
      within(dialog)
        .getByRole('link', { name: t('tour:tryIt') })
        .getAttribute('href'),
    ).toBe('/models/new');
  });

  it('the offer is in the first render of the overview, so it never pushes the page down after the first paint (CLS)', () => {
    render(<App />);
    // No await: an offer that appears later (after a load) shifts the overview's content.
    expect(screen.getByRole('region', { name: t('tour:offer.title') })).toBeTruthy();
  });

  it('on a phone the offer is one line, with a cross for "Teď ne"', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(width < 48rem)',
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    render(<App />);
    const offer = screen.getByRole('region', { name: t('tour:offer.title') });
    expect(offer.textContent).toBe(`${t('tour:offer.short')}${t('tour:offer.start')}×`);
    fireEvent.click(within(offer).getByRole('button', { name: t('tour:offer.dismiss') }));
    expect(screen.queryByRole('region', { name: t('tour:offer.title') })).toBeNull();
    vi.unstubAllGlobals();
  });

  it('the overview offers the tour after the first sign-in; "Teď ne" declines it for this user and version', async () => {
    // #497: "later" is fake time, so it is far later however slow the runner (the offer is in the first render).
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { unmount } = render(<App />);
    const offer = screen.getByRole('region', { name: t('tour:offer.title') });
    // Offered, never started on its own.
    expect(screen.queryByRole('dialog')).toBeNull();
    // Not later either (an offer that started the tour by itself after loading).
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    vi.useRealTimers();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(tourRunning.get()).toBe(false);
    fireEvent.click(within(offer).getByRole('button', { name: t('tour:offer.dismiss') }));
    expect(screen.queryByRole('region', { name: t('tour:offer.title') })).toBeNull();
    expect(document.activeElement?.id).toBe('main-content');
    expect(window.localStorage.getItem(tourSeenKey(TEACHER))).toBe('{"intro":1,"teacher":1}');
    unmount();
    render(<App />);
    await screen.findByRole('button', { name: t('account.signedInAs', { name: 'Alice' }) });
    await act(() => import('@mish/ui/tour'));
    expect(screen.queryByRole('region', { name: t('tour:offer.title') })).toBeNull();
  });

  it('"Prohlédnout systém" in the offer starts the tour', async () => {
    render(<App />);
    const offer = await screen.findByRole('region', { name: t('tour:offer.title') });
    fireEvent.click(within(offer).getByRole('button', { name: t('tour:offer.start') }));
    await screen.findByRole('dialog', { name: step('welcome') });
    expect(screen.queryByRole('region', { name: t('tour:offer.title') })).toBeNull();
  });

  it('a raised version offers the tour again to a user who saw the old one', async () => {
    window.localStorage.setItem(tourSeenKey(TEACHER), '{"intro":1,"teacher":0}');
    render(<App />);
    expect(await screen.findByRole('region', { name: t('tour:offer.title') })).toBeTruthy();
  });

  it('restarts from the account menu ("Prohlídka systému") also after it was seen, and Escape returns the focus to the menu', async () => {
    window.localStorage.setItem(tourSeenKey(TEACHER), '{"intro":1,"teacher":1}');
    render(<App initial="/models" />);
    const trigger = screen.getByRole('button', { name: t('account.signedInAs', { name: 'Alice' }) });
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('menuitem', { name: t('account.tour') }));
    await screen.findByRole('dialog', { name: step('welcome') });
    await waitFor(() => expect(path()).toBe('/dashboard'));
    fireEvent.click(screen.getByRole('button', { name: t('tour:next') }));
    await screen.findByRole('dialog', { name: step('nav') });
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: t('account.signedInAs', { name: 'Alice' }) }),
    );
  });

  it('the focus stays in the step while the tour goes to another page (the page does not take it, not even for a moment)', async () => {
    const blurred = vi.spyOn(HTMLElement.prototype, 'blur');
    render(<App />);
    act(() => startTour());
    const welcome = await screen.findByRole('dialog', { name: step('welcome') });
    // React Aria blurs and focuses a new dialog again 500 ms after it appears, once (its VoiceOver workaround).
    await waitFor(() => expect(blurred).toHaveBeenCalled());
    await waitFor(() => expect(welcome.contains(document.activeElement)).toBe(true));
    blurred.mockRestore();
    const focused: string[] = [];
    const record = (event: FocusEvent) =>
      focused.push((event.target as HTMLElement).id || (event.target as HTMLElement).tagName);
    document.addEventListener('focusin', record);
    try {
      for (const id of ['nav', 'account', 'models', 'search', 'chapters']) {
        const next = screen.getByRole('button', { name: t('tour:next') });
        next.focus();
        fireEvent.click(next);
        const dialog = await screen.findByRole('dialog', { name: step(id) });
        await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
      }
      await waitFor(() => expect(path()).toBe('/chapters'));
      // The page has rendered and done its focus handling (effects, no timer: flushed here, #497): the focus is still in
      // the step.
      await act(async () => undefined);
      expect(screen.getByRole('dialog', { name: step('chapters') }).contains(document.activeElement)).toBe(true);
      expect(focused).not.toContain('main-content');
    } finally {
      document.removeEventListener('focusin', record);
    }
  });

  it('asks the leave guards by their own event name', () => {
    expect(LEAVE_GUARD_CHECK).toBe(LEAVE_GUARD_CHECK_EVENT);
  });

  it('never leaves a form with unsaved changes: the tour does not start and says why', async () => {
    window.localStorage.setItem(tourSeenKey(TEACHER), '{"intro":1,"teacher":1}');
    render(<App initial="/chapters/new" />);
    fireEvent.click(screen.getByRole('button', { name: t('account.signedInAs', { name: 'Alice' }) }));
    fireEvent.click(await screen.findByRole('menuitem', { name: t('account.tour') }));
    await waitFor(() => expect(tourRunning.get()).toBe(false));
    expect(path()).toBe('/chapters/new');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(showToast).toHaveBeenCalledWith({ tone: 'warning', title: t('tour:unsaved') });
  });

  it('during a save says that a save is running, not that something is unsaved', async () => {
    formSaving = true;
    window.localStorage.setItem(tourSeenKey(TEACHER), '{"intro":1,"teacher":1}');
    render(<App initial="/chapters/new" />);
    fireEvent.click(screen.getByRole('button', { name: t('account.signedInAs', { name: 'Alice' }) }));
    fireEvent.click(await screen.findByRole('menuitem', { name: t('account.tour') }));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith({ tone: 'warning', title: t('tour:saving') }));
    expect(path()).toBe('/chapters/new');
    formSaving = false;
  });

  it('on a phone (navigation and account in the collapsed menu) "Krok X z Y" counts only the steps shown (#474)', async () => {
    const proto = Element.prototype as Element & { checkVisibility?: () => boolean };
    proto.checkVisibility = function (this: Element) {
      return !['nav', 'account'].includes(this.getAttribute('data-tour') ?? '');
    };
    try {
      render(<App />);
      act(() => startTour());
      const progress = (dialog: HTMLElement) => dialog.querySelector('p')?.textContent;
      const shown = ['welcome', 'models', 'search', 'chapters', 'quizzes', 'groups', 'courses', 'sharing'];
      for (const [at, id] of shown.entries()) {
        if (at > 0) fireEvent.click(screen.getByRole('button', { name: t('tour:next') }));
        const dialog = await screen.findByRole('dialog', { name: step(id) });
        expect(progress(dialog), id).toBe(t('tour:progress', { current: at + 1, total: shown.length }));
      }
      expect(screen.getByRole('button', { name: t('tour:finish') })).toBeTruthy();
      // Back to the start over the skipped steps: the same numbers on the way back.
      for (const [at, id] of [...shown.entries()].reverse().slice(1)) {
        fireEvent.click(screen.getByRole('button', { name: t('tour:back') }));
        const dialog = await screen.findByRole('dialog', { name: step(id) });
        expect(progress(dialog), id).toBe(t('tour:progress', { current: at + 1, total: shown.length }));
      }
      expect(screen.queryByRole('button', { name: t('tour:back') })).toBeNull();
    } finally {
      Reflect.deleteProperty(Element.prototype, 'checkVisibility');
    }
  });
});
