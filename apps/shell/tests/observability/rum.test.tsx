// @vitest-environment jsdom
// W12 → W13: the shell starts @mish/rum with the release version, the router's route template and the `rum` flag.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RumOptions } from '@mish/rum';

type Metric = Parameters<Parameters<NonNullable<RumOptions['observeVitals']>>[0]>[0];

// Fresh modules per test (vi.resetModules): slow on a loaded machine (DEVCR-V4 MINOR-5).
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const RELEASE = '2026.11.28-abcdef1';
const json = (body: unknown, status = 200) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
const lcp = { name: 'LCP', value: 1234.567, rating: 'good' } as Metric;

beforeEach(() => vi.resetModules());
afterEach(() => vi.restoreAllMocks());

async function start(releaseBody: unknown, flags: unknown = { rum: true }) {
  const { initWebFlags } = await import('@mish/flags/web');
  await initWebFlags({ fetch: json(flags), logger: { warn: () => undefined } });
  const rum = await import('../../src/observability/rum');
  const send = vi.fn((_url: string, _body: Blob) => true);
  let report: ((metric: Metric) => void) | undefined;
  const fetchRelease = json(releaseBody);
  const started = await rum.startShellRum({
    fetch: fetchRelease,
    send,
    observeVitals: (r) => {
      report = r;
    },
  });
  return { rum, started, send, report: (metric: Metric) => report?.(metric), fetchRelease };
}

const sentBody = async (send: ReturnType<typeof vi.fn>) =>
  JSON.parse(await (send.mock.calls[0]![1] as Blob).text()) as Record<string, unknown>;

describe('shell RUM', () => {
  it('sends web-vitals with the release from release.json and the route template, not the path', async () => {
    window.history.replaceState(null, '', '/models/6650f1a2b3c4d5e6f7a8b9c0');
    const { started, send, report, fetchRelease } = await start({ version: RELEASE, remotes: [] });
    expect(fetchRelease).toHaveBeenCalledWith('/release.json', expect.objectContaining({ credentials: 'omit' }));
    (await import('../../src/observability/route-template')).settleRumRoute(); // no page renders in this test (route-gate.test.tsx does)
    report(lcp);
    started!.flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toBe('/api/rum');
    const body = await sentBody(send);
    expect(body).toMatchObject({ release: RELEASE, route: '/unmatched' });
    expect(JSON.stringify(body)).not.toContain('6650f1a2');
  });

  it('the rum flag switched off on the server: nothing is sent (kill switch)', async () => {
    const { started, send, report } = await start({ version: RELEASE }, { rum: false });
    (await import('../../src/observability/route-template')).settleRumRoute();
    report(lcp);
    started!.flush();
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ['no release.json (dev server)', { code: 'NOT_FOUND' }],
    ['a version in an unknown format', { version: 'latest' }],
  ])('%s: RUM does not start (the server would refuse the events)', async (_, body) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { started } = await start(body);
    expect(started).toBeUndefined();
  });

  it('#993: the code of a fault goes with it, also when it happened before RUM ran', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const early = await import('../../src/observability/rum');
    early.reportBoundaryError(new TypeError('early'), '7B1E-00FA');
    const { send } = await start({ version: RELEASE });
    (await import('../../src/observability/route-template')).settleRumRoute();
    expect((await sentBody(send))['events']).toEqual([
      { type: 'error', source: 'boundary', name: 'TypeError', message: 'early', fault: '7B1E-00FA' },
    ]);
  });

  it('boundary errors go to RUM once it runs', async () => {
    const { rum, started, send } = await start({ version: RELEASE });
    (await import('../../src/observability/route-template')).settleRumRoute();
    rum.reportBoundaryError(new TypeError('x is undefined'));
    started!.flush();
    const body = await sentBody(send);
    expect(body['events']).toEqual([
      { type: 'error', source: 'boundary', name: 'TypeError', message: 'x is undefined' },
    ]);
  });
});
