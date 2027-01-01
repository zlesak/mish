// Seed data of the staging-like stack (D8, M2-14, M3-12, V11-11): three synthetic models (scripts/seed/data.ts), a
// group of the teacher with a student, three chapters (one readable only by the group) and two quizzes of the first
// chapter, created through the public API as a teacher of the test realm and published. Idempotent: an item found by
// its exact name is reused (published again if someone unpublished it, members and grants put back), so a second run
// changes nothing.
// Runbook: docs/runbooks/deploy.md ("Seed data").
//
//   NODE_EXTRA_CA_CERTS=<state folder>/ca.pem node scripts/seed/seed.ts [--base-url https://localhost:9543] [--user alice]
//                     ca.pem = the certificate of the stack's gateway, written by infra/deploy/deploy.sh into its
//                     state folder (infra/.deploy; e2e/.stack* for e2e/scripts/stack.sh)
//   SEED_PASSWORD=…   the user's password; default: read from the test realm (infra/keycloak/realm-mish.json)
//   SEED_STUDENT_PASSWORDS=bart:…   passwords of the group's students (they sign in once so the API knows them, R61);
//                     default: read from the test realm
//
//   NODE_EXTRA_CA_CERTS=e2e/.stack2/ca.pem node scripts/seed/seed.ts --dataset docs --base-url https://localhost:9443
//                     the docs dataset of the guide screenshots (#488, docs-seed.ts) on a fresh, dedicated stack;
//                     needs MISH_DOCS_ASSETS (the femur files), DOCS_PASSWORD (the docs personas, docs-personas.sh) and
//                     COMPOSE_PROJECT_NAME=mishv1-e2e2 STATE_DIR=e2e/.stack2: the docs slot only (DOCS_STACK; the
//                     backdating of the learning records writes into its database). Runbook:
//                     docs/runbooks/guide-screenshots.md.
//
// Exit codes: 0 seeded (or already there), 1 failed, 2 usage.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { certificateHint, SeedApi } from './api.ts';
import { DOCS_PASSWORD_ENV, loadDocsAssets } from './docs-data.ts';
import { jpegAreaUv, seedDocs, stackBackdate } from './docs-seed.ts';
import {
  SEED_CHAPTERS,
  SEED_GROUPS,
  SEED_IMAGE,
  SEED_MODELS,
  SEED_QUIZZES,
  type SeedGroup,
  type SeedModel,
  type SeededModelRef,
} from './data.ts';

export interface SeedResult {
  models: Record<SeedModel['key'], SeededModelRef & { reused: boolean }>;
  groups: Record<string, { id: string; reused: boolean }>;
  chapters: Record<string, { id: string; reused: boolean }>;
  quizzes: Record<string, { id: string; reused: boolean }>;
  guides: number;
}

type Log = (line: string) => void;
/** Makes a student of the test realm known to the API (one request of theirs, R32), so a teacher can find and add them. */
export type KnowStudent = (login: string) => Promise<void>;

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
    await api.call(
      'POST',
      `/api/${kind}/${id}/publish`,
      // Publishing a chapter adds nobody by itself (CRS-013): the seeded ones are for everybody signed in.
      { version: item.version, ...(kind === 'chapters' ? { access: { audience: 'all-authenticated' } } : {}) },
      [200, 202, 204],
    );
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
  const detail = await api.call<{ otherTextures: { id: string; areas?: { areaId: string; color: string }[] }[] }>(
    'GET',
    `/api/models/${id}`,
  );
  const areasTexture = detail.otherTextures[0];
  if (!areasTexture?.id) throw new Error(`model ${model.name} has no areas texture`);
  // The stable area ids the server gave (ADR 0009 R88): chapter links and texture questions name areas by id.
  const areaIds = Object.fromEntries((areasTexture.areas ?? []).map((a) => [a.color.toLowerCase(), a.areaId]));
  log(`model ${model.name} ${id} ${reused ? 'reused' : 'created'}`);
  return { id, areasTextureId: areasTexture.id, areaIds, reused };
}

/** The id (`sub`) of a known student, found as a teacher finds them (searchStudents, AUTH-026). */
async function studentSub(api: SeedApi, login: string): Promise<string> {
  const found = await api.call<{ id: string; login: string | null }[]>(
    'GET',
    `/api/users/students?q=${encodeURIComponent(login)}`,
  );
  const hit = found.find((s) => s.login === login);
  if (!hit) throw new Error(`group member ${login}: not found among students (has the user signed in once?)`);
  return hit.id;
}

/** The teacher's group (found by name or created) with every member of the seed in it (missing ones added). */
async function seedGroup(api: SeedApi, group: SeedGroup, knowStudent: KnowStudent, log: Log) {
  let id = await api.findByName('/api/groups', group.name);
  const reused = id !== null;
  if (!id)
    id = (await api.call<{ id: string }>('POST', '/api/groups', { name: group.name, description: group.description }))
      .id;
  const detail = await api.call<{ memberIds?: string[] }>('GET', `/api/groups/${id}`);
  const missing: string[] = [];
  for (const login of group.members) {
    await knowStudent(login);
    const sub = await studentSub(api, login);
    if (!(detail.memberIds ?? []).includes(sub)) missing.push(sub);
  }
  if (missing.length > 0) await api.call('POST', `/api/groups/${id}/members`, { userIds: missing });
  log(`group ${group.name} ${id} ${reused ? 'reused' : 'created'}, ${missing.length} member(s) added`);
  return { id, reused };
}

interface Grant {
  id: string;
  target: { type: string; groupId?: string };
}

/** After publishing for "all signed-in users" (publishIfNeeded), the chapter's only grant is the one to the group. */
async function grantOnlyToGroup(api: SeedApi, chapterId: string, groupId: string): Promise<void> {
  const grants = await api.call<Grant[]>('GET', `/api/chapters/${chapterId}/access-grants`);
  const isOurs = (g: Grant) => g.target.type === 'group' && g.target.groupId === groupId;
  for (const g of grants.filter((g) => !isOurs(g)))
    await api.call('DELETE', `/api/chapters/${chapterId}/access-grants/${g.id}`, undefined, [200, 204]);
  if (!grants.some(isOurs))
    await api.call(
      'POST',
      `/api/chapters/${chapterId}/access-grants`,
      { target: { type: 'group', groupId } },
      [200, 201],
    );
}

/**
 * v1.1 stores a chapter picture as a file (CH-033, R58): the seed uploads it and the block carries its `imageId`. A
 * picture without an id or a data URL in a stored chapter means a broken release – fail the seed loudly.
 */
async function checkImagesAreFiles(api: SeedApi, chapterId: string, name: string): Promise<void> {
  const chapter = await api.call<{ content: { blocks: { type: string; data: { file?: Record<string, unknown> } }[] } }>(
    'GET',
    `/api/chapters/${chapterId}`,
  );
  const images = chapter.content.blocks.filter((b) => b.type === 'image');
  const left = images.filter((b) => typeof b.data.file?.['imageId'] !== 'string');
  if (left.length > 0 || JSON.stringify(chapter.content).includes('data:image'))
    throw new Error(`chapter ${name}: ${left.length} of ${images.length} pictures are not stored files (CH-033)`);
}

/** Seeds everything in order (chapters need the models and the group); throws on the first failure. */
export async function seed(
  api: SeedApi,
  log: Log = console.info,
  knowStudent: KnowStudent = async () => {},
): Promise<SeedResult> {
  const models = {} as SeedResult['models'];
  for (const model of SEED_MODELS) models[model.key] = await seedModel(api, model, log);
  const groups: SeedResult['groups'] = {};
  for (const group of SEED_GROUPS) groups[group.key] = await seedGroup(api, group, knowStudent, log);
  const chapters: SeedResult['chapters'] = {};
  for (const chapter of SEED_CHAPTERS) {
    let id = await api.findByName('/api/chapters', chapter.name);
    const reused = id !== null;
    if (!id) {
      const imageId = chapter.withImage ? await api.uploadImage(SEED_IMAGE.file) : '';
      id = (await api.call<{ id: string }>('POST', '/api/chapters', chapter.input(models, imageId))).id;
    }
    await publishIfNeeded(api, 'chapters', id);
    if (chapter.onlyForGroup) await grantOnlyToGroup(api, id, groups[chapter.onlyForGroup]!.id);
    await checkImagesAreFiles(api, id, chapter.name);
    chapters[chapter.key] = { id, reused };
    log(`chapter ${chapter.name} ${id} ${reused ? 'reused' : 'created'}`);
  }
  // Quizzes need the chapter (chapterId) and the sphere's areas texture (texture question); publishing checks both
  // (QZ-034), so they come last.
  const quizzes: SeedResult['quizzes'] = {};
  const chapterIds = chapters as Record<'tvary', { id: string }>;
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
  return { models, groups, chapters, quizzes, guides };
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
        'base-url': { type: 'string', default: process.env['SEED_BASE_URL'] },
        user: { type: 'string', default: process.env['SEED_USER'] ?? 'alice' },
        dataset: { type: 'string', default: 'staging' },
      },
    }));
    if (values.dataset !== 'staging' && values.dataset !== 'docs')
      throw new Error(`--dataset is staging or docs, not ${values.dataset}`);
    // The docs dataset goes only to a stack named on purpose (it adds a class of personas and backdates records).
    if (values.dataset === 'docs' && !values['base-url']) throw new Error('--dataset docs needs --base-url');
  } catch (error) {
    console.error(String(error));
    return 2;
  }
  const baseUrl = values['base-url'] ?? 'https://localhost:9543';
  if (values.dataset === 'docs') return mainDocs(baseUrl);
  const user = values.user;
  const api = await SeedApi.signIn(baseUrl, user, process.env['SEED_PASSWORD'] ?? testRealmPassword(user));
  const studentPasswords = new Map(
    (process.env['SEED_STUDENT_PASSWORDS'] ?? '')
      .split(',')
      .filter((pair) => pair.includes(':'))
      .map((pair) => [pair.slice(0, pair.indexOf(':')), pair.slice(pair.indexOf(':') + 1)] as const),
  );
  const knowStudent: KnowStudent = async (login) => {
    const student = await SeedApi.signIn(baseUrl, login, studentPasswords.get(login) ?? testRealmPassword(login));
    await student.call('GET', '/api/chapters?size=1');
  };
  const started = Date.now();
  const result = await seed(api, console.info, knowStudent);
  console.info(
    `seeded ${baseUrl} in ${Math.round((Date.now() - started) / 1000)} s: ` +
      `${Object.keys(result.models).length} models, ${Object.keys(result.groups).length} group, ` +
      `${Object.keys(result.chapters).length} chapters, ` +
      `${Object.keys(result.quizzes).length} quizzes, ${result.guides} guides`,
  );
  return 0;
}

/**
 * The one slot the docs dataset is built on (#488, docs/runbooks/guide-screenshots.md): its own compose project, state
 * directory and port, so the personas and the backdated learning records never land in the default e2e slot or another
 * one.
 */
export const DOCS_STACK = {
  project: 'mishv1-e2e2',
  stateDir: 'e2e/.stack2',
  origin: 'https://localhost:9443',
} as const;

type Env = Readonly<Record<string, string | undefined>>;

/**
 * Why `baseUrl` with this environment is not the docs slot (null = it is): COMPOSE_PROJECT_NAME and STATE_DIR must name
 * DOCS_STACK explicitly (no default slot), the base URL must be its origin, and the slot's env file must say the same
 * EXTERNAL_BASE_URL (the backdating writes into the database of the slot the env names).
 */
export async function docsStackProblem(
  baseUrl: string,
  env: Env,
  readEnvFile: (file: string) => string = (file) => readFileSync(file, 'utf8'),
): Promise<string | null> {
  const { stackEnvFile, stackStateDir, REPO_ROOT } = await import('../../e2e/lib/stack-env.ts');
  if (env['COMPOSE_PROJECT_NAME'] !== DOCS_STACK.project)
    return `COMPOSE_PROJECT_NAME must be ${DOCS_STACK.project}, the docs slot (is ${env['COMPOSE_PROJECT_NAME'] ?? 'unset'})`;
  if (!env['STATE_DIR'] || stackStateDir(env) !== path.resolve(REPO_ROOT, DOCS_STACK.stateDir))
    return `STATE_DIR must be ${DOCS_STACK.stateDir}, the docs slot (is ${env['STATE_DIR'] ?? 'unset'})`;
  let origin: string;
  try {
    origin = new URL(baseUrl).origin;
  } catch {
    return `${baseUrl} is not a URL`;
  }
  if (origin !== DOCS_STACK.origin) return `--base-url must be ${DOCS_STACK.origin}, the docs slot (is ${origin})`;
  const envFile = stackEnvFile(env);
  let text: string;
  try {
    text = readEnvFile(envFile);
  } catch {
    return `the docs slot has no env file ${envFile}: start it with e2e/scripts/stack.sh first`;
  }
  const external = text
    .split('\n')
    .filter((l) => l.startsWith('EXTERNAL_BASE_URL='))
    .pop()
    ?.slice('EXTERNAL_BASE_URL='.length)
    .trim();
  if (!external || new URL(external).origin !== origin)
    return `${baseUrl} is not the stack of ${envFile} (${external ?? 'no EXTERNAL_BASE_URL'})`;
  return null;
}

/** `--dataset docs` (docs-seed.ts): only on the docs slot, checked before anything is read or signed in. */
export async function mainDocs(baseUrl: string, env: Env = process.env): Promise<number> {
  const problem = await docsStackProblem(baseUrl, env);
  if (problem) throw new Error(`the docs dataset runs only on its own stack: ${problem}`);
  const assets = loadDocsAssets();
  const password = env[DOCS_PASSWORD_ENV];
  if (!password) throw new Error(`set ${DOCS_PASSWORD_ENV} (the docs personas' password, docs-personas.sh)`);
  const release = ((await (await fetch(new URL('/release.json', baseUrl))).json()) as { version: string }).version;
  const started = Date.now();
  const result = await seedDocs({
    signIn: (login) => SeedApi.signIn(baseUrl, login, password),
    assets,
    areaUv: jpegAreaUv,
    backdate: stackBackdate,
    release,
  });
  console.info(
    `docs dataset on ${baseUrl} (${env['COMPOSE_PROJECT_NAME']}) in ${Math.round((Date.now() - started) / 1000)} s: ` +
      `model ${result.modelId}, course ${result.courseId}, ${result.replayed} students replayed, ` +
      `${result.backdated} records backdated`,
  );
  return 0;
}

if (import.meta.main) {
  main().then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(
        `seed failed: ${certificateHint(error) ?? (error instanceof Error ? error.message : String(error))}`,
      );
      process.exit(1);
    },
  );
}
