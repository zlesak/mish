import 'reflect-metadata';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { cellCases, loadMatrix, ServiceKitModule, type CellCase } from '@mish/service-kit';
import { captureLogger, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { configureApp, createExpress } from '../../../src/configure-app';
import { DocsModule } from '../../../src/modules/docs/index';
import { DEFAULT_GUIDES_DIR, DocsStore } from '../../../src/modules/docs/docs.store';

// Role guides through the API (M2-14a, user decision 30. 11. 2026): documentation.read (entry-role) and
// documentation.read-other-roles (not-entry-role → 404), anonymous 401 (AUTH-017), images only by an exact name that
// a readable guide shows (no paths, no listing, fixed type, nosniff). The fixture store has one guide per role, a
// planned teacher guide, an image shared by the teacher and admin guides and an image no guide shows.

const fixtures = path.join(__dirname, '__fixtures__/guides');
const matrix = loadMatrix();
let t: TestDatabase;
let app: INestApplication;
let issuer: TestIssuer;
const log = captureLogger();

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  issuer = await createTestIssuer();
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({ MONGO_URL: t.url, WORKERS_ENABLED: 'false' }),
        matrix,
        logger: log.logger,
        keys: issuer.keys,
      }),
      DocsModule,
    ],
  })
    .overrideProvider(DocsStore)
    .useValue(new DocsStore(fixtures))
    .compile();
  app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.init();
});
afterAll(async () => {
  await app.close();
  await t.close();
});

const http = () => request(app.getHttpServer());
const as = async (roles: string[]) => ({
  Authorization: `Bearer ${await issuer.token({ sub: `${roles.join('-')}-sub`, roles })}`,
});
const get = async (url: string, roles?: string[]) =>
  roles ? http().get(url).set(await as(roles)) : http().get(url);
const ids = (body: { id: string }[]) => body.map((e) => e.id);
const OTHER: Record<string, string> = { student: 'teacher', teacher: 'admin', admin: 'student' };

describe('listDocsGuides: the role guides the caller may read (a filter, DOC-003)', () => {
  it('each role gets its own guides (planned ones too), roles add up', async () => {
    expect(ids((await get('/api/docs/guides', ['student'])).body)).toEqual(['for-student']);
    expect(ids((await get('/api/docs/guides', ['teacher'])).body)).toEqual(['for-teacher', 'for-staff', 'planned-teacher']);
    expect(ids((await get('/api/docs/guides', ['admin'])).body)).toEqual(['for-admin', 'for-staff']);
    const both = await get('/api/docs/guides', ['student', 'teacher']);
    expect(ids(both.body)).toEqual(['for-student', 'for-teacher', 'for-staff', 'planned-teacher']);
    expect(both.headers['cache-control']).toBe('private, no-cache');
  });

  it('a token without a MISH role gets no role guide', async () => {
    const res = await get('/api/docs/guides', []);
    expect([200, 403]).toContain(res.status);
    if (res.status === 200) expect(res.body).toEqual([]);
  });
});

describe('a guide for several roles (DOC-003: any of its roles is enough)', () => {
  it.each([['teacher'], ['admin']])('%s reads the teacher+admin guide and its image', async (role) => {
    expect((await get('/api/docs/guides/for-staff', [role])).status).toBe(200);
    expect((await get('/api/docs/images/for-staff-pic.webp', [role])).status).toBe(200);
  });

  it('a student gets 404 for it and its image', async () => {
    expect((await get('/api/docs/guides/for-staff', ['student'])).status).toBe(404);
    expect((await get('/api/docs/images/for-staff-pic.webp', ['student'])).status).toBe(404);
  });
});

describe('DEVCR M2-14a MINOR 8: a token without a MISH role learns nothing about existence', () => {
  it('an existing guide and image give the same 404 as unknown ones', async () => {
    const answers = await Promise.all(
      [
        '/api/docs/guides/for-teacher',
        '/api/docs/guides/nope',
        '/api/docs/images/for-teacher-pic.webp',
        '/api/docs/images/nope.webp',
      ].map((url) => get(url, [])),
    );
    expect(answers.map((r) => r.status)).toEqual([404, 404, 404, 404]);
    expect(new Set(answers.map((r) => r.body.code))).toEqual(new Set(['NOT_FOUND']));
  });
});

describe('anonymous: 401 for every docs operation, whatever the id (AUTH-017)', () => {
  it.each([
    '/api/docs/guides',
    '/api/docs/guides/for-teacher',
    '/api/docs/guides/nope',
    '/api/docs/images/for-teacher-pic.webp',
    '/api/docs/images/nope.webp',
  ])('%s', async (url) => {
    const res = await get(url);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('UNAUTHENTICATED');
  });
});

/** The guide / image a case's resource stands for: the caller's own role (entry-role) or another role's. */
function target(c: CellCase, kind: 'guide' | 'image'): string {
  const role = c.holding.includes('entry-role') ? c.role : OTHER[c.role]!;
  return kind === 'guide' ? `/api/docs/guides/for-${role}` : `/api/docs/images/for-${role}-pic.webp`;
}

for (const [operationId, kind] of [
  ['getDocsGuide', 'guide'],
  ['getDocsImage', 'image'],
] as const) {
  describe(`${operationId}: matrix cells (documentation.read, documentation.read-other-roles)`, () => {
    const cases = cellCases(matrix, operationId, { complementary: [['entry-role', 'not-entry-role']] });

    it('covers every role of both actions', () => {
      expect(new Set(cases.map((c) => `${c.action}/${c.role}`))).toEqual(
        new Set(
          ['documentation.read', 'documentation.read-other-roles'].flatMap((a) =>
            ['student', 'teacher', 'admin'].map((r) => `${a}/${r}`),
          ),
        ),
      );
    });

    it.each(cases.filter((c) => !c.shadowedBy).map((c) => [c.name, c] as const))('%s', async (_, c) => {
      const res = await get(target(c, kind), [c.role]);
      if (c.expected.allowed) {
        expect(res.status).toBe(200);
        return;
      }
      expect(res.status).toBe(c.expected.status);
      expect(res.body.code).toBe(c.expected.status === 404 ? 'NOT_FOUND' : 'NOT_PERMITTED');
    });
  });
}

describe('getDocsGuide', () => {
  it('a teacher gets the teacher guide; a student gets 404, the same as an unknown id (DOC-007)', async () => {
    const teacher = await get('/api/docs/guides/for-teacher', ['teacher']);
    expect(teacher.status).toBe(200);
    expect(teacher.body).toEqual(JSON.parse(readFileSync(path.join(fixtures, 'for-teacher.json'), 'utf8')));
    expect(teacher.headers['cache-control']).toBe('private, no-cache');
    const student = await get('/api/docs/guides/for-teacher', ['student']);
    const unknown = await get('/api/docs/guides/nope', ['student']);
    expect([student.status, unknown.status]).toEqual([404, 404]);
    expect(student.body.code).toBe(unknown.body.code);
  });

  it.each(['planned-teacher', 'FOR-TEACHER', 'for-teacher.json', '..%2Findex', '%2e%2e%2Findex', 'index'])(
    'a planned, malformed or path-like id is 404 even for the teacher: %s',
    async (id) => {
      expect((await get(`/api/docs/guides/${id}`, ['teacher'])).status).toBe(404);
    },
  );
});

describe('getDocsImage: only images of guides the caller may read, by exact name', () => {
  it('serves the bytes with a fixed type, nosniff and a private cache', async () => {
    const res = await http()
      .get('/api/docs/images/for-teacher-pic.webp')
      .set(await as(['teacher']))
      .buffer(true)
      .parse((r, done) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => done(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/webp');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    // Not kept in the browser cache: after a sign-out the next user of the browser must not get it (DEVCR MINOR 4).
    expect(res.headers['cache-control']).toBe('private, no-cache');
    expect(Buffer.compare(res.body as Buffer, readFileSync(path.join(fixtures, 'img/for-teacher-pic.webp')))).toBe(0);
  });

  it('a repeated request is a cheap 304 with the ETag (no-cache revalidates, it does not refetch)', async () => {
    const first = await get('/api/docs/images/for-teacher-pic.webp', ['teacher']);
    expect(first.headers['etag']).toBeTruthy();
    const again = await http()
      .get('/api/docs/images/for-teacher-pic.webp')
      .set({ ...(await as(['teacher'])), 'If-None-Match': first.headers['etag'] as string });
    expect(again.status).toBe(304);
  });

  it('an image of a teacher guide is 404 for a student (and for an admin, whose guide does not show it)', async () => {
    expect((await get('/api/docs/images/for-teacher-pic.webp', ['student'])).status).toBe(404);
    expect((await get('/api/docs/images/for-teacher-pic.webp', ['admin'])).status).toBe(404);
  });

  it('an image shown by several guides is readable when one of them is', async () => {
    expect((await get('/api/docs/images/shared.webp', ['teacher'])).status).toBe(200);
    expect((await get('/api/docs/images/shared.webp', ['admin'])).status).toBe(200);
    expect((await get('/api/docs/images/shared.webp', ['student'])).status).toBe(404);
  });

  it.each([
    'orphan.webp',
    'FOR-TEACHER-PIC.webp',
    'for-teacher-pic.WEBP',
    'for-teacher.json',
    '..%2Findex.json',
    '..%2F..%2F..%2Fpackage.json',
    '%2e%2e%2Ffor-teacher.json',
    '..%252Findex.json',
    '%2e%2e',
    '.%2Ffor-teacher-pic.webp',
    'img%2Ffor-teacher-pic.webp',
    'for-teacher-pic.webp%00.png',
  ])('no traversal, no other file, no encoded tricks (teacher and admin): %s', async (name) => {
    for (const roles of [['teacher'], ['admin', 'teacher', 'student']]) {
      const res = await get(`/api/docs/images/${name}`, roles);
      expect(res.status).toBe(404);
      expect(res.headers['content-type']).toMatch(/problem\+json/);
    }
  });

  it('there is no listing of the images', async () => {
    for (const url of ['/api/docs/images', '/api/docs/images/'])
      expect((await get(url, ['admin', 'teacher', 'student'])).status).toBe(404);
  });
});

describe('the store', () => {
  it('the shipped store (apps/api/guides) loads: role guides only, every one with a role', () => {
    const store = new DocsStore(DEFAULT_GUIDES_DIR);
    expect(store.entries.length).toBeGreaterThan(0);
    for (const entry of store.entries) expect(entry.roles.length).toBeGreaterThan(0);
    expect(store.guide('model-create')?.roles).toEqual(['teacher', 'admin']);
  });

  function broken(edit: (dir: string) => void): () => DocsStore {
    const dir = mkdtempSync(path.join(tmpdir(), 'docs-store-'));
    cpSync(fixtures, dir, { recursive: true });
    edit(dir);
    return () => {
      try {
        return new DocsStore(dir);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each test edits its own JSON shape
const rewrite = (dir: string, file: string, change: (json: any) => unknown) =>
    writeFileSync(path.join(dir, file), JSON.stringify(change(JSON.parse(readFileSync(path.join(dir, file), 'utf8')))));

  it('a broken store stops the app: an entry without roles (a public guide belongs to the shell)', () => {
    const load = broken((dir) =>
      rewrite(dir, 'index.json', (e: { roles: string[] }[]) => e.map((x, i) => (i === 0 ? { ...x, roles: [] } : x))),
    );
    expect(load).toThrow(/needs roles/);
  });

  it('… an image outside /api/docs/images/, a path in the name, or a missing file', () => {
    const image = (url: string) =>
      broken((dir) =>
        rewrite(dir, 'for-student.json', (g: { blocks: object[] }) => ({
          ...g,
          blocks: [...g.blocks, { id: 'x', type: 'image', data: { file: { url }, alt: 'x' } }],
        })),
      );
    expect(image('/docs/img/for-student-pic.webp')).toThrow(/image/);
    expect(image('/api/docs/images/../index.json')).toThrow(/image/);
    expect(image('/api/docs/images/missing.webp')).toThrow(/image/);
  });

  it('… a guide file whose roles differ from its entry', () => {
    const load = broken((dir) => {
      mkdirSync(path.join(dir, 'img'), { recursive: true });
      rewrite(dir, 'for-teacher.json', (g: object) => ({ ...g, roles: ['student'] }));
    });
    expect(load).toThrow(/id and roles/);
  });
});

describe('M2-14c: the shipped admin guide owner-change (roles [admin]) through the real store', () => {
  let shipped: INestApplication;
  beforeAll(async () => {
    const ref = await Test.createTestingModule({
      imports: [
        ServiceKitModule.forRoot({
          config: testConfig({ MONGO_URL: t.url, WORKERS_ENABLED: 'false' }),
          matrix,
          logger: log.logger,
          keys: issuer.keys,
        }),
        DocsModule,
      ],
    }).compile();
    shipped = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
    await shipped.init();
  });
  afterAll(async () => {
    await shipped.close();
  });
  const fetchAs = async (url: string, roles: string[]) =>
    request(shipped.getHttpServer()).get(url).set(await as(roles));

  it('an administrator reads it and its pictures; it is in the admin list only', async () => {
    expect((await fetchAs('/api/docs/guides/owner-change', ['admin'])).status).toBe(200);
    expect((await fetchAs('/api/docs/images/owner-change-pick.webp', ['admin'])).status).toBe(200);
    expect(ids((await fetchAs('/api/docs/guides', ['admin'])).body)).toContain('owner-change');
  });

  it.each([['teacher'], ['student'], ['student', 'teacher']])(
    'a non-admin (%s) gets 404 NOT_FOUND for the guide and its picture and does not see it listed',
    async (...roles: string[]) => {
      const guide = await fetchAs('/api/docs/guides/owner-change', roles);
      expect(guide.status).toBe(404);
      expect(guide.body.code).toBe('NOT_FOUND');
      expect((await fetchAs('/api/docs/images/owner-change-pick.webp', roles)).status).toBe(404);
      expect(ids((await fetchAs('/api/docs/guides', roles)).body)).not.toContain('owner-change');
    },
  );
});
