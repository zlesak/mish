// Seed data (D8, M2-14): the synthetic files are what the API accepts (checked with the same parsers the upload uses),
// and the seed is idempotent against a fake API: a second run creates nothing and republishes what was unpublished.
// Runs in the e2e package's Vitest (e2e/vitest.config.ts); the real run against a stack is in docs/runbooks/deploy.md.
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { RequestListener } from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { detectFileType, SNIFF_BYTES } from '../../packages/model-files/src/classify.ts';
import { parseAreasCsv } from '../../packages/model-files/src/csv.ts';
import { inspectObj } from '../../packages/model-files/src/obj.ts';
import { checkQuizForPublish, parseQuiz, type QuizInput } from '../../packages/quiz-core/src/index.ts';
import { FIND_MAX_PAGES, FIND_PAGE_SIZE, SeedApi } from './api.ts';
import { SEED_CHAPTERS, SEED_IMAGE, SEED_MODELS, SEED_QUIZZES, type SeedFile } from './data.ts';
import { docsStackProblem, mainDocs, seed } from './seed.ts';
import { gradientTexture, hex, png } from './synthetic.ts';

/** Decodes a PNG made by `png` (filter 0 rows, RGB) back to its size and pixels. */
function decode(bytes: Buffer) {
  expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const idatLength = bytes.readUInt32BE(33);
  expect(bytes.toString('ascii', 37, 41)).toBe('IDAT');
  const rows = inflateSync(bytes.subarray(41, 41 + idatLength));
  const at = (x: number, y: number) => {
    const i = y * (width * 3 + 1) + 1 + x * 3;
    return [rows[i], rows[i + 1], rows[i + 2]];
  };
  return { width, height, at };
}

describe('synthetic files', () => {
  it('png: the pixels drawn are the pixels decoded, and the bytes are the same every time', () => {
    const draw = (x: number, y: number) => [x * 10, y * 20, 7] as const;
    const image = decode(png(5, 3, draw));
    expect([image.width, image.height]).toEqual([5, 3]);
    expect(image.at(4, 2)).toEqual([40, 40, 7]);
    expect(png(5, 3, draw).equals(png(5, 3, draw))).toBe(true);
  });

  it('a main texture has many colours (the e2e scene check needs at least 50)', () => {
    const image = decode(gradientTexture(0.35));
    const colours = new Set<string>();
    for (let y = 0; y < image.height; y += 4)
      for (let x = 0; x < image.width; x += 4) colours.add(image.at(x, y).join());
    expect(colours.size).toBeGreaterThanOrEqual(50);
  });

  const sniff = (file: SeedFile) =>
    detectFileType(new Uint8Array(file.bytes.subarray(0, SNIFF_BYTES)), file.bytes.length);

  it.each(SEED_MODELS.map((m) => [m.name, m] as const))(
    '%s: OBJ with texture coordinates, PNG textures, a CSV naming every band colour (FILE-010/013)',
    (_name, model) => {
      // No finding at all: not damaged, and texture coordinates present (OBJ_WITHOUT_TEXTURE_COORDS would warn).
      expect(inspectObj(model.obj.bytes.toString('utf8'))).toEqual([]);
      expect(sniff(model.mainTexture).type).toBe('png');
      expect(sniff(model.areas.texture).type).toBe('png');
      const csv = parseAreasCsv(model.areas.csv.bytes.toString('utf8'));
      expect(csv.errors).toEqual([]);
      expect(csv.areas.map((a) => a.name)).toEqual(model.areas.names);
      const bands = decode(model.areas.texture.bytes);
      const colours = [0, 1, 2].map((i) => {
        const [r, g, b] = bands.at(0, Math.floor(((i + 0.5) / 3) * bands.height));
        return hex([r!, g!, b!]);
      });
      expect(csv.areas.map((a) => a.color.toLowerCase())).toEqual(colours);
    },
  );

  it('three models with distinct names, three chapters; the chapter image has a text for a screen reader', () => {
    expect(new Set(SEED_MODELS.map((m) => m.name)).size).toBe(3);
    expect(SEED_CHAPTERS).toHaveLength(3);
    expect(SEED_CHAPTERS.filter((c) => c.onlyForGroup).map((c) => c.key)).toEqual(['skupina']);
    expect(SEED_IMAGE.alt.trim().length).toBeGreaterThan(10);
    const ref = { id: 'm', areasTextureId: 't', areaIds: { '#ff0000': 'a-r', '#00ff00': 'a-g', '#0000ff': 'a-b' } };
    const input = SEED_CHAPTERS[0]!.input({ koule: ref, valec: ref, anuloid: ref }, 'img-1') as {
      content: { blocks: { type: string; data: { alt?: string; file?: unknown } }[] };
    };
    expect(input.content.blocks.filter((b) => b.type === 'image').map((b) => b.data.alt)).toEqual([SEED_IMAGE.alt]);
    // The picture is an uploaded file's id, never a data URL (the server refuses one, #234 T4).
    expect(input.content.blocks.find((b) => b.type === 'image')!.data.file).toEqual({ imageId: 'img-1' });
    // CH-037: the area links name the area by its stable id, never by colour
    expect(JSON.stringify(input)).toContain('data-area-id=\\"a-g\\"');
    expect(JSON.stringify(input)).not.toContain('data-color');
  });
});

describe('seed quizzes (M3-12, PLAN-M3 §5.3)', () => {
  const areaIdsOf = (m: (typeof SEED_MODELS)[number]) =>
    Object.fromEntries(
      parseAreasCsv(m.areas.csv.bytes.toString('utf8')).areas.map((a) => [
        a.color.toLowerCase(),
        `${m.key}-${a.color.slice(1).toLowerCase()}`,
      ]),
    );
  const refs = Object.fromEntries(
    SEED_MODELS.map((m) => [m.key, { id: `${m.key}-id`, areasTextureId: `${m.key}-t`, areaIds: areaIdsOf(m) }]),
  );
  const chapters = { tvary: { id: 'ch-tvary' } };
  const inputs = SEED_QUIZZES.map((q) => q.input(refs as never, chapters) as unknown as QuizInput);
  let n = 0;
  const makeId = () => `id${n++}`;

  it('both are valid and publishable over the seed models (quiz-core: the same checks the server runs)', () => {
    const models = new Map(
      SEED_MODELS.map((m) => {
        const csv = parseAreasCsv(m.areas.csv.bytes.toString('utf8'));
        const areas = {
          [`${m.key}-t`]: csv.areas.map((a) => ({
            areaId: areaIdsOf(m)[a.color.toLowerCase()]!,
            color: a.color.toLowerCase(),
            name: a.name,
          })),
        };
        return [`${m.key}-id`, { published: true, areas }] as const;
      }),
    );
    for (const input of inputs) {
      const parsed = parseQuiz(input, { makeId });
      expect(parsed.ok ? [] : parsed.findings).toEqual([]);
      if (parsed.ok) expect(checkQuizForPublish(parsed.quiz, { models, chapterExists: true })).toEqual([]);
    }
  });

  it('one has all six question types (texture over the sphere), the other a 1-minute limit; both in the first chapter', () => {
    const types = (i: number) => (inputs[i]!.questions as unknown as { type: string }[]).map((q) => q.type).sort();
    expect(types(0)).toEqual(
      ['MATCHING', 'MULTIPLE_CHOICE', 'OPEN_TEXT', 'ORDERING', 'SINGLE_CHOICE', 'TEXTURE_CLICK'].sort(),
    );
    expect(inputs[1]!.timeLimit).toBe(1);
    expect(inputs.map((q) => q.chapterId)).toEqual(['ch-tvary', 'ch-tvary']);
    expect(new Set(SEED_QUIZZES.map((q) => q.name)).size).toBe(2);
  });
});

describe('SeedApi.findByName (DEVCR-M3-3 NIT-5: the exact name past the first 50 substring matches)', () => {
  // A listing like the API: every item whose name contains the filter, paged.
  function listing(names: string[]) {
    const urls: string[] = [];
    const fetchStub = async (input: string | URL) => {
      const url = new URL(String(input));
      urls.push(url.pathname + url.search);
      const filter = url.searchParams.get('name') ?? '';
      const size = Number(url.searchParams.get('size'));
      const page = Number(url.searchParams.get('page'));
      const matching = names.map((name, i) => ({ id: `id-${i}`, name })).filter((i) => i.name.includes(filter));
      const body = { total: matching.length, elements: matching.slice(page * size, (page + 1) * size) };
      return new Response(JSON.stringify(body), { status: 200 });
    };
    return { fetchStub: fetchStub as typeof fetch, urls };
  }
  const withFetch = async <T>(stub: typeof fetch, run: () => Promise<T>) => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = stub;
    try {
      return await run();
    } finally {
      globalThis.fetch = realFetch;
    }
  };
  const copies = (k: number) => Array.from({ length: k }, (_, i) => `Koule (ukázka) kopie ${i}`);
  const api = new SeedApi('https://seed.test', 'test-token-1');

  it('finds the exact name on a later page and stops there', async () => {
    const { fetchStub, urls } = listing([...copies(FIND_PAGE_SIZE + 5), 'Koule (ukázka)']);
    expect(await withFetch(fetchStub, () => api.findByName('/api/models', 'Koule (ukázka)'))).toBe(
      `id-${FIND_PAGE_SIZE + 5}`,
    );
    expect(urls).toHaveLength(2);
  });

  it('null when the listing ends without the exact name; fails beyond the page bound', async () => {
    const few = listing(copies(3));
    expect(await withFetch(few.fetchStub, () => api.findByName('/api/models', 'Koule (ukázka)'))).toBeNull();
    expect(few.urls).toHaveLength(1);
    const many = listing(copies(FIND_MAX_PAGES * FIND_PAGE_SIZE + 1));
    await expect(withFetch(many.fetchStub, () => api.findByName('/api/models', 'Koule (ukázka)'))).rejects.toThrow(
      /more than/,
    );
    expect(many.urls).toHaveLength(FIND_MAX_PAGES);
  });
});

describe('the docs dataset runs only on the docs slot (#488)', () => {
  const docsEnv = { COMPOSE_PROJECT_NAME: 'mishv1-e2e2', STATE_DIR: 'e2e/.stack2' };
  const envFile = (url: string) => () => `KEYCLOAK_ADMIN=admin\nEXTERNAL_BASE_URL=${url}\n`;
  const base = 'https://localhost:9443';

  it('accepts the slot named explicitly, with its own URL in its env file', async () => {
    expect(await docsStackProblem(base, docsEnv, envFile(base))).toBeNull();
    expect(await docsStackProblem(`${base}/`, docsEnv, envFile(`${base}/`))).toBeNull();
  });

  it('refuses the default slot, another slot, another port and an env file of another stack', async () => {
    const cases: [Record<string, string | undefined>, string, string, RegExp][] = [
      [{}, base, base, /COMPOSE_PROJECT_NAME must be mishv1-e2e2.*unset/],
      [{ ...docsEnv, COMPOSE_PROJECT_NAME: 'mishv1-e2e' }, base, base, /COMPOSE_PROJECT_NAME/],
      [{ ...docsEnv, COMPOSE_PROJECT_NAME: 'mishv1-e2e3' }, base, base, /COMPOSE_PROJECT_NAME/],
      [{ COMPOSE_PROJECT_NAME: 'mishv1-e2e2' }, base, base, /STATE_DIR must be e2e\/\.stack2.*unset/],
      [{ ...docsEnv, STATE_DIR: 'e2e/.stack' }, base, base, /STATE_DIR/],
      [docsEnv, 'https://localhost:9543', 'https://localhost:9543', /--base-url must be https:\/\/localhost:9443/],
      [docsEnv, 'https://staging.example.org', 'https://staging.example.org', /--base-url/],
      [docsEnv, base, 'https://localhost:9543', /is not the stack of/],
      [docsEnv, 'not a url', base, /is not a URL/],
    ];
    for (const [env, url, external, problem] of cases)
      expect(await docsStackProblem(url, env, envFile(external)), JSON.stringify([env, url])).toMatch(problem);
    const missing = await docsStackProblem(base, docsEnv, () => {
      throw new Error('ENOENT');
    });
    expect(missing).toMatch(/has no env file/);
  });

  it('mainDocs refuses before it reads assets, passwords or the network', async () => {
    const realFetch = globalThis.fetch;
    let fetched = 0;
    globalThis.fetch = (async () => {
      fetched += 1;
      return new Response('{}');
    }) as typeof fetch;
    try {
      for (const env of [{}, { COMPOSE_PROJECT_NAME: 'mishv1-e2e', STATE_DIR: 'e2e/.stack' }])
        await expect(mainDocs(base, { ...env, MISH_DOCS_ASSETS: '/nonexistent', DOCS_PASSWORD: 'x' })).rejects.toThrow(
          /runs only on its own stack: COMPOSE_PROJECT_NAME/,
        );
      await expect(mainDocs('https://localhost:9543', docsEnv)).rejects.toThrow(
        /runs only on its own stack: --base-url/,
      );
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(fetched).toBe(0);
  });
});

describe('SeedApi.call: writes carry an Idempotency-Key (#488: the docs seed updates chapters and models with PUT)', () => {
  it('POST and PUT send a fresh key each, GET and DELETE none', async () => {
    const seen: { method: string; key: string | null }[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_input: string | URL, init?: RequestInit) => {
      seen.push({ method: init?.method ?? 'GET', key: new Headers(init?.headers).get('Idempotency-Key') });
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    try {
      const api = new SeedApi('https://seed.test', 'test-token-1');
      await api.call('GET', '/api/chapters/c1');
      await api.call('POST', '/api/chapters', { name: 'x' });
      await api.call('PUT', '/api/chapters/c1', { name: 'x', version: 1 });
      await api.call('PUT', '/api/models/m1', { name: 'y', version: 2 });
      await api.call('DELETE', '/api/chapters/c1', undefined, [200]);
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(seen.map((s) => s.method)).toEqual(['GET', 'POST', 'PUT', 'PUT', 'DELETE']);
    const keys = seen.map((s) => s.key);
    expect(keys[0]).toBeNull();
    expect(keys[4]).toBeNull();
    for (const key of keys.slice(1, 4)) expect(key).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(keys.slice(1, 4)).size).toBe(3);
  });
});

/**
 * An in-memory API with the calls the seed makes; counts what it created. `uploadImage` answers a stored file id
 * (CH-033); `keepDataUrls` (the Done-list mutant) makes the stored chapter carry a data URL instead of the id it was
 * given, and publishing a chapter grants it to every signed-in user.
 */
function fakeApi({ keepDataUrls = false } = {}) {
  type Item = { name: string; state: string; version: number; content?: unknown; memberIds?: string[] };
  type Grant = { id: string; target: { type: string; groupId?: string } };
  const items = {
    models: new Map<string, Item>(),
    chapters: new Map<string, Item>(),
    quizzes: new Map<string, Item>(),
    groups: new Map<string, Item>(),
  };
  const grants = new Map<string, Grant[]>();
  const students = new Map([['bart', 'sub-bart']]);
  const known = new Set<string>();
  let next = 0;
  const created = { models: 0, chapters: 0, quizzes: 0, groups: 0, uploads: 0, images: 0 };
  const toFiles = (content: unknown) =>
    JSON.parse(JSON.stringify(content), (key, value: unknown) =>
      key === 'file' && keepDataUrls && typeof (value as { imageId?: unknown }).imageId === 'string'
        ? { url: 'data:image/png;base64,AAAA' }
        : value,
    ) as unknown;
  const api = {
    baseUrl: 'https://seed.test',
    async upload() {
      created.uploads++;
      return `u${next++}`;
    },
    async uploadImage() {
      created.images++;
      return `img-${next++}`;
    },
    async settle(operation: unknown) {
      return operation;
    },
    async findByName(listing: string, name: string) {
      const map = items[listing.slice('/api/'.length) as keyof typeof items];
      return [...map].find(([, item]) => item.name === name)?.[0] ?? null;
    },
    async call(method: string, path: string, body?: Record<string, unknown>) {
      const url = new URL(path, 'https://seed.test');
      const [, , kind, id, action, grantId] = url.pathname.split('/') as [
        string,
        string,
        keyof typeof items | 'users',
        string?,
        string?,
        string?,
      ];
      if (kind === 'users') {
        const login = url.searchParams.get('q')!;
        return known.has(login) && students.has(login) ? [{ id: students.get(login), login, name: login }] : [];
      }
      const map = items[kind];
      if (method === 'POST' && !id) {
        const newId = `${kind}-${next++}`;
        map.set(newId, {
          name: body!['name'] as string,
          state: 'draft',
          version: 1,
          content: kind === 'chapters' ? toFiles(body!['content']) : undefined,
          memberIds: kind === 'groups' ? [] : undefined,
        });
        created[kind]++;
        return kind === 'models' ? { id: 'op', state: 'succeeded', resource: { id: newId } } : { id: newId };
      }
      const item = map.get(id!)!;
      if (method === 'POST' && action === 'publish') {
        expect(body?.['version']).toBe(item.version);
        item.state = 'published';
        item.version++;
        if (kind === 'chapters')
          grants.set(id!, [...(grants.get(id!) ?? []), { id: `g${next++}`, target: { type: 'all-authenticated' } }]);
        return undefined;
      }
      if (kind === 'groups' && action === 'members') {
        item.memberIds = [...new Set([...item.memberIds!, ...(body!['userIds'] as string[])])];
        return { id, ...item };
      }
      if (kind === 'chapters' && action === 'access-grants') {
        const list = grants.get(id!) ?? [];
        if (method === 'GET') return list;
        if (method === 'DELETE') {
          grants.set(
            id!,
            list.filter((g) => g.id !== grantId),
          );
          return undefined;
        }
        list.push({ id: `g${next++}`, target: body!['target'] as Grant['target'] });
        grants.set(id!, list);
        return list.at(-1);
      }
      // ADR 0009 R88: the served areas carry stable ids (here every seed colour, id from the colour).
      const areas = [
        ...new Set(
          SEED_MODELS.flatMap((m) => parseAreasCsv(m.areas.csv.bytes.toString('utf8')).areas.map((a) => a.color)),
        ),
      ].map((color) => ({ areaId: `${id}-${color.slice(1).toLowerCase()}`, color: color.toLowerCase() }));
      return { id, ...item, otherTextures: [{ id: `${id}-oblasti`, areas }] };
    },
  };
  const knowStudent = async (login: string) => {
    known.add(login);
  };
  // seed() checks the release's guides with a plain fetch.
  const guides = async () => new Response(JSON.stringify([{ id: 'a' }, { id: 'b' }]));
  return { api: api as unknown as SeedApi, items, grants, created, guides, knowStudent };
}

const withGuides = async <T>(fake: ReturnType<typeof fakeApi>, run: () => Promise<T>) => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = fake.guides as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = realFetch;
  }
};

describe('seed', () => {
  it('creates and publishes 3 models, a group, 3 chapters and 2 quizzes; a second run creates nothing; an unpublished item is republished', async () => {
    const fake = fakeApi();
    await withGuides(fake, async () => {
      const first = await seed(fake.api, () => {}, fake.knowStudent);
      expect(fake.created).toEqual({ models: 3, chapters: 3, quizzes: 2, groups: 1, uploads: 12, images: 1 });
      expect(
        [...fake.items.models.values(), ...fake.items.chapters.values(), ...fake.items.quizzes.values()].every(
          (i) => i.state === 'published',
        ),
      ).toBe(true);
      expect(first.guides).toBe(2);

      const anuloid = fake.items.models.get(first.models.anuloid.id)!;
      anuloid.state = 'draft';
      const timed = fake.items.quizzes.get(first.quizzes['na-cas']!.id)!;
      timed.state = 'draft';
      const second = await seed(fake.api, () => {}, fake.knowStudent);
      expect(fake.created).toEqual({ models: 3, chapters: 3, quizzes: 2, groups: 1, uploads: 12, images: 1 });
      expect(Object.values(second.models).every((m) => m.reused)).toBe(true);
      expect(Object.values(second.groups).every((g) => g.reused)).toBe(true);
      expect(Object.values(second.chapters).every((c) => c.reused)).toBe(true);
      expect(Object.values(second.quizzes).every((q) => q.reused)).toBe(true);
      expect(anuloid.state).toBe('published');
      expect(timed.state).toBe('published');
    });
  });

  it('V11-11: the group has bart (made known first, R61), and the group chapter is granted only to it, again after a re-run', async () => {
    const fake = fakeApi();
    await withGuides(fake, async () => {
      const first = await seed(fake.api, () => {}, fake.knowStudent);
      const group = fake.items.groups.get(first.groups['rocnik']!.id)!;
      expect([group.name, group.memberIds]).toEqual(['1. ročník (ukázka)', ['sub-bart']]);
      const only = (key: string) => fake.grants.get(first.chapters[key]!.id)!.map((g) => g.target);
      expect(only('skupina')).toEqual([{ type: 'group', groupId: first.groups['rocnik']!.id }]);
      // The other chapters keep "all signed-in users" from publishing.
      expect(only('tvary')).toEqual([{ type: 'all-authenticated' }]);

      // Someone removed bart and granted the chapter to everyone: the next run puts it back.
      group.memberIds = [];
      fake.grants.get(first.chapters['skupina']!.id)!.push({ id: 'extra', target: { type: 'all-authenticated' } });
      await seed(fake.api, () => {}, fake.knowStudent);
      expect(group.memberIds).toEqual(['sub-bart']);
      expect(only('skupina')).toEqual([{ type: 'group', groupId: first.groups['rocnik']!.id }]);
    });
  });

  it('V11-11 Done-list mutant: a chapter picture still stored as a data URL fails the seed (CH-033)', async () => {
    const fake = fakeApi({ keepDataUrls: true });
    await withGuides(fake, async () => {
      await expect(seed(fake.api, () => {}, fake.knowStudent)).rejects.toThrow(
        /Základní tvary \(ukázka\): 1 of 1 pictures are not stored files/,
      );
    });
  });

  it('a group member the API does not know yet (never signed in) stops the seed with a clear message', async () => {
    const fake = fakeApi();
    await withGuides(fake, async () => {
      await expect(
        seed(
          fake.api,
          () => {},
          async () => {},
        ),
      ).rejects.toThrow(/bart: not found among students/);
    });
  });
});

describe('nightly 150 MB upload file (perf/upload-150mb.ts)', () => {
  it('is an OBJ the upload accepts, of exactly the requested size', async () => {
    const { largeObj } = await import('../../perf/upload-150mb.ts');
    const bytes = largeObj(2_000_000);
    expect(bytes.length).toBe(2_000_000);
    const findings = inspectObj(bytes.toString('utf8'));
    expect(findings.filter((f) => f.severity === 'error')).toEqual([]);
    expect(detectFileType(new Uint8Array(bytes.subarray(0, SNIFF_BYTES)), bytes.length).type).toBe('obj');
  });
});

// The local stacks have a self-signed certificate (infra/compose.yaml cert-init): the seed and the upload verify it,
// given the certificate in NODE_EXTRA_CA_CERTS.
describe('a stack with a self-signed certificate', () => {
  /** A server with a certificate like the one cert-init makes, and the child processes that call it. */
  const withStack = async (
    work: (base: string, cert: string, seen: string[]) => Promise<void>,
    handler: RequestListener = (req, res) => {
      req.resume();
      res.writeHead(401, { 'content-type': 'text/plain' });
      res.end('no such user');
    },
  ) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'seed-tls-'));
    const seen: string[] = [];
    let server: https.Server | undefined;
    try {
      const [key, cert] = [path.join(dir, 'key.pem'), path.join(dir, 'fullchain.pem')];
      execFileSync(
        'openssl',
        ['req', '-x509', '-nodes', '-days', '825', '-newkey', 'rsa:2048', '-subj', '/O=MISH local/CN=localhost'].concat(
          ['-addext', 'subjectAltName=DNS:localhost,DNS:localhost,IP:127.0.0.1', '-keyout', key, '-out', cert],
        ),
        { stdio: 'ignore' },
      );
      server = https.createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
        seen.push(`${req.method} ${req.url}`);
        handler(req, res);
      });
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      await work(`https://127.0.0.1:${(server.address() as AddressInfo).port}`, cert, seen);
    } finally {
      server?.closeAllConnections();
      server?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  };

  /** Asynchronous: the server above answers from this process. */
  const run = (script: string, base: string, ca?: string) =>
    new Promise<{ code: number; stderr: string }>((resolve) => {
      const env: NodeJS.ProcessEnv = { ...process.env, SEED_PASSWORD: 'test-password' };
      delete env['NODE_EXTRA_CA_CERTS'];
      if (ca) env['NODE_EXTRA_CA_CERTS'] = ca;
      execFile(
        process.execPath,
        [path.resolve(import.meta.dirname, script), '--base-url', base],
        { env, timeout: 30_000 },
        (error, _stdout, stderr) => resolve({ code: typeof error?.code === 'number' ? error.code : 0, stderr }),
      );
    });

  it.each(['seed.ts', '../../perf/upload-150mb.ts'])(
    '%s verifies it: with the certificate it reaches the API, without it one sentence says how to pass it',
    async (script) => {
      await withStack(async (base, cert, seen) => {
        const refused = await run(script, base);
        // The upload test is a probe: no answer is exit 3, apart from a limit it measured (1).
        expect(refused.code).toBe(script === 'seed.ts' ? 1 : 3);
        expect(refused.stderr.trim().split('\n')).toEqual([
          expect.stringContaining('run with NODE_EXTRA_CA_CERTS=<state folder>/ca.pem'),
        ]);
        expect(seen).toEqual([]);

        const trusted = await run(script, base, cert);
        expect(trusted.stderr).toContain('sign-in of alice: 401 no such user');
        expect(seen).toEqual(['POST /auth/realms/mish/protocol/openid-connect/token']);
      });
    },
    60_000,
  );

  let unused = 0;
  beforeAll(async () => {
    const taken = https.createServer();
    await new Promise<void>((resolve) => taken.listen(0, '127.0.0.1', resolve));
    unused = (taken.address() as AddressInfo).port;
    await new Promise((resolve) => taken.close(resolve));
  });

  it.each([
    // A port that was just free; `fetch` itself refuses the low ones ("bad port").
    ['nothing listens', () => `https://127.0.0.1:${unused}`, /upload test failed: connection error: ECONNREFUSED/],
    [
      'the certificate is for another host',
      (base: string) => base.replace('127.0.0.1', '[::ffff:127.0.0.1]'),
      /upload test failed: certificate error: ERR_TLS_CERT_ALTNAME_INVALID/,
    ],
  ])(
    'upload-150mb.ts names it when %s, exit 3',
    async (_what, url, message) => {
      await withStack(async (base, cert) => {
        const result = await run('../../perf/upload-150mb.ts', url(base), cert);
        expect(result.stderr).toMatch(message);
        expect(result.code).toBe(3);
      });
    },
    60_000,
  );

  // The sign-in was answered, so the stack was reached: what breaks after it is a failure of what is measured.
  it.each([
    ['in the middle of the upload', 'POST /api/models/uploads'],
    ['while its operation is polled', 'GET /api/operations/op-1'],
  ])(
    'upload-150mb.ts fails (1), naming the error, when the connection is cut %s',
    async (_when, cut) => {
      await withStack(
        async (base, cert, seen) => {
          const result = await run('../../perf/upload-150mb.ts', base, cert);
          expect(seen).toContain(cut);
          expect(result.stderr).toMatch(/upload test failed: connection error: [A-Z_]+/);
          expect(result.code).toBe(1);
        },
        (req, res) => {
          if (`${req.method} ${req.url}` === cut) {
            req.once('data', () => req.socket.destroy());
            if (req.method === 'GET') req.socket.destroy();
            return;
          }
          req.resume();
          if (req.url?.endsWith('/token')) res.end(JSON.stringify({ access_token: 'token' }));
          else res.writeHead(202).end(JSON.stringify({ id: 'op-1', state: 'running' }));
        },
      );
    },
    60_000,
  );
});
