// The stack's API as a test user, for seeding and preparing content (M2-7 round 2): a token from the test realm's
// `mish-e2e` client (password grant, test realm only, infra/keycloak/realm-mish.json) and a Playwright request
// context that sends it. The UI flows themselves are tested through the UI (features/modely.feature); this is the
// fast path for content a test needs to exist.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { request as playwrightRequest, type APIRequestContext } from '@playwright/test';
import { passwordOf, type TestUser } from './keycloak';
import { allModelFiles, type UploadFile } from './models';
import { makePng } from './png';
import { grantWithRetry } from './token-retry';
import { withinUploadLimit } from './upload-limit';

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

export function stackUrl(): string {
  const base = process.env['BASE_URL'];
  if (!base) throw new Error('the API helpers need the compose stack (BASE_URL)');
  return base;
}

/**
 * The token of `user` is asked for once and kept in a file for the other workers and calls (the realm's access token
 * lives 300 s; one is reused while it has a minute left). Every password grant of a user that races another one is a
 * failed login in Keycloak's brute-force count (the simultaneous-grant 400 below), five of them lock the user for a
 * minute: with many specs and workers asking for bart's token at the same moment the UI sign-in of the next test was
 * answered "Neplatné jméno nebo heslo" (Full CI of PR #225, firefox, `user_temporarily_disabled`). The first call of a
 * user (the seed step of the warm-up) writes the file; the others read it. (A separate warm-up step asking for all
 * tokens at once raced the UI sign-ins of the same users and locked erik in a local run: not done.)
 */
export const tokenFile = (user: TestUser) =>
  path.resolve(import.meta.dirname, `../.auth/token-${user}-${new URL(stackUrl()).port || 'default'}.json`);

/** `exp` (seconds) of a JWT, or 0. */
function expiryOf(token: string): number {
  try {
    return (JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as { exp?: number }).exp ?? 0;
  } catch {
    return 0;
  }
}

/** A kept token with more than `marginSeconds` left, or null. */
export function keptToken(file: string, now = Date.now() / 1000, marginSeconds = 60): string | null {
  try {
    const { token } = JSON.parse(readFileSync(file, 'utf8')) as { token?: string };
    return token && expiryOf(token) - now > marginSeconds ? token : null;
  } catch {
    return null;
  }
}

/** `kid` (the signing key) in the header of a JWT, or null. */
export function keyIdOf(token: string): string | null {
  try {
    return (
      (JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString('utf8')) as { kid?: string }).kid ?? null
    );
  } catch {
    return null;
  }
}

/**
 * A kept token outlives the stack that issued it (a recreated stack has a new realm with new signing keys, while the file
 * says "valid for 4 more minutes"): every call with it was a 401. The token is only reused when its `kid` is one of the
 * keys the running Keycloak publishes. Asked once per process and key, so the check costs one unauthenticated GET.
 */
const verifiedKeys = new Set<string>();
async function signedByRunningStack(token: string, baseURL: string): Promise<boolean> {
  const kid = keyIdOf(token);
  if (!kid) return false;
  const memo = `${baseURL} ${kid}`;
  if (verifiedKeys.has(memo)) return true;
  const anonymous = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
  try {
    const response = await anonymous.get('/auth/realms/mish/protocol/openid-connect/certs');
    if (!response.ok()) return false;
    const { keys } = (await response.json()) as { keys?: { kid?: string }[] };
    if (!keys?.some((key) => key.kid === kid)) return false;
    verifiedKeys.add(memo);
    return true;
  } catch {
    return false;
  } finally {
    await anonymous.dispose();
  }
}

function keepToken(file: string, token: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify({ token }));
  renameSync(temporary, file); // atomic: a reader never sees half a file
}

async function tokenFor(user: TestUser, baseURL: string): Promise<string> {
  const file = tokenFile(user);
  const kept = keptToken(file);
  if (kept && (await signedByRunningStack(kept, baseURL))) return kept;
  const anonymous = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
  try {
    // Workers may ask for the same user's token at the same moment; Keycloak answers one of them 400 and grants it when
    // asked again. Only that 400 is retried (lib/token-retry.ts, M2-8); a wrong password fails at once.
    const token = await grantWithRetry(user, () =>
      anonymous.post('/auth/realms/mish/protocol/openid-connect/token', {
        form: { grant_type: 'password', client_id: 'mish-e2e', username: user, password: passwordOf(user) },
      }),
    );
    keepToken(file, token);
    return token;
  } finally {
    await anonymous.dispose();
  }
}

/** The kept or a fresh access token of `user` (for a client that sends Authorization itself, lib/authz-sweep). */
export function bearerTokenOf(user: TestUser): Promise<string> {
  return tokenFor(user, stackUrl());
}

/** A request context signed in as `user` through the API. Dispose it when done. */
export async function apiAs(user: TestUser): Promise<APIRequestContext> {
  const baseURL = stackUrl();
  const token = await tokenFor(user, baseURL);
  return playwrightRequest.newContext({
    baseURL,
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: { Authorization: `Bearer ${token}` },
  });
}

interface Operation {
  id: string;
  state: string;
  result?: { uploadId?: string } | null;
  resource?: { id?: string } | null;
  error?: { code?: string } | null;
}

async function expectOk(response: Awaited<ReturnType<APIRequestContext['get']>>, what: string) {
  if (!response.ok()) throw new Error(`${what}: ${response.status()} ${await response.text()}`);
  return response.json() as Promise<unknown>;
}

/** Polls an operation until it is terminal; a failed or cancelled one throws with its error code. */
export async function settle(api: APIRequestContext, operation: Operation, timeoutMs = 90_000): Promise<Operation> {
  const until = Date.now() + timeoutMs;
  let current = operation;
  while (!TERMINAL.has(current.state)) {
    if (Date.now() > until) throw new Error(`operation ${current.id} still ${current.state} after ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 500));
    current = (await expectOk(await api.get(`/api/operations/${current.id}`), `operation ${current.id}`)) as Operation;
  }
  if (current.state !== 'succeeded')
    throw new Error(`operation ${current.id} ${current.state}: ${current.error?.code}`);
  return current;
}

/** Uploads one file to the staging area and waits for its file-check; returns the upload id. */
export async function uploadFileViaApi(api: APIRequestContext, file: UploadFile): Promise<string> {
  const headers = { 'Idempotency-Key': randomUUID() };
  const response = await withinUploadLimit(() => api.post('/api/models/uploads', { headers, multipart: { file } }));
  const done = await settle(api, (await expectOk(response, `upload ${file.name}`)) as Operation);
  const uploadId = done.result?.uploadId;
  if (!uploadId) throw new Error(`upload ${file.name}: no uploadId`);
  return uploadId;
}

/**
 * The fixture model (OBJ + main texture + other texture with its areas CSV) created through the API; published when
 * asked. Returns the model id.
 */
export async function createModelViaApi(
  api: APIRequestContext,
  {
    name,
    publish,
    pictured = false,
    oriented = false,
  }: { name: string; publish: boolean; pictured?: boolean; oriented?: boolean },
): Promise<string> {
  const [obj, main, areas, csv] = allModelFiles();
  // A picture for the lists (MOD-041), as the form of a browser with WebGL would draw one.
  const picture = pictured ? { pictureId: await uploadPictureViaApi(api), view: null } : undefined;
  const id = async (file: UploadFile | undefined) => uploadFileViaApi(api, file!);
  const files = {
    uploadId: await id(obj),
    fileSenseType: 'MODEL',
    relatedFiles: [
      { uploadId: await id(main), fileSenseType: 'MAIN_TEXTURE', name: 'Povrch' },
      {
        uploadId: await id(areas),
        fileSenseType: 'OTHER_TEXTURE',
        name: 'Oblasti',
        relatedFiles: [{ uploadId: await id(csv), fileSenseType: 'CSV_FILE' }],
      },
    ],
  };
  const headers = { 'Idempotency-Key': randomUUID() };
  const created = await withinUploadLimit(() =>
    api.post('/api/models', {
      headers,
      data: {
        name,
        files,
        ...(picture && { picture }),
        // #1001: only a model with an orientation has the view cube.
        ...(oriented && { orientation: { front: '+z', up: '+y' } }),
      },
    }),
  );
  const processed = await settle(api, (await expectOk(created, `create model ${name}`)) as Operation);
  const modelId = processed.resource?.id;
  if (!modelId) throw new Error(`create model ${name}: no model id`);
  if (publish) {
    const { version } = (await expectOk(await api.get(`/api/models/${modelId}`), 'model')) as { version: number };
    await expectOk(await api.post(`/api/models/${modelId}/publish`, { data: { version } }), `publish ${modelId}`);
  }
  return modelId;
}

async function uploadPictureViaApi(api: APIRequestContext): Promise<string> {
  const file = { name: 'picture.png', mimeType: 'image/png', buffer: makePng(780, 540) };
  const response = await withinUploadLimit(() => api.post('/api/models/pictures', { multipart: { file } }));
  return ((await expectOk(response, 'upload model picture')) as { pictureId: string }).pictureId;
}

/** A draft chapter whose main model is `modelId` (the usage projection then lists it, R27). */
export async function createChapterViaApi(
  api: APIRequestContext,
  {
    name,
    modelId,
    blocks = [{ id: 'odstavec1', type: 'paragraph', data: { text: 'Text kapitoly.' } }],
  }: { name: string; modelId: string; blocks?: readonly unknown[] },
): Promise<{ id: string; version: number }> {
  const response = await api.post('/api/chapters', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: {
      name,
      content: { blocks },
      mainModelId: modelId,
    },
  });
  return (await expectOk(response, `create chapter ${name}`)) as { id: string; version: number };
}

export async function deleteChapterViaApi(api: APIRequestContext, chapter: { id: string; version: number }) {
  const response = await api.delete(`/api/chapters/${chapter.id}?version=${chapter.version}`);
  if (response.status() !== 204) throw new Error(`delete chapter ${chapter.id}: ${response.status()}`);
}

/** A quiz of the test's own (lib/seed-quiz.ts `quizInput`); published when asked. Returns its id and latest version. */
export async function createQuizViaApi(
  api: APIRequestContext,
  input: ReturnType<typeof import('./seed-quiz').quizInput>,
  { publish = false }: { publish?: boolean } = {},
): Promise<{ id: string; version: number }> {
  const created = (await expectOk(
    await api.post('/api/quizzes', { headers: { 'Idempotency-Key': randomUUID() }, data: input }),
    `create quiz ${input.name}`,
  )) as { id: string; version: number };
  if (!publish) return created;
  const published = (await expectOk(
    await api.post(`/api/quizzes/${created.id}/publish`, { data: { version: created.version } }),
    `publish quiz ${input.name}`,
  )) as { version: number };
  return { id: created.id, version: published.version };
}

/** Deletes a quiz of the test's own; one that is already gone (the scenario deleted it) is fine. */
export async function deleteQuizViaApi(api: APIRequestContext, id: string) {
  const current = await api.get(`/api/quizzes/${id}/summary`);
  if (current.status() === 404) return;
  const { version } = (await expectOk(current, `read quiz ${id}`)) as { version: number };
  const response = await api.delete(`/api/quizzes/${id}?version=${version}`);
  if (response.status() !== 204) throw new Error(`delete quiz ${id}: ${response.status()}`);
}
