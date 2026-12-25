// @vitest-environment jsdom
// #823, #827: a step to a page whose code is not here keeps the page before, whether it is a link to another part of
// the application or Back and Forward.
import { act, cleanup, render, screen } from '@testing-library/react';
import { lazy, useEffect, type ComponentType } from 'react';
import { BrowserRouter, Route, useNavigate, type NavigateFunction } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { Page, watchHistorySteps } from '@mish/ui/page';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { createEventBus } from '../../src/events';
import { SteppedRoutes } from '../../src/layout/SlowStep';
import { holdUnseenSteps } from '../../src/layout/unseenStep';
import { lazyRemote, RemoteRoute } from '../../src/RemoteRoute';

vi.mock('../../src/layout/PageLoading', async () => {
  const { Page } = await import('@mish/ui/page');
  return {
    Waiting: () => null,
    PageLoading: () => (
      <Page title="Loading" siteName="MISH" header={null} footer={null}>
        <p>loading page</p>
      </Page>
    ),
  };
});

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell'] });
  // As bootstrap.tsx does.
  watchHistorySteps();
  holdUnseenSteps();
});

const page = (title: string) => () => (
  <Page title={title} siteName="MISH" header={null} footer={null}>
    content
  </Page>
);
let arrive: () => void;
/** A lazy page whose code comes when the test says so. */
function held(title: string) {
  return lazy(
    () =>
      new Promise<{ default: ComponentType }>((resolve) => {
        arrive = () => resolve({ default: page(title) });
      }),
  );
}
let navigate: NavigateFunction;
function Nav() {
  const own = useNavigate();
  useEffect(() => {
    navigate = own;
  }, [own]);
  return null;
}

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
/** Back (-1) or Forward (1) as the browser does it, with the step that is sent again a moment later. */
const step = async (delta: number) => {
  await act(async () => {
    window.history.go(delta);
    await vi.advanceTimersByTimeAsync(20);
  });
  await pass(20);
};
const headings = () => screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent);
const sign = () => document.querySelector('[aria-live="polite"]')!.textContent;
const oldPageStays = async (title: string, next: string) => {
  expect(headings()).toEqual([title]);
  expect(screen.getAllByRole('main')).toHaveLength(1);
  expect(document.title).toBe(`MISH – ${title}`);
  await pass(200);
  expect(sign()).toBe(i18n.t('remote.loading', { ns: 'shell' }));
  expect(headings()).toEqual([title]);
  await pass(900);
  expect(screen.getByText('loading page')).toBeTruthy();
  await act(async () => arrive());
  await pass(500);
  expect(headings()).toEqual([next]);
  expect(screen.getAllByRole('main')).toHaveLength(1);
};

const Old = page('Old');
const app = (next: ComponentType, more?: React.ReactNode) =>
  render(
    <I18nextProvider i18n={i18n}>
      <BrowserRouter>
        <Nav />
        <SteppedRoutes>
          <Route path="/old" element={<Old />} />
          <Route path="/next" element={<NextPage as={next} />} />
          {more}
        </SteppedRoutes>
      </BrowserRouter>
    </I18nextProvider>,
  );
function NextPage({ as: Component }: { as: ComponentType }) {
  return <Component />;
}

describe('a step to a page whose code is not here', () => {
  beforeEach(() => {
    window.history.replaceState({ idx: 0 }, '', '/old');
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('#823: Forward keeps the page before, with its title and one main; Back to a page shown goes at once', async () => {
    // The entry ahead, left by the document as it was before a reload.
    window.history.pushState({ idx: 1 }, '', '/next');
    await new Promise<void>((resolve) => {
      window.addEventListener('popstate', () => resolve(), { once: true });
      window.history.back();
    });
    vi.useFakeTimers();
    app(held('Next'));
    await pass(10);
    // What the listeners after the hold hear, the router's among them: React takes the page away at once for a step it
    // hears in the browser's own event (not under `act`, so the e2e test shows that; here the event is looked at).
    const heard: boolean[] = [];
    const listen = (event: Event) => heard.push(event.isTrusted);
    window.addEventListener('popstate', listen);
    await step(1);
    expect(heard).toEqual([false]);
    await oldPageStays('Old', 'Next');

    // Both were shown: the router hears the browser's own event, and nothing waits.
    await act(async () => {
      window.history.back();
      await vi.advanceTimersByTimeAsync(0);
    });
    await pass(1);
    expect(headings()).toEqual(['Old']);
    expect(heard).toEqual([false, true]);
    window.removeEventListener('popstate', listen);
  });

  it('#827: a first step to another part keeps the page before too', async () => {
    vi.useFakeTimers();
    const code = new Promise<{ default: ComponentType<RemoteAppProps> }>((resolve) => {
      arrive = () => resolve({ default: page('Kurz') });
    });
    app(
      page('unused'),
      <Route
        path="/courses/*"
        element={<RemoteRoute name="courses" remote={lazyRemote(() => code)} events={createEventBus()} />}
      />,
    );
    await pass(10);
    await act(async () => void navigate('/courses'));
    await oldPageStays('Old', 'Kurz');
  });
});
