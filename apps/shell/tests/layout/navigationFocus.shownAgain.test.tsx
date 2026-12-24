// @vitest-environment jsdom
// #775: Back, Forward and Back while the code of the next page is on its way. Forward shows the loading page of that
// part and React only hides the page; the last Back reveals it without running its effects again, so it said neither
// its title nor took the focus.
import { act, cleanup, render, screen } from '@testing-library/react';
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { BrowserRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Page } from '@mish/ui/page';
import { NavigationFocusRequest, useFocusAfterNavigation } from '../../src/layout/navigationFocus';

function Shell({ title, children }: { title: string; children?: ReactNode }) {
  useFocusAfterNavigation(true);
  return (
    <Page title={title} siteName="MISH" header={null} footer={null}>
      {children}
    </Page>
  );
}

const Never = lazy(() => new Promise<never>(() => undefined));
let navigate: NavigateFunction;
let toggle: (away: boolean) => void;
/** The part's page hidden by its loading page: while told to, or while the address is the one of a page that never comes. */
function Part() {
  const own = useNavigate();
  const { pathname } = useLocation();
  const [away, setAway] = useState(false);
  useEffect(() => {
    navigate = own;
    toggle = setAway;
  }, [own]);
  return (
    <Suspense fallback={<Shell title="Kurzy" />}>
      <Shell title="Moje kurzy">
        <input aria-label="search" />
        list
      </Shell>
      {away || pathname === '/next' ? <Never /> : null}
    </Suspense>
  );
}
const pass = () => act(() => vi.advanceTimersByTimeAsync(10));
const app = async () => {
  render(
    // Without transitions a navigation shows the loading page, as a step of the history does in a browser.
    <BrowserRouter useTransitions={false}>
      <NavigationFocusRequest />
      <Part />
    </BrowserRouter>,
  );
  await pass();
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('#775: a page shown again after its loading page', () => {
  it('has its title and the focus', async () => {
    vi.useFakeTimers();
    await app();
    act(() => toggle(true));
    await pass();
    expect(document.title).toBe('MISH – Kurzy');
    act(() => toggle(false));
    await pass();
    expect(document.title).toBe('MISH – Moje kurzy');
    expect(document.activeElement?.id).toBe('main-content');
    expect(document.activeElement?.textContent).toContain('list');
  });

  // Back reveals the page on the entry it last ran on, so it does not take the request of this navigation itself.
  it('leaves no request behind for a later change of the query', async () => {
    window.history.replaceState(null, '', '/');
    vi.useFakeTimers();
    await app();
    await act(async () => void (await navigate('/next')));
    await pass();
    expect(document.title).toBe('MISH – Kurzy');
    await act(async () => {
      window.history.back();
      await vi.advanceTimersByTimeAsync(100);
    });
    await pass();
    expect(document.title).toBe('MISH – Moje kurzy');
    const search = screen.getByRole('textbox', { name: 'search' });
    search.focus();
    await act(async () => void (await navigate('/?q=a', { replace: true })));
    await pass();
    expect(document.activeElement).toBe(search);
  });

  it('leaves the focus that is somewhere', async () => {
    vi.useFakeTimers();
    const outside = document.body.appendChild(document.createElement('button'));
    await app();
    act(() => toggle(true));
    await pass();
    outside.focus();
    act(() => toggle(false));
    await pass();
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });
});
