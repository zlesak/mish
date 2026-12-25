// @vitest-environment jsdom
// #763: a step inside a part of the application whose code is slow says so, like a page opened directly; a quick one
// shows nothing but the old page and then the new one.
import { act, cleanup, render, screen } from '@testing-library/react';
import { lazy, Suspense, useEffect, type ComponentType } from 'react';
import { BrowserRouter, Route, Routes, useNavigate, type NavigateFunction } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { SlowStep } from '../../src/layout/SlowStep';
import { Page, watchHistorySteps } from '@mish/ui/page';
import { NavigationFocusRequest } from '../../src/layout/navigationFocus';
import { watchPlace } from '../../src/layout/place';
import { useRenderedLocation } from '../../src/layout/renderedLocation';

/** Renders of the loading page: one that is shown and taken away at once counts too. */
const loading = vi.hoisted(() => ({ renders: 0 }));
vi.mock('../../src/layout/PageLoading', async () => {
  const { useLocation } = await import('react-router');
  const { Page } = await import('@mish/ui/page');
  return {
    PageLoading: ({ said }: { said?: boolean }) => {
      loading.renders++;
      const { pathname, search, hash } = useLocation();
      return (
        <Page title="Loading" siteName="MISH" header={null} footer={null}>
          <p>loading page of {pathname + search + hash}</p>
          {said ? <p>already said</p> : null}
        </Page>
      );
    },
  };
});

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell'] });
});

let navigate: NavigateFunction;
let arrive: () => void;
function Old() {
  const own = useNavigate();
  useEffect(() => {
    navigate = own;
  }, [own]);
  return (
    <Page title="Old" siteName="MISH" header={null} footer={null}>
      <input aria-label="old page" />
    </Page>
  );
}

/**
 * On Back and Forward a browser can have the router's page on screen before the next `popstate` listener hears of it.
 * Here the listeners after the router's (a layout effect, so before this one) hear nothing: what is rendered is what was
 * on screen at that moment. SlowStep has to have heard of the address by then.
 */
let routerAlone = false;
function RouterFirst() {
  useEffect(() => {
    const hold = (event: Event) => {
      if (routerAlone) event.stopImmediatePropagation();
    };
    window.addEventListener('popstate', hold);
    return () => window.removeEventListener('popstate', hold);
  }, []);
  return null;
}

// As the shell does before its router mounts.
watchHistorySteps();

/** As the shell's App does: says which location is on the screen. */
function Committed() {
  useRenderedLocation();
  return null;
}

function app() {
  const Next = lazy(
    () =>
      new Promise<{ default: ComponentType }>((resolve) => {
        arrive = () =>
          resolve({
            default: () => (
              <Page title="Next" siteName="MISH" header={null} footer={null}>
                <input aria-label="search" />
              </Page>
            ),
          });
      }),
  );
  return render(
    <I18nextProvider i18n={i18n}>
      <BrowserRouter>
        <RouterFirst />
        <Committed />
        <NavigationFocusRequest />
        <SlowStep>
          <Suspense fallback={<p>boundary</p>}>
            <Routes>
              <Route path="/" element={<Old />} />
              <Route path="/next" element={<Next />} />
            </Routes>
          </Suspense>
        </SlowStep>
      </BrowserRouter>
    </I18nextProvider>,
  );
}
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
/** The region that says a step is on its way; the bar is drawn on it while it has a text (SlowStep.module.css). */
const sign = () => document.querySelector('[aria-live="polite"]')!.textContent;
const old = () => screen.queryByRole('textbox', { name: 'old page' });
const go = (to: string | number) => act(async () => void (typeof to === 'number' ? navigate(to) : navigate(to)));

describe('#763: a slow step inside the application', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    vi.useFakeTimers();
  });
  afterEach(() => {
    routerAlone = false;
    cleanup();
    vi.useRealTimers();
  });

  describe('#821: the sign that a step has begun', () => {
    const loadingText = () => i18n.t('remote.loading', { ns: 'shell' });

    it('a step that waits says so after a moment, beside the old page, which stays usable', async () => {
      app();
      expect(sign()).toBe('');
      await go('/next');
      await pass(150);
      expect(sign()).toBe('');
      await pass(100);
      expect(sign()).toBe(loadingText());
      expect(old()!.closest('[inert]')).toBeNull();
      expect(document.title).toBe('MISH – Old');
      expect(screen.getByRole('heading').textContent).toBe('Old');
    });

    it('a step that comes at once says nothing', async () => {
      app();
      await go('/next');
      await pass(100);
      await act(async () => arrive());
      await pass(2000);
      expect(sign()).toBe('');
    });

    it('it ends with the arrival of the page', async () => {
      app();
      await go('/next');
      await pass(300);
      await act(async () => arrive());
      await pass(500);
      expect(sign()).toBe('');
      expect(screen.getByRole('heading').textContent).toBe('Next');
    });

    it('it gives way to the loading page, which is told that it was said', async () => {
      app();
      await go('/next');
      await pass(1100);
      expect(screen.getByText(/^loading page/)).toBeTruthy();
      expect(screen.getByText('already said')).toBeTruthy();
      expect(sign()).toBe('');
    });

    it('a step that follows quickly waits its own moment', async () => {
      app();
      await go('/next');
      await pass(150);
      await go('/');
      await go('/next?q=a');
      await pass(100);
      expect(sign()).toBe('');
      await pass(150);
      expect(sign()).toBe(loadingText());
    });

    it('Back ends it at once', async () => {
      app();
      await go('/next');
      await pass(300);
      await act(async () => {
        window.history.back();
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(sign()).toBe('');
      await pass(2000);
      expect(sign()).toBe('');
      expect(screen.queryByText(/^loading page/)).toBeNull();
    });

    it('another step while it is shown keeps it, so that it is not said twice', async () => {
      app();
      await go('/next');
      await pass(300);
      await go('/next?q=a');
      expect(sign()).toBe(loadingText());
    });

    it('another step while the loading page is up keeps it there, under the address now on its way', async () => {
      app();
      await go('/next');
      await pass(1100);
      await go('/next?q=a');
      // Past the moment of the sign, before the new step is slow in its own right.
      await pass(300);
      expect(screen.getByText(/^loading page/).textContent).toBe('loading page of /next?q=a');
      expect(old()!.closest('[inert]')).not.toBeNull();
      expect(sign()).toBe('');
    });

    it('a page returned to after its step was left does not show it', async () => {
      app();
      await go('/next');
      await pass(300);
      await act(async () => arrive());
      await pass(500);
      await act(async () => {
        window.history.back();
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(sign()).toBe('');
    });
  });

  it('a quick step shows no loading page', async () => {
    app();
    await go('/next');
    await pass(900);
    expect(screen.queryByText(/^loading page/)).toBeNull();
    expect(old()).not.toBeNull();
    await act(async () => arrive());
    await pass(2000);
    expect(screen.getByRole('heading').textContent).toBe('Next');
    expect(screen.queryByText(/^loading page/)).toBeNull();
  });

  // The loading page goes a moment before the page under it, which is shown again for that moment only (#775).
  it('the page left by the arrival of the next one does not take the focus', async () => {
    app();
    await go('/next');
    await pass(1100);
    await act(async () => arrive());
    await pass(500);
    expect(screen.getByRole('heading').textContent).toBe('Next');
    expect(document.activeElement).toBe(document.body);
  });

  it('a slow one puts the loading page where the old page was, until the new one is there', async () => {
    app();
    await go('/next');
    await pass(1100);
    expect(screen.getByText(/^loading page/)).toBeTruthy();
    // Still mounted, out of reach (and out of sight: SlowStep.module.css).
    expect(old()!.closest('[inert]')).not.toBeNull();
    await act(async () => arrive());
    await pass(500);
    expect(screen.getByRole('heading').textContent).toBe('Next');
    expect(screen.queryByText(/^loading page/)).toBeNull();
  });

  it('going back to the page before it arrives shows that page at once', async () => {
    app();
    await go('/next');
    await pass(1100);
    expect(document.title).toBe('MISH – Loading');
    await act(async () => {
      window.history.back();
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(screen.queryByText(/^loading page/)).toBeNull();
    expect(old()!.closest('[inert]')).toBeNull();
    expect(document.title).toBe('MISH – Old');
    // The focus is taken after the commit that showed the page again.
    await pass(1);
    expect(document.activeElement?.id).toBe('main-content');
  });

  it('a page left behind once is in sight when it is returned to', async () => {
    app();
    await go('/next');
    await pass(1100);
    await act(async () => arrive());
    await pass(500);
    await act(async () => {
      window.history.back();
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(old()!.closest('[inert]')).toBeNull();
    expect(screen.queryByText(/^loading page/)).toBeNull();
  });

  // It takes the id of the content, and the focus of the page returned to would go to it (#762).
  it('Back after the arrival shows the old page without the loading page in between', async () => {
    app();
    await go('/next');
    await pass(1100);
    await act(async () => arrive());
    await pass(500);
    const before = loading.renders;
    routerAlone = true;
    await act(async () => {
      window.history.back();
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(old()).not.toBeNull();
    expect(loading.renders).toBe(before);
  });

  it('after the page arrived, a change of its query or fragment leaves its title and the focus', async () => {
    app();
    await go('/next');
    await pass(1100);
    await act(async () => arrive());
    await pass(500);
    const search = screen.getByRole('textbox', { name: 'search' });
    search.focus();
    for (const address of ['/next?q=a', '/next?q=ab', '/next?q=ab#part']) {
      await go(address);
      await pass(10);
      expect(document.title).toBe('MISH – Next');
      expect(document.activeElement).toBe(search);
    }
  });

  it('the loading page is of the address on its way, so that the header marks that section', async () => {
    app();
    await go('/next?q=a#part');
    await pass(1100);
    expect(screen.getByText(/^loading page/).textContent).toBe('loading page of /next?q=a#part');
  });

  describe('from a scrolled page', () => {
    const scrollTo = vi.fn();
    let unwatch: () => void;
    beforeEach(() => {
      // As the shell does: the place of an entry is noted and returned to by place.ts.
      sessionStorage.clear();
      unwatch = watchPlace();
      vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(5000);
      scrollTo.mockReset();
      vi.stubGlobal('scrollTo', scrollTo);
      vi.stubGlobal('scrollY', 1715);
    });
    afterEach(() => {
      unwatch();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });
    const back = () =>
      act(async () => {
        window.history.back();
        await vi.advanceTimersByTimeAsync(100);
      });

    it('and Back during the wait returns to the place left', async () => {
      app();
      await go('/next');
      await pass(1100);
      scrollTo.mockReset();
      await back();
      expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 1715, behavior: 'instant' });
    });

    it('a link to it during the wait is a new visit, not a return to the place', async () => {
      app();
      await go('/next');
      await pass(1100);
      scrollTo.mockReset();
      await go('/');
      await pass(100);
      expect(scrollTo).not.toHaveBeenCalled();
    });

    // The browser restores it too, where its page is long enough by then: both go to the same place (place.ts).
    it('a quick Back returns to the place too', async () => {
      app();
      await go('/next');
      await pass(500);
      scrollTo.mockReset();
      await back();
      expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 1715, behavior: 'instant' });
    });
  });

  it('a change of the query alone is no step', async () => {
    app();
    await go('/?q=a');
    await pass(2000);
    expect(screen.queryByText(/^loading page/)).toBeNull();
  });
});
