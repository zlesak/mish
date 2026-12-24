// @vitest-environment jsdom
// #763: a step inside a part of the application whose code is slow says so, like a page opened directly; a quick one
// shows nothing but the old page and then the new one.
import { act, cleanup, render, screen } from '@testing-library/react';
import { lazy, Suspense, useEffect, type ComponentType } from 'react';
import { BrowserRouter, Route, Routes, useNavigate, type NavigateFunction } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SlowStep } from '../../src/layout/SlowStep';

vi.mock('../../src/layout/PageLoading', async () => {
  const { useLocation } = await import('react-router');
  return { PageLoading: () => <p>loading page of {useLocation().pathname}</p> };
});

let navigate: NavigateFunction;
let arrive: () => void;
function Old() {
  const own = useNavigate();
  useEffect(() => {
    navigate = own;
  }, [own]);
  return (
    <main id="main-content" tabIndex={-1}>
      <input aria-label="old page" />
    </main>
  );
}

function app() {
  const Next = lazy(
    () =>
      new Promise<{ default: ComponentType }>((resolve) => {
        arrive = () =>
          resolve({
            default: () => (
              <>
                <h1>next page</h1>
                <input aria-label="search" />
              </>
            ),
          });
      }),
  );
  return render(
    <BrowserRouter>
      <SlowStep>
        <Suspense fallback={<p>boundary</p>}>
          <Routes>
            <Route path="/" element={<Old />} />
            <Route path="/next" element={<Next />} />
          </Routes>
        </Suspense>
      </SlowStep>
    </BrowserRouter>,
  );
}
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const old = () => screen.queryByRole('textbox', { name: 'old page' });
const go = (to: string | number) => act(async () => void (typeof to === 'number' ? navigate(to) : navigate(to)));

describe('#763: a slow step inside the application', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('a quick step shows no loading page', async () => {
    app();
    await go('/next');
    await pass(900);
    expect(screen.queryByText(/^loading page/)).toBeNull();
    expect(old()).not.toBeNull();
    await act(async () => arrive());
    await pass(2000);
    expect(screen.getByRole('heading').textContent).toBe('next page');
    expect(screen.queryByText(/^loading page/)).toBeNull();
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
    expect(screen.getByRole('heading').textContent).toBe('next page');
    expect(screen.queryByText(/^loading page/)).toBeNull();
  });

  it('going back to the page before it arrives shows that page at once', async () => {
    app();
    document.title = 'MISH – Old';
    await go('/next');
    await pass(1100);
    document.title = 'MISH – Loading';
    await act(async () => {
      window.history.back();
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(screen.queryByText(/^loading page/)).toBeNull();
    expect(old()!.closest('[inert]')).toBeNull();
    expect(document.title).toBe('MISH – Old');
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

  it('after the page arrived, a change of its query or fragment leaves its title and the focus', async () => {
    app();
    document.title = 'MISH – Old';
    await go('/next');
    await pass(1100);
    await act(async () => arrive());
    await pass(500);
    document.title = 'MISH – Next';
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
    await go('/next');
    await pass(1100);
    expect(screen.getByText(/^loading page/).textContent).toBe('loading page of /next');
  });

  it('a change of the query alone is no step', async () => {
    app();
    await go('/?q=a');
    await pass(2000);
    expect(screen.queryByText(/^loading page/)).toBeNull();
  });
});
