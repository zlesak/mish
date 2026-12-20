// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NavigationFocusRequest, useFocusAfterNavigation } from '../../src/layout/navigationFocus';

// #385 A: a remote's page with its own loading state (CoursePage: <Page> with a skeleton, then <Overview> with its own
// <Page>) is two different components, so React remounts the page together with <main id="main-content">. The focus a
// navigation handed to the loading page's <main> must not drop to <body>: it goes to the new page's main content.
function ShellPageStub({ children }: { children: ReactNode }) {
  useFocusAfterNavigation(true);
  return (
    <main id="main-content" tabIndex={-1}>
      {children}
    </main>
  );
}

function Loading() {
  return <ShellPageStub>Načítám…</ShellPageStub>;
}

function Loaded() {
  return (
    <ShellPageStub>
      <h2 id="section">Kurz</h2>
      <button type="button">Začít</button>
    </ShellPageStub>
  );
}

/** A remote route with a loading state: a different component type until the data are in. */
function CourseRoute() {
  const [ready, setReady] = useState(false);
  // The data arriving (or being read again) is driven by the test; the controls sit outside the page and a synthetic
  // click on them moves no focus.
  return (
    <>
      <span hidden>
        <button type="button" data-testid="finish" onClick={() => setReady(true)} />
        <button type="button" data-testid="again" onClick={() => setReady(false)} />
      </span>
      {ready ? <Loaded /> : <Loading />}
    </>
  );
}

function renderAt(path: string) {
  const router = createMemoryRouter(
    [
      { path: '/dashboard', element: <Loaded /> },
      { path: '/courses/:id', element: <CourseRoute /> },
      { path: '/info', element: <CourseRoute /> },
    ].map((route) => ({
      ...route,
      element: (
        <>
          <NavigationFocusRequest />
          {route.element}
        </>
      ),
    })),
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return (to: string) => router.navigate(to);
}

beforeEach(() => {
  window.scrollTo = vi.fn() as typeof window.scrollTo;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('#385 A: focus after a navigation to a page with its own loading state', () => {
  it('the loading page takes the focus, and when the loaded page replaces it the new main content gets it', async () => {
    const go = renderAt('/dashboard');
    await act(() => go('/courses/c1'));
    const loadingMain = document.getElementById('main-content');
    expect(document.activeElement).toBe(loadingMain);
    fireEvent.click(screen.getByTestId('finish'));
    const main = document.getElementById('main-content')!;
    expect(main).not.toBe(loadingMain);
    expect(loadingMain!.isConnected).toBe(false);
    expect(document.activeElement).toBe(main);
  });

  it('the page is brought to the top once, when the navigation is taken; the remount moves the focus only', async () => {
    const go = renderAt('/dashboard');
    await act(() => go('/courses/c1'));
    expect(window.scrollTo).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('finish'));
    expect(document.activeElement).toBe(document.getElementById('main-content'));
    expect(window.scrollTo).toHaveBeenCalledTimes(1);
  });

  it('a page that remounts more than once (loading, loaded, loading again) keeps the focus in the main content', async () => {
    const go = renderAt('/dashboard');
    await act(() => go('/courses/c1'));
    fireEvent.click(screen.getByTestId('finish'));
    fireEvent.click(screen.getByTestId('again'));
    fireEvent.click(screen.getByTestId('finish'));
    expect(document.activeElement).toBe(document.getElementById('main-content'));
  });

  it('a fragment target of the navigation is focused again on the loaded page', async () => {
    const go = renderAt('/dashboard');
    Element.prototype.scrollIntoView = vi.fn();
    await act(() => go('/info#section'));
    // The loading page has no #section yet: its main content takes the focus.
    expect(document.activeElement?.id).toBe('main-content');
    fireEvent.click(screen.getByTestId('finish'));
    expect(document.activeElement).toBe(document.getElementById('section'));
  });

  it('a fragment target is scrolled to once: a later remount gives it the focus back without scrolling again', async () => {
    const go = renderAt('/dashboard');
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    await act(() => go('/info#section'));
    fireEvent.click(screen.getByTestId('finish'));
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    // The user scrolls (no focusin) and the focus falls to <body> without one too (a click on plain text, blur()).
    (document.activeElement as HTMLElement).blur();
    fireEvent.click(screen.getByTestId('again'));
    fireEvent.click(screen.getByTestId('finish'));
    expect(document.activeElement).toBe(document.getElementById('section'));
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('focus that fell to <body> without a focusin keeps the request: a later remount puts it on the main content', async () => {
    const go = renderAt('/dashboard');
    await act(() => go('/courses/c1'));
    fireEvent.click(screen.getByTestId('finish'));
    (document.activeElement as HTMLElement).blur();
    fireEvent.click(screen.getByTestId('again'));
    expect(document.activeElement).toBe(document.getElementById('main-content'));
    expect(window.scrollTo).toHaveBeenCalledTimes(1);
  });

  it('focus the user moved elsewhere is never taken back when the page remounts later', async () => {
    const go = renderAt('/dashboard');
    await act(() => go('/courses/c1'));
    fireEvent.click(screen.getByTestId('finish'));
    const start = screen.getByRole('button', { name: 'Začít' });
    start.focus();
    expect(document.activeElement).toBe(start);
    // The user's control goes away with a remount (an editor's own save): the shell leaves the focus alone.
    fireEvent.click(screen.getByTestId('again'));
    fireEvent.click(screen.getByTestId('finish'));
    expect(document.activeElement).toBe(document.body);
  });

  it('a remount without a navigation before it (a page loaded directly) leaves the focus to the browser', () => {
    renderAt('/courses/c1');
    fireEvent.click(screen.getByTestId('finish'));
    expect(document.activeElement).toBe(document.body);
  });
});
