import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, createTestIssuer } from '@mish/service-kit/testing';
import { createApp } from '../../../src/create-app';

const env = {
  NODE_ENV: 'test',
  OIDC_ISSUER: 'https://localhost:9443/auth/realms/mish',
  OIDC_JWKS_URI: 'http://127.0.0.1:9/auth/realms/mish/protocol/openid-connect/certs',
  MONGO_URL: 'mongodb://127.0.0.1:9/mish',
};
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';

let app: INestApplication | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function start(extra: Record<string, string> = {}) {
  const issuer = await createTestIssuer();
  const log = captureLogger();
  ({ app } = await createApp({ ...env, ...extra }, { keys: issuer.keys, logger: log.logger }));
  await app.init();
  const rumLines = () => log.lines().filter((l) => l['event.dataset'] === 'mish.rum');
  return { http: () => request(app!.getHttpServer()), issuer, log, rumLines };
}

const batch = (patch: Record<string, unknown> = {}) => ({
  release: '1.4.0',
  route: '/chapters/:chapterId',
  remote: 'chapters',
  events: [
    { type: 'vital', name: 'LCP', value: 1234.5, rating: 'good' },
    { type: 'error', source: 'error', name: 'TypeError', message: 'x is undefined' },
  ],
  ...patch,
});

describe('POST /api/rum (public, R23, T-B1-06)', () => {
  it('an anonymous batch → 204 and one mish.rum ECS line per event: template, release, browser, values', async () => {
    const { http, rumLines } = await start();
    const res = await http().post('/api/rum').set('User-Agent', FIREFOX).send(batch());
    expect(res.status).toBe(204);
    expect(rumLines()).toEqual([
      expect.objectContaining({
        'log.level': 'info',
        message: 'rum vital',
        'mish.rum.release': '1.4.0',
        'mish.rum.route': '/chapters/:chapterId',
        'mish.rum.remote': 'chapters',
        'user_agent.name': 'Firefox',
        'user_agent.version': '140',
        'mish.rum.metric': 'LCP',
        'mish.rum.value': 1234.5,
        'mish.rum.rating': 'good',
      }),
      expect.objectContaining({
        message: 'rum error',
        'mish.rum.source': 'error',
        'error.type': 'TypeError',
        'error.message': 'x is undefined',
      }),
    ]);
  });

  it('logs no user, IP or raw User-Agent, even with a valid token (FE-07)', async () => {
    const { http, issuer, log } = await start();
    const token = await issuer.token({ sub: 'alice-sub', roles: ['student'] });
    await http().post('/api/rum').set('Authorization', `Bearer ${token}`).set('User-Agent', FIREFOX).send(batch());
    const raw = log.raw();
    expect(raw).not.toContain('alice-sub');
    expect(raw).not.toContain('Gecko/20100101');
    expect(raw).not.toContain('127.0.0.1');
    expect(raw).not.toContain('::ffff');
  });

  it('an error text with an e-mail, a URL with an ID and a token is scrubbed before it is written (FE-07)', async () => {
    const { http, rumLines, log } = await start();
    const message =
      'jan.novak@uhk.cz GET https://mish.example/api/chapters/65f1a2b3c4d5e6f708192a3b?sub=abc eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ4In0.c2ln';
    const res = await http()
      .post('/api/rum')
      .send(batch({ events: [{ type: 'error', source: 'boundary', name: 'Error', message }] }));
    expect(res.status).toBe(204);
    expect(rumLines()[0]?.['error.message']).toBe('[email] GET [url] [token]');
    expect(log.raw()).not.toContain('jan.novak');
    expect(log.raw()).not.toContain('65f1a2b3c4d5e6f708192a3b');
  });

  it.each([
    ['a sub field', batch({ sub: 'alice-sub' })],
    [
      'an e-mail field on an event',
      batch({ events: [{ type: 'vital', name: 'LCP', value: 1, rating: 'good', email: 'a@b.cz' }] }),
    ],
    ['a full URL as the route', batch({ route: 'https://mish.example/chapters/65f1a2b3c4d5e6f708192a3b' })],
    ['a path with an ID as the route', batch({ route: '/chapters/65f1a2b3c4d5e6f708192a3b' })],
    ['a query string in the route', batch({ route: '/chapters?owner=jan' })],
    ['an unknown metric', batch({ events: [{ type: 'vital', name: 'FID', value: 1, rating: 'good' }] })],
    ['a negative value', batch({ events: [{ type: 'vital', name: 'LCP', value: -1, rating: 'good' }] })],
    // F5 (DEVCR-V4): every event is strict too, not only the batch.
    [
      'an unknown key on an error event',
      batch({ events: [{ type: 'error', source: 'error', name: 'TypeError', message: 'x', sub: 'alice-sub' }] }),
    ],
    [
      'an unknown key on a vital event',
      batch({ events: [{ type: 'vital', name: 'LCP', value: 1, rating: 'good', sub: 'alice-sub' }] }),
    ],
    // F4 (DEVCR-V4): closed formats.
    ['a release with free text', batch({ release: '1.0.0-jan.novak' })],
    ['a slug with a digit in the route', batch({ route: '/users/jan-novak2' })],
    ['a double hyphen in the route', batch({ route: '/moje--studium' })],
    // Round 3: the remote is a closed set (shell, the MF remotes, Other).
    ['an unknown remote', batch({ remote: 'jan-novak-1985' })],
    ['a short hex id in the route', batch({ route: '/chapters/6650f1a2b3c4d' })],
    ['no events', batch({ events: [] })],
    [
      '21 events',
      batch({ events: Array.from({ length: 21 }, () => ({ type: 'vital', name: 'CLS', value: 0, rating: 'good' })) }),
    ],
    ['a release that is not a version', batch({ release: 'jan@uhk' })],
  ])('rejects %s with 400 and writes nothing (FE-07, T-B1-06)', async (_, body) => {
    const { http, rumLines } = await start();
    const res = await http().post('/api/rum').send(body);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('REQUEST_INVALID');
    expect(rumLines()).toEqual([]);
  });

  it.each(['shell', 'models', 'chapters', 'quizzes', 'courses', 'Other'])(
    'round 3: the remote %s is accepted',
    async (remote) => {
      const { http, rumLines } = await start();
      expect((await http().post('/api/rum').send(batch({ remote }))).status).toBe(204);
      expect(rumLines()[0]?.['mish.rum.remote']).toBe(remote);
    },
  );

  it('round 2b: a hyphenated Czech route template (/moje-studium) is accepted and logged', async () => {
    const { http, rumLines } = await start();
    expect(
      (
        await http()
          .post('/api/rum')
          .send(batch({ route: '/moje-studium' }))
      ).status,
    ).toBe(204);
    expect(rumLines()[0]?.['mish.rum.route']).toBe('/moje-studium');
  });

  it('F4: an error class that is not a plain identifier is logged as Other, never as sent', async () => {
    const { http, rumLines, log } = await start();
    const names = [
      'jan.novak.example.cz',
      '_3f2a9c1e4b5d6e7f8a9b0c1d2e3f4a5b',
      'a3f2a9c1e4b5d6e7f8a9b0c1d2e3f4a5b',
      'jan novak',
    ];
    const res = await http()
      .post('/api/rum')
      .send(batch({ events: names.map((name) => ({ type: 'error', source: 'error', name })) }));
    expect(res.status).toBe(204);
    expect(rumLines().map((l) => l['error.type'])).toEqual(['Other', 'Other', 'Other', 'Other']);
    for (const name of names) expect(log.raw()).not.toContain(name);
  });

  it('F4: non-ASCII and encoded e-mails, phone numbers, paths and bearer tokens are scrubbed from the text', async () => {
    const { http, rumLines, log } = await start();
    const message =
      'jiří.novák@příklad.cz jan%40example.com +420 777 123 456 GET /users/jan-novak/results Bearer abc.def';
    await http()
      .post('/api/rum')
      .send(batch({ events: [{ type: 'error', source: 'error', name: 'Error', message }] }));
    expect(rumLines()[0]?.['error.message']).toBe('[email] [email] [phone] GET [path] Bearer [token]');
    for (const secret of ['novák', 'jan%40', '777 123', 'jan-novak', 'abc.def'])
      expect(log.raw()).not.toContain(secret);
  });

  it('a body over 8 kB → 413, nothing written', async () => {
    const { http, rumLines } = await start();
    const res = await http()
      .post('/api/rum')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ ...batch(), pad: 'x'.repeat(9_000) }));
    expect(res.status).toBe(413);
    expect(rumLines()).toEqual([]);
  });

  it('with the rum flag off (FEATURE_FLAGS) the endpoint is 404 and writes nothing (backend guard, D4)', async () => {
    const { http, rumLines } = await start({ FEATURE_FLAGS: '{"rum":false}' });
    const res = await http().post('/api/rum').send(batch());
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
    expect(rumLines()).toEqual([]);
  });
});

describe('#993: the code of a fault in a report', () => {
  const report = (fault?: unknown) =>
    batch({
      events: [{ type: 'error', source: 'boundary', name: 'TypeError', ...(fault === undefined ? {} : { fault }) }],
    });

  it('is written as mish.rum.fault', async () => {
    const { http, rumLines } = await start();
    expect((await http().post('/api/rum').send(report('3F9A-C21B'))).status).toBe(204);
    expect(rumLines()).toEqual([expect.objectContaining({ 'mish.rum.fault': '3F9A-C21B' })]);
  });

  it('a report without one is taken as before', async () => {
    const { http, rumLines } = await start();
    expect((await http().post('/api/rum').send(report())).status).toBe(204);
    expect(rumLines()).toHaveLength(1);
    expect(rumLines()[0]).not.toHaveProperty('mish.rum.fault');
  });

  it.each(['3f9a-c21b', '3F9AC21B', '3F9A-C21B x', 'jan.novak@example.invalid', '', 12345678, null])(
    'any other form (%j) refuses the batch and writes nothing',
    async (fault) => {
      const { http, rumLines } = await start();
      expect((await http().post('/api/rum').send(report(fault))).status).toBe(400);
      expect(rumLines()).toEqual([]);
    },
  );
});
