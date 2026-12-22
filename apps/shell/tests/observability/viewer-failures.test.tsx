// @vitest-environment jsdom
// VO-03, FE-07: a failure of the 3D viewer in a remote (which cannot import the shell) reaches RUM.
import { StrictMode } from 'react';
import { cleanup, render } from '@testing-library/react';
import { ModelViewer } from '@mish/3d-viewer';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Fresh modules per test (vi.resetModules): slow on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const RELEASE = '2026.11.28-abcdef1';
const json = (body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } }));

beforeEach(() => vi.resetModules());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function start(releaseArrives: Promise<void> = Promise.resolve()) {
  const { initWebFlags } = await import('@mish/flags/web');
  await initWebFlags({ fetch: json({ rum: true }), logger: { warn: () => undefined } });
  const rum = await import('../../src/observability/rum');
  const send = vi.fn((_url: string, _body: Blob) => true);
  const fetchRelease = json({ version: RELEASE });
  const startRum = () =>
    rum.startShellRum({
      fetch: async () => releaseArrives.then(() => fetchRelease()),
      send,
      observeVitals: () => undefined,
    });
  const sent = async () => {
    const collector = await started;
    (await import('../../src/observability/route-template')).settleRumRoute();
    collector?.flush();
    const bodies = await Promise.all(send.mock.calls.map(([, body]) => body.text()));
    return bodies.flatMap((body) => (JSON.parse(body) as { events: unknown[] }).events);
  };
  const started = startRum();
  return { sent, started };
}

async function brokenViewer() {
  const i18n = await createI18n({ language: 'cs', namespaces: ['viewer'] });
  render(
    <StrictMode>
      <I18nextProvider i18n={i18n}>
        <ModelViewer
          models={[{ id: 'femur', url: '/api/models/femur/file' }]}
          activeModelId="femur"
          modelName="Stehenní kost"
          detectWebGL2={() => false}
        />
      </I18nextProvider>
    </StrictMode>,
  );
}

const noWebgl = { type: 'error', source: 'boundary', name: 'Error', message: '3D viewer: webgl-unavailable' };

describe('3D viewer failures in RUM', () => {
  it('sends one error event for a viewer without WebGL 2, with nothing about the model', async () => {
    const { sent, started } = await start();
    await started;
    await brokenViewer();
    expect(await sent()).toEqual([noWebgl]);
  });

  it('listens from the first moment, before release.json has arrived', async () => {
    let arrive: () => void = () => undefined;
    const release = new Promise<void>((resolve) => (arrive = resolve));
    const { sent } = await start(release);
    window.dispatchEvent(new CustomEvent('mish:failure', { detail: { kind: 'render', errorName: 'TypeError' } }));
    arrive();
    expect(await sent()).toEqual([
      { type: 'error', source: 'boundary', name: 'TypeError', message: '3D viewer: render' },
    ]);
  });

  // #527: a lazy part of a remote whose code did not arrive comes the same way.
  it('names a lazy section that did not load', async () => {
    const { sent, started } = await start();
    await started;
    window.dispatchEvent(new CustomEvent('mish:failure', { detail: { kind: 'chunk', errorName: 'ChunkLoadError' } }));
    expect(await sent()).toEqual([
      { type: 'error', source: 'boundary', name: 'ChunkLoadError', message: 'lazy section: chunk' },
    ]);
  });

  it('takes only an HTTP status for a status', async () => {
    const { sent, started } = await start();
    await started;
    for (const status of [42, 99, 600, 503.5, Number.NaN, 100, 599]) {
      window.dispatchEvent(
        new CustomEvent('mish:failure', { detail: { kind: 'download', errorName: 'Error', status } }),
      );
    }
    expect((await sent()).map((event) => (event as { message: string }).message)).toEqual([
      ...Array<string>(5).fill('3D viewer: download'),
      '3D viewer: download 100',
      '3D viewer: download 599',
    ]);
  });

  it('takes only the closed fields of the event, whoever dispatched it', async () => {
    const { sent, started } = await start();
    await started;
    const dispatch = (detail: unknown) => window.dispatchEvent(new CustomEvent('mish:failure', { detail }));
    dispatch(null);
    dispatch({ kind: 'jan.novak@example.com', errorName: 'Error' });
    dispatch({ kind: 'download', errorName: 'https://example.com/a', status: '403', message: 'femur.glb' });
    dispatch({ kind: 'download', errorName: 'DownloadError', status: 503, url: '/api/models/femur/file' });
    expect(await sent()).toEqual([
      { type: 'error', source: 'boundary', name: 'Other', message: '3D viewer: download' },
      { type: 'error', source: 'boundary', name: 'DownloadError', message: '3D viewer: download 503' },
    ]);
  });
});
