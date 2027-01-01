// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Metric } from 'web-vitals';
import { startRum, type RumOptions } from '../src/index.js';

interface Sent {
  url: string;
  body: Record<string, unknown>;
  type: string;
}

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

function setup(options: Partial<RumOptions> = {}) {
  const sent: Sent[] = [];
  const pending: Promise<void>[] = [];
  let report: (m: Metric) => void = () => undefined;
  let route = { route: '/chapters/:chapterId', remote: 'chapters' } as { route: string; remote?: string };
  const rum = startRum({
    release: '1.4.0',
    currentRoute: () => route,
    send: (url, body) => {
      pending.push(body.text().then((t) => void sent.push({ url, body: JSON.parse(t), type: body.type })));
      return true;
    },
    observeVitals: (r) => (report = r),
    ...options,
  });
  stops.push(rum.stop);
  return {
    rum,
    sent,
    vital: (name: Metric['name'], value: number, rating: Metric['rating'] = 'good') =>
      report({ name, value, rating } as Metric),
    goTo: (r: { route: string; remote?: string }) => (route = r),
    settle: async () => {
      await Promise.all(pending);
      return sent;
    },
  };
}

const hide = () => window.dispatchEvent(new Event('pagehide'));

describe('RUM collector (FE-07)', () => {
  it('web-vitals go as one JSON beacon to /api/rum on pagehide: template, remote, release, metric values only', async () => {
    const t = setup();
    t.vital('LCP', 1234.567);
    t.vital('CLS', 0.123456, 'needs-improvement');
    hide();
    expect(await t.settle()).toEqual([
      {
        url: '/api/rum',
        type: 'application/json',
        body: {
          release: '1.4.0',
          route: '/chapters/:chapterId',
          remote: 'chapters',
          events: [
            { type: 'vital', name: 'LCP', value: 1234.57, rating: 'good' },
            { type: 'vital', name: 'CLS', value: 0.1235, rating: 'needs-improvement' },
          ],
        },
      },
    ]);
  });

  it('window errors and unhandled rejections are sent with the error class and a scrubbed text', async () => {
    const t = setup();
    window.dispatchEvent(
      new ErrorEvent('error', { error: new TypeError('No access for jan.novak@uhk.cz at /api/chapters?owner=jan') }),
    );
    const rejection = new Event('unhandledrejection') as Event & { reason: unknown };
    rejection.reason = new RangeError('chapter 65f1a2b3c4d5e6f708192a3b');
    window.dispatchEvent(rejection);
    t.rum.reportError(new Error('scene crashed'));
    hide();
    const [beacon] = await t.settle();
    expect(beacon?.body['events']).toEqual([
      { type: 'error', source: 'error', name: 'TypeError', message: 'No access for [email] at [url]' },
      { type: 'error', source: 'unhandledrejection', name: 'RangeError', message: 'chapter [id]' },
      { type: 'error', source: 'boundary', name: 'Error', message: 'scene crashed' },
    ]);
    const text = JSON.stringify(beacon);
    expect(text).not.toContain('jan.novak');
    expect(text).not.toContain('owner=jan');
  });

  it('a non-Error rejection reason is sent without its content (it may be anything, e.g. a response body)', async () => {
    const t = setup();
    const rejection = new Event('unhandledrejection') as Event & { reason: unknown };
    rejection.reason = { sub: 'user-1', email: 'jan@uhk.cz' };
    window.dispatchEvent(rejection);
    hide();
    expect((await t.settle())[0]?.body['events']).toEqual([
      { type: 'error', source: 'unhandledrejection', name: 'NonError' },
    ]);
  });

  it('a route that is not a template is sent as /unmatched (never the real path with an ID)', async () => {
    const t = setup();
    t.goTo({ route: '/chapters/65f1a2b3c4d5e6f708192a3b?x=1' });
    t.vital('INP', 80);
    hide();
    const [beacon] = await t.settle();
    expect(beacon?.body['route']).toBe('/unmatched');
    expect(beacon?.body).not.toHaveProperty('remote');
  });

  it('round 3: a remote outside the known set is sent as Other', async () => {
    const t = setup();
    t.goTo({ route: '/chapters', remote: 'jan-novak-1985' });
    t.vital('LCP', 1);
    hide();
    expect((await t.settle())[0]?.body['remote']).toBe('Other');
  });

  it('a route change sends the events of the previous route first; 10 events go at once', async () => {
    const t = setup();
    t.vital('TTFB', 50);
    t.goTo({ route: '/models' });
    t.vital('FCP', 300);
    for (let i = 0; i < 9; i++) t.rum.reportError(new Error(`e${i}`));
    const sent = await t.settle();
    expect(sent.map((s) => [s.body['route'], (s.body['events'] as unknown[]).length])).toEqual([
      ['/chapters/:chapterId', 1],
      ['/models', 10],
    ]);
  });

  it('at most 20 errors per page are sent (an error loop must not flood the endpoint)', async () => {
    const t = setup();
    for (let i = 0; i < 50; i++) t.rum.reportError(new Error('loop'));
    hide();
    const events = (await t.settle()).flatMap((s) => s.body['events'] as unknown[]);
    expect(events).toHaveLength(20);
  });

  it('with the rum flag off nothing is sent', async () => {
    const t = setup({ enabled: () => false });
    t.vital('LCP', 1000);
    t.rum.reportError(new Error('x'));
    hide();
    expect(await t.settle()).toEqual([]);
  });

  it('the beacon carries no cookies or user data: the body has only the contract fields', async () => {
    document.cookie = 'session=SECRET-COOKIE';
    const t = setup();
    t.vital('LCP', 1);
    hide();
    const [beacon] = await t.settle();
    expect(Object.keys(beacon?.body ?? {}).sort()).toEqual(['events', 'release', 'remote', 'route']);
    expect(JSON.stringify(beacon)).not.toContain('SECRET-COOKIE');
  });

  it('after stop() nothing is queued or sent and every listener is removed', async () => {
    const added = vi.spyOn(window, 'addEventListener');
    const removed = vi.spyOn(window, 'removeEventListener');
    const t = setup();
    t.rum.stop();
    // With no listener left, jsdom would report the dispatched error as uncaught; this one only marks it handled.
    const handled = (e: Event) => e.preventDefault();
    window.addEventListener('error', handled);
    window.dispatchEvent(new ErrorEvent('error', { error: new Error('late'), cancelable: true }));
    window.removeEventListener('error', handled);
    t.vital('LCP', 1);
    t.rum.flush();
    hide();
    expect(await t.settle()).toEqual([]);
    expect(removed.mock.calls.map((c) => c.slice(0, 2))).toEqual(added.mock.calls.map((c) => c.slice(0, 2)));
    vi.restoreAllMocks();
  });
});

describe('#993: the code of a fault', () => {
  it('goes with the boundary error, which is sent at once', async () => {
    const t = setup();
    t.rum.reportError(new TypeError('x'), '3F9A-C21B');
    expect((await t.settle())[0]!.body['events']).toEqual([
      { type: 'error', source: 'boundary', name: 'TypeError', message: 'x', fault: '3F9A-C21B' },
    ]);
  });

  it('is left out when it does not have its form', async () => {
    const t = setup();
    t.rum.reportError(new TypeError('x'), 'jan.novak');
    hide();
    expect(JSON.stringify(await t.settle())).not.toContain('jan.novak');
  });

  it('is sent also after the page used up its errors', async () => {
    const t = setup();
    for (let i = 0; i < 25; i++) t.rum.reportError(new Error('again'));
    t.rum.reportError(new TypeError('x'), '3F9A-C21B');
    expect(JSON.stringify(await t.settle())).toContain('3F9A-C21B');
  });
});
