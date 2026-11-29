// The stack's API as a test user, for seeding and preparing content (M2-7 round 2): a token from the test realm's
// `mish-e2e` client (password grant, test realm only, infra/keycloak/realm-mish.json) and a Playwright request
// context that sends it. The UI flows themselves are tested through the UI (features/modely.feature); this is the
// fast path for content a test needs to exist.
import { randomUUID } from 'node:crypto';
import { request as playwrightRequest, type APIRequestContext } from '@playwright/test';
import { passwordOf, type TestUser } from './keycloak';
import { allModelFiles, type UploadFile } from './models';
import { grantWithRetry } from './token-retry';

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

export function stackUrl(): string {
  const base = process.env['BASE_URL'];
  if (!base) throw new Error('the API helpers need the compose stack (BASE_URL)');
  return base;
}

/** A request context signed in as `user` through the API. Dispose it when done. */
export async function apiAs(user: TestUser): Promise<APIRequestContext> {
  const baseURL = stackUrl();
  const anonymous = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
  // Workers may ask for the same user's token at the same moment; Keycloak answers one of them 400 and grants it when
  // asked again. Only that 400 is retried (lib/token-retry.ts, M2-8); a wrong password fails at once.
  const token = await grantWithRetry(user, () =>
    anonymous.post('/auth/realms/mish/protocol/openid-connect/token', {
      form: { grant_type: 'password', client_id: 'mish-e2e', username: user, password: passwordOf(user) },
    }),
  );
  await anonymous.dispose();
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
  const response = await api.post('/api/models/uploads', {
    headers: { 'Idempotency-Key': randomUUID() },
    multipart: { file },
  });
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
  { name, publish }: { name: string; publish: boolean },
): Promise<string> {
  const [obj, main, areas, csv] = allModelFiles();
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
  const created = await api.post('/api/models', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { name, files },
  });
  const processed = await settle(api, (await expectOk(created, `create model ${name}`)) as Operation);
  const modelId = processed.resource?.id;
  if (!modelId) throw new Error(`create model ${name}: no model id`);
  if (publish) {
    const { version } = (await expectOk(await api.get(`/api/models/${modelId}`), 'model')) as { version: number };
    await expectOk(await api.post(`/api/models/${modelId}/publish`, { data: { version } }), `publish ${modelId}`);
  }
  return modelId;
}

/** A draft chapter whose main model is `modelId` (the usage projection then lists it, R27). */
export async function createChapterViaApi(
  api: APIRequestContext,
  { name, modelId }: { name: string; modelId: string },
): Promise<{ id: string; version: number }> {
  const response = await api.post('/api/chapters', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: {
      name,
      content: { blocks: [{ id: 'odstavec1', type: 'paragraph', data: { text: 'Text kapitoly.' } }] },
      mainModelId: modelId,
    },
  });
  return (await expectOk(response, `create chapter ${name}`)) as { id: string; version: number };
}

export async function deleteChapterViaApi(api: APIRequestContext, chapter: { id: string; version: number }) {
  const response = await api.delete(`/api/chapters/${chapter.id}?version=${chapter.version}`);
  if (response.status() !== 204) throw new Error(`delete chapter ${chapter.id}: ${response.status()}`);
}
