// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { BrowserRouter, createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAIN_CONTENT_ID, SAME_PAGE_STATE } from '@mish/ui/page';
import { KEEP_FOCUS, NavigationFocusRequest, useFocusAfterNavigation } from '../../src/layout/navigationFocus';

// Focus after a client-side navigation to a URL fragment (#249): the element gets the focus; the page scrolls only when
// the element is not already on screen (the reader's segment click must not move the page).
function Page() {
  useFocusAfterNavigation(true);
  return (
    <main id="main-content" tabIndex={-1}>
      <h2 id="target">Cíl</h2>
    </main>
  );
}

function renderAt(path: string) {
  const router = createMemoryRouter(
    [
      {
        path: '*',
        element: (
          <>
            <NavigationFocusRequest />
            <Page />
          </>
        ),
      },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return (to: string, state?: unknown) => router.navigate(to, { state });
}

const rect = (top: number, bottom: number) => ({ top, bottom }) as DOMRect;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('focus after navigation to a fragment', () => {
  it('#249: a target already on screen gets the focus without scrolling', async () => {
    const go = renderAt('/chapter');
    const target = document.getElementById('target')!;
    target.scrollIntoView = vi.fn();
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(rect(120, 160));
    await act(() => go('/chapter?subchapter=s2#target'));
    expect(document.activeElement).toBe(target);
    expect(target.scrollIntoView).not.toHaveBeenCalled();
  });

  it('#249: a target below the viewport (or above it) is scrolled to the top, as before', async () => {
    const go = renderAt('/chapter');
    const target = document.getElementById('target')!;
    target.scrollIntoView = vi.fn();
    const box = vi
      .spyOn(target, 'getBoundingClientRect')
      .mockReturnValue(rect(window.innerHeight + 10, window.innerHeight + 50));
    await act(() => go('/chapter?subchapter=s2#target'));
    expect(document.activeElement).toBe(target);
    expect(target.scrollIntoView).toHaveBeenCalledWith({ block: 'start' });
    box.mockReturnValue(rect(-40, -10));
    await act(() => go('/chapter?subchapter=s3#target'));
    expect(target.scrollIntoView).toHaveBeenCalledTimes(2);
  });

  it('#249: on another page the target is brought to the top even when it is on screen (footer link to a section)', async () => {
    const go = renderAt('/');
    const target = document.getElementById('target')!;
    target.scrollIntoView = vi.fn();
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(rect(120, 160));
    await act(() => go('/info#target'));
    expect(document.activeElement).toBe(target);
    expect(target.scrollIntoView).toHaveBeenCalledWith({ block: 'start' });
  });
});

describe('a navigation that keeps the focus (#456: the guided tour walks the pages)', () => {
  it('leaves the focus where it is (the tour’s step) and still starts the new page at the top', async () => {
    const go = renderAt('/dashboard');
    const step = document.createElement('button');
    document.body.append(step);
    step.focus();
    const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    await act(() => go('/models', KEEP_FOCUS));
    expect(document.activeElement).toBe(step);
    expect(scroll).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'instant' });
    // An ordinary navigation afterwards takes the focus to the page again.
    document.getElementById('target')!.scrollIntoView = vi.fn();
    await act(() => go('/chapters#target'));
    expect(document.activeElement?.id).toBe('target');
    step.remove();
  });

  it('keepScroll: the same form goes on under another address (#590): focus, cursor and scroll stay', async () => {
    const go = renderAt('/quizzes/new');
    const field = document.createElement('input');
    field.value = 'rozepsané';
    document.body.append(field);
    field.focus();
    field.setSelectionRange(3, 3);
    const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    await act(() => go('/quizzes/q1/edit', SAME_PAGE_STATE));
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(3);
    expect(scroll).not.toHaveBeenCalled();
    field.remove();
  });

  it('Back or Forward later onto an entry the tour pushed moves the focus to the page as usual (the state stays in the history)', async () => {
    function Main() {
      useFocusAfterNavigation(true);
      return (
        <main id={MAIN_CONTENT_ID} tabIndex={-1}>
          stránka
        </main>
      );
    }
    const router = createMemoryRouter(
      [
        {
          path: '*',
          element: (
            <>
              <NavigationFocusRequest />
              <Main />
            </>
          ),
        },
      ],
      { initialEntries: ['/dashboard'] },
    );
    render(<RouterProvider router={router} />);
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    await act(() => router.navigate('/models', { state: KEEP_FOCUS }));
    await act(() => router.navigate('/chapters', { state: KEEP_FOCUS }));
    // The tour is over; the user goes on by an ordinary link, then presses Back.
    await act(() => router.navigate('/quizzes'));
    const elsewhere = document.createElement('button');
    document.body.append(elsewhere);
    elsewhere.focus();
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe('/chapters');
    expect(document.activeElement?.id).toBe(MAIN_CONTENT_ID);
    elsewhere.focus();
    await act(() => router.navigate(1));
    expect(document.activeElement?.id).toBe(MAIN_CONTENT_ID);
    elsewhere.remove();
  });

  it.each(['#%', '#%E0%A4%A'])('#847: a broken address %s does not end the page', async (hash) => {
    window.history.replaceState(null, '', '/chapter');
    render(
      <BrowserRouter>
        <NavigationFocusRequest />
        <Page />
      </BrowserRouter>,
    );
    // The address changed by hand on the open page, then left, and come back to by Back.
    await act(async () => {
      window.history.pushState(null, '', `/chapter${hash}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(document.getElementById('target')).not.toBeNull();
  });
});
