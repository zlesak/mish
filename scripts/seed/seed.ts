// Seed data of the staging-like stack (D8, M2-14, M3-12): three synthetic models (scripts/seed/data.ts), two chapters
// over them and two quizzes of the first chapter, created through the public API as a teacher of the test realm and
// published. Idempotent: an item found by its
// exact name is reused (published again if someone unpublished it), so a second run changes nothing.
// Runbook: docs/runbooks/deploy.md ("Seed data").
//
//   node scripts/seed/seed.ts [--base-url https://localhost:9543] [--user alice]
//   SEED_PASSWORD=…   the user's password; default: read from the test realm (infra/keycloak/realm-mish.json)
//
// Exit codes: 0 seeded (or already there), 1 failed, 2 usage.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { SeedApi } from './api.ts';
import {
  SEED_CHAPTERS,
  SEED_MODELS,
  SEED_QUIZZES,
  type SeedChapter,
  type SeedModel,
  type SeededModelRef,
} from './data.ts';

export interface SeedResult {
  models: Record<SeedModel['key'], SeededModelRef & { reused: boolean }>;
  chapters: Record<string, { id: string; reused: boolean }>;
  quizzes: Record<string, { id: string; reused: boolean }>;
  guides: number;
}

type Log = (line: string) => void;

interface Versioned {
  id: string;
  state: string;
  version: number;
}

async function publishIfNeeded(api: SeedApi, kind: 'models' | 'chapters' | 'quizzes', id: string): Promise<void> {
  // A quiz's own detail is the teacher view with questions; its summary carries the state and version (quiz.yaml).
  const item = await api.call<Versioned>(
    'GET',
    kind === 'quizzes' ? `/api/quizzes/${id}/summary` : `/api/${kind}/${id}`,
  );
  if (item.state !== 'published')
    await api.call('POST', `/api/${kind}/${id}/publish`, { version: item.version }, [200, 202, 204]);
}

async function seedModel(api: SeedApi, model: SeedModel, log: Log) {
  let id = await api.findByName('/api/models', model.name);
  const reused = id !== null;
  if (!id) {
    const files = {
      uploadId: await api.upload(model.obj),
      fileSenseType: 'MODEL',
      relatedFiles: [
        { uploadId: await api.upload(model.mainTexture), fileSenseType: 'MAIN_TEXTURE', name: 'Povrch' },
        {
          uploadId: await api.upload(model.areas.texture),
          fileSenseType: 'OTHER_TEXTURE',
          name: 'Oblasti',
          relatedFiles: [{ uploadId: await api.upload(model.areas.csv), fileSenseType: 'CSV_FILE' }],
        },
      ],
    };
    const created = await api.settle(await api.call('POST', '/api/models', { name: model.name, files }));
    id = created.resource?.id ?? null;
    if (!id) throw new Error(`create model ${model.name}: no model id`);
  }
  await publishIfNeeded(api, 'models', id);
  const detail = await api.call<{ otherTextures: { id: string }[] }>('GET', `/api/models/${id}`);
  const areasTextureId = detail.otherTextures[0]?.id;
  if (!areasTextureId) throw new Error(`model ${model.name} has no areas texture`);
  log(`model ${model.name} ${id} ${reused ? 'reused' : 'created'}`);
  return { id, areasTextureId, reused };
}

/** Seeds everything in order (chapters need the models); throws on the first failure. */
export async function seed(api: SeedApi, log: Log = console.info): Promise<SeedResult> {
  const models = {} as SeedResult['models'];
  for (const model of SEED_MODELS) models[model.key] = await seedModel(api, model, log);
  const chapters: SeedResult['chapters'] = {};
  for (const chapter of SEED_CHAPTERS) {
    let id = await api.findByName('/api/chapters', chapter.name);
    const reused = id !== null;
    if (!id) id = (await api.call<{ id: string }>('POST', '/api/chapters', chapter.input(models))).id;
    await publishIfNeeded(api, 'chapters', id);
    chapters[chapter.key] = { id, reused };
    log(`chapter ${chapter.name} ${id} ${reused ? 'reused' : 'created'}`);
  }
  // Quizzes need the chapter (chapterId) and the sphere's areas texture (texture question); publishing checks both
  // (QZ-034), so they come last.
  const quizzes: SeedResult['quizzes'] = {};
  const chapterIds = chapters as Record<SeedChapter['key'], { id: string }>;
  for (const quiz of SEED_QUIZZES) {
    let id = await api.findByName('/api/quizzes', quiz.name);
    const reused = id !== null;
    if (!id) id = (await api.call<{ id: string }>('POST', '/api/quizzes', quiz.input(models, chapterIds))).id;
    await publishIfNeeded(api, 'quizzes', id);
    quizzes[quiz.key] = { id, reused };
    log(`quiz ${quiz.name} ${id} ${reused ? 'reused' : 'created'}`);
  }
  // Guides ship with the release (apps/shell/public/docs, M2-13): nothing to create, but a seeded stack without them
  // would be a broken release, so the seed says so.
  const index = await fetch(new URL('/docs/index.json', api.baseUrl));
  if (!index.ok) throw new Error(`guides: /docs/index.json answered ${index.status}`);
  const listed = (await index.json()) as unknown;
  const guides = Array.isArray(listed) ? listed.length : 0;
  if (guides === 0) throw new Error('guides: /docs/index.json lists none');
  log(`guides: /docs/index.json lists ${guides}`);
  return { models, chapters, quizzes, guides };
}

/** Password of a test-realm user (the staging-like stack imports the test realm, infra/staging.env.example). */
export function testRealmPassword(username: string): string {
  const realm = JSON.parse(
    readFileSync(path.resolve(import.meta.dirname, '../../infra/keycloak/realm-mish.json'), 'utf8'),
  ) as { users: { username: string; credentials: { value: string }[] }[] };
  const value = realm.users.find((u) => u.username === username)?.credentials[0]?.value;
  if (!value) throw new Error(`${username} is not a user of the test realm; set SEED_PASSWORD`);
  return value;
}

async function main(): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        'base-url': { type: 'string', default: process.env['SEED_BASE_URL'] ?? 'https://localhost:9543' },
        user: { type: 'string', default: process.env['SEED_USER'] ?? 'alice' },
      },
    }));
  } catch (error) {
    console.error(String(error));
    return 2;
  }
  const baseUrl = values['base-url'];
  const host = new URL(baseUrl).hostname;
  // The local stacks have a self-signed certificate; certificate checks stay on for any other host.
  if (['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = '0';
  const user = values.user;
  const api = await SeedApi.signIn(baseUrl, user, process.env['SEED_PASSWORD'] ?? testRealmPassword(user));
  const started = Date.now();
  const result = await seed(api);
  console.info(
    `seeded ${baseUrl} in ${Math.round((Date.now() - started) / 1000)} s: ` +
      `${Object.keys(result.models).length} models, ${Object.keys(result.chapters).length} chapters, ` +
      `${Object.keys(result.quizzes).length} quizzes, ${result.guides} guides`,
  );
  return 0;
}

if (import.meta.main) {
  main().then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(`seed failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    },
  );
}
