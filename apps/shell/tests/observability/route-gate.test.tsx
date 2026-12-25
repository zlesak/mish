// @vitest-environment jsdom
// DEVCR-V5 MAJOR 1: TTFB and FCP arrive before a remote's page renders. They must carry that page's template, never
// /unmatched (which is for 404s only): RUM holds events until the first real page publishes its template.
import { act, lazy, Suspense, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import type { RumOptions } from '@mish/rum';
import { freshAuth } from '../auth';

// Each test imports fresh modules (vi.resetModules); on a loaded machine that can take seconds (DEVCR-V4 MINOR-5).
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

type Metric = Parameters<Parameters<NonNullable<RumOptions['observeVitals']>>[0]>[0];
const ttfb = { name: 'TTFB', value: 120, rating: 'good' } as Metric;
const release = vi.fn(async () => new Response(JSON.stringify({ version: '2026.11.28-abcdef1' }), { status: 200 }));

// React's `act` wants this flag; Testing Library sets it only when the test globals exist, which vitest does not provide.
// Without it every update that lands while an `act` scope is open (an async fetch of the page) prints "not configured to
// support act(...)". Testing Library still turns it off for the length of a `waitFor` and back.
const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
beforeAll(() => {
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => {
  delete actEnvironment.IS_REACT_ACT_ENVIRONMENT;
});
let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
});
let root: Root | undefined;
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function setup(path: string) {
  await freshAuth(null);
  const { ShellPage } = await import('../../src/layout/ShellPage');
  const { NotFoundPage } = await import('../../src/errors/NotFoundPage');
  const rum = await import('../../src/observability/rum');
  const send = vi.fn((_url: string, _body: Blob) => true);
  let report: (metric: Metric) => void = () => undefined;
  const started = (await rum.startShellRum({
    fetch: release,
    send,
    observeVitals: (r) => {
      report = r;
    },
  }))!;
  // A remote whose code is still loading: the shell shows its placeholder page meanwhile.
  let loaded: (module: { default: ComponentType }) => void = () => undefined;
  const Remote = lazy(() => new Promise<{ default: ComponentType }>((resolve) => (loaded = resolve)));
  const RemotePages = () => (
    <Routes>
      <Route path=":modelId" element={<ShellPage title="Model">x</ShellPage>} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
  root = createRoot(document.createElement('div'));
  await act(async () =>
    root!.render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route
              path="/models/*"
              element={
                <Suspense
                  fallback={
                    <ShellPage title="Načítám…" placeholder>
                      …
                    </ShellPage>
                  }
                >
                  <Remote />
                </Suspense>
              }
            />
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </MemoryRouter>
      </I18nextProvider>,
    ),
  );
  const sent = async () =>
    Promise.all(
      send.mock.calls.map(async ([, body]) => JSON.parse(await body.text()) as { route: string; remote?: string }),
    );
  return {
    report: (m: Metric) => report(m),
    flush: () => started.flush(),
    sent,
    renderRemote: () => act(async () => loaded({ default: RemotePages })),
  };
}

describe('RUM route of early vitals', () => {
  it('a vital before the remote renders carries the remote page template (/models/:modelId), not /unmatched', async () => {
    const { report, flush, sent, renderRemote } = await setup('/models/sample');
    report(ttfb);
    flush();
    expect(await sent()).toEqual([]); // held: no page has published its template yet
    await renderRemote();
    flush();
    expect((await sent()).map(({ route, remote }) => ({ route, remote }))).toEqual([
      { route: '/models/:modelId', remote: 'models' },
    ]);
  });

  it('a real 404 still is /unmatched', async () => {
    const { report, flush, sent } = await setup('/does-not-exist');
    report(ttfb);
    flush();
    expect((await sent()).map(({ route }) => route)).toEqual(['/unmatched']);
  });

  it('a 404 under a remote is /unmatched once the remote renders it', async () => {
    const { report, flush, sent, renderRemote } = await setup('/models/a/b');
    report(ttfb);
    await renderRemote();
    flush();
    expect((await sent()).map(({ route, remote }) => ({ route, remote }))).toEqual([
      { route: '/unmatched', remote: 'models' },
    ]);
  });

  it('a remote that never renders: after the bounded wait the vital goes with the mount point (/models)', async () => {
    const { report, flush, sent } = await setup('/models/sample');
    report(ttfb);
    await act(async () => vi.advanceTimersByTime(10_000));
    flush();
    expect((await sent()).map(({ route, remote }) => ({ route, remote }))).toEqual([
      { route: '/models', remote: 'models' },
    ]);
  });

  it('the page is hidden before the remote renders: the held vital is sent with the mount point', async () => {
    const { report, sent } = await setup('/models/sample');
    report(ttfb);
    window.dispatchEvent(new Event('pagehide'));
    expect((await sent()).map(({ route }) => route)).toEqual(['/models']);
  });

  it('boundary errors before RUM starts are kept (a few) and sent once it runs (NIT 5)', async () => {
    const rum = await import('../../src/observability/rum');
    for (let i = 0; i < 8; i++) rum.reportBoundaryError(new TypeError(`early ${i}`));
    const send = vi.fn((_url: string, _body: Blob) => true);
    const started = (await rum.startShellRum({ fetch: release, send, observeVitals: () => undefined }))!;
    await act(async () => vi.advanceTimersByTime(10_000));
    started.flush();
    const events = (JSON.parse(await send.mock.calls[0]![1].text()) as { events: { message: string }[] }).events;
    expect(events.map((e) => e.message)).toEqual(['early 0', 'early 1', 'early 2', 'early 3', 'early 4']);
  });

  // DEVCR-V5 MINOR 3: a remote whose code fails to load is not a 404: its events go under the mount point.
  it('a remote that fails to load: its events and the boundary error go under /models, not /unmatched', async () => {
    await freshAuth(null);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { RemoteRoute } = await import('../../src/RemoteRoute');
    const { createEventBus } = await import('../../src/events');
    const rum = await import('../../src/observability/rum');
    const send = vi.fn((_url: string, _body: Blob) => true);
    let report: (metric: Metric) => void = () => undefined;
    const started = (await rum.startShellRum({ fetch: release, send, observeVitals: (r) => (report = r) }))!;
    const broken = lazy<ComponentType<RemoteAppProps>>(() =>
      Promise.reject(new TypeError('Failed to fetch remoteEntry')),
    );
    report(ttfb);
    root = createRoot(document.createElement('div'));
    await act(async () =>
      root!.render(
        <I18nextProvider i18n={i18n}>
          <MemoryRouter initialEntries={['/models/sample']}>
            <Routes>
              <Route
                path="/models/*"
                element={<RemoteRoute name="models" remote={broken} events={createEventBus()} />}
              />
            </Routes>
          </MemoryRouter>
        </I18nextProvider>,
      ),
    );
    started.flush();
    const bodies = await Promise.all(
      send.mock.calls.map(async ([, body]) => JSON.parse(await body.text()) as { route: string; remote?: string }),
    );
    expect(bodies.map(({ route, remote }) => `${route} ${remote}`)).toEqual(['/models models']);
  });

  // DEVCR-V5 MINOR 2: web-vitals reports LCP only after the first input (often the click that navigates away). Load
  // metrics (TTFB, FCP, LCP) belong to the page that loaded, the first one that settled.
  it('LCP reported after a navigation goes to the page that loaded; a page-lifetime metric to the current one', async () => {
    const gate = await import('../../src/observability/route-template');
    const rum = await import('../../src/observability/rum');
    const send = vi.fn((_url: string, _body: Blob) => true);
    let report: (metric: Metric) => void = () => undefined;
    const started = (await rum.startShellRum({ fetch: release, send, observeVitals: (r) => (report = r) }))!;
    gate.publishRumRoute({ route: '/info', remote: 'shell' }, true);
    report(ttfb);
    gate.publishRumRoute({ route: '/', remote: 'shell' }, true); // the user clicked "MISH"
    report({ name: 'LCP', value: 900, rating: 'good' } as Metric);
    report({ name: 'INP', value: 40, rating: 'good' } as Metric);
    started.flush();
    const bodies = await Promise.all(
      send.mock.calls.map(
        async ([, body]) => JSON.parse(await body.text()) as { route: string; events: { name: string }[] },
      ),
    );
    expect(bodies.map((b) => `${b.route}: ${b.events.map((e) => e.name).join(',')}`)).toEqual([
      '/info: TTFB,LCP',
      '/: INP',
    ]);
  });
});
