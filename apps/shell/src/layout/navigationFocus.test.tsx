// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NavigationFocusRequest, useFocusAfterNavigation } from './navigationFocus';

// Focus after a client-side navigation to a URL fragment (#249): the element gets the focus; the page scrolls only when
// the element is not already on screen (the reader's segment click must not move the page).
function Page() {
  useFocusAfterNavigation(true);
  return (
    <main id="main" tabIndex={-1}>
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
  return (to: string) => router.navigate(to);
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
