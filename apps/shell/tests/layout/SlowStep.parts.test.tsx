// @vitest-environment jsdom
// #827: a first step by a link to another part of the application keeps the page before until its code has come.
import { act, cleanup, render, screen } from '@testing-library/react';
import { useEffect, type ComponentType } from 'react';
import { BrowserRouter, Route, useNavigate, type NavigateFunction } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { Page } from '@mish/ui/page';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { createEventBus } from '../../src/events';
import { SteppedRoutes } from '../../src/layout/SlowStep';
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
});

const page = (title: string) => () => (
  <Page title={title} siteName="MISH" header={null} footer={null}>
    content
  </Page>
);
let arrive: () => void;
let navigate: NavigateFunction;
function Nav() {
  const own = useNavigate();
  useEffect(() => {
    navigate = own;
  }, [own]);
  return null;
}

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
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
const app = (more: React.ReactNode) =>
  render(
    <I18nextProvider i18n={i18n}>
      <BrowserRouter>
        <Nav />
        <SteppedRoutes>
          <Route path="/old" element={<Old />} />
          {more}
        </SteppedRoutes>
      </BrowserRouter>
    </I18nextProvider>,
  );

describe('a step by a link to a page whose code is not here', () => {
  beforeEach(() => {
    window.history.replaceState({ idx: 0 }, '', '/old');
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('#827: a first step to another part keeps the page before too', async () => {
    vi.useFakeTimers();
    const code = new Promise<{ default: ComponentType<RemoteAppProps> }>((resolve) => {
      arrive = () => resolve({ default: page('Kurz') });
    });
    app(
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
