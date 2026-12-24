// @vitest-environment jsdom
// #775: Back, Forward and Back while the code of the next page is on its way. Forward shows the loading page of that
// part and React only hides the page; the last Back reveals it without running its effects again, so it said neither
// its title nor took the focus.
import { act, cleanup, render } from '@testing-library/react';
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { BrowserRouter } from 'react-router';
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
let toggle: (away: boolean) => void;
function Part() {
  const [away, setAway] = useState(false);
  useEffect(() => {
    toggle = setAway;
  }, []);
  return (
    <Suspense fallback={<Shell title="Kurzy" />}>
      <Shell title="Moje kurzy">
        <input aria-label="search" />
        list
      </Shell>
      {away ? <Never /> : null}
    </Suspense>
  );
}
const pass = () => act(() => vi.advanceTimersByTimeAsync(10));
const app = async () => {
  render(
    <BrowserRouter>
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
