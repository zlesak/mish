// The stack's API for the seed (fetch, no dependencies): a token from the test realm, uploads through the staging
// area with their file-check operation, models and chapters created, published and found again by name.
import { randomUUID } from 'node:crypto';
import https from 'node:https';
import type { SeedFile } from './data.ts';

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);
/** The largest page the listings allow (common.yaml `Size`), and how many pages a lookup by name may read. */
export const FIND_PAGE_SIZE = 100;
export const FIND_MAX_PAGES = 20;

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * `fetch` for the stack's address. The local stacks have a self-signed certificate, so a request to this machine goes
 * over node:https with the certificate unchecked for that request only; any other host is fetched as usual, and the
 * process keeps its certificate checks. No redirects are followed for a local address: the stack sends none here.
 */
export async function stackFetch(url: URL, init: RequestInit = {}): Promise<Response> {
  if (url.protocol !== 'https:' || !LOCAL_HOSTS.has(url.hostname)) return fetch(url, init);
  // `Request` writes the body (JSON, form, multipart) and its Content-Type exactly as `fetch` would.
  const request = new Request(url, init);
  const body = request.body === null ? undefined : Buffer.from(await request.arrayBuffer());
  const headers = Object.fromEntries(request.headers);
  if (body) headers['content-length'] = String(body.length);
  return new Promise((resolve, reject) => {
    const outgoing = https.request(
      url,
      {
        method: request.method,
        headers,
        // The stack's own certificate, on this machine: any other host has left above.
        rejectUnauthorized: false,
        // A stack that never answers must not hold the seed for good; `fetch` gives up after the same time.
        signal: init.signal ?? AbortSignal.timeout(300_000),
      },
      (answer) => {
        const chunks: Buffer[] = [];
        answer.on('data', (chunk: Buffer) => chunks.push(chunk));
        answer.on('error', reject);
        answer.on('end', () => {
          const status = answer.statusCode!;
          const content = [204, 205, 304].includes(status) ? null : Buffer.concat(chunks);
          resolve(new Response(content, { status, headers: { 'content-type': answer.headers['content-type'] ?? '' } }));
        });
      },
    );
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

interface Operation {
  id: string;
  state: string;
  result?: { uploadId?: string } | null;
  resource?: { id?: string } | null;
  error?: { code?: string } | null;
}

export class SeedApi {
  readonly baseUrl: string;
  readonly #token: string;
  readonly #pollMs: number;

  /** The bearer token (the docs dataset reads the persona's `sub` from it, for the pseudonym of its records). */
  get token(): string {
    return this.#token;
  }

  constructor(baseUrl: string, token: string, pollMs = 500) {
    this.baseUrl = baseUrl;
    this.#token = token;
    this.#pollMs = pollMs;
  }

  /**
   * A token by the password grant of the realm's `mish-e2e` client. That client and its users exist only in the test
   * realm (infra/keycloak/realm-mish.json), which the local and staging-like stacks import; a production realm has
   * neither, so the seed cannot run there by accident.
   */
  static async signIn(baseUrl: string, username: string, password: string): Promise<SeedApi> {
    const response = await stackFetch(new URL('/auth/realms/mish/protocol/openid-connect/token', baseUrl), {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'password', client_id: 'mish-e2e', username, password }),
    });
    if (!response.ok) throw new Error(`sign-in of ${username}: ${response.status} ${await response.text()}`);
    return new SeedApi(baseUrl, ((await response.json()) as { access_token: string }).access_token);
  }

  async call<T>(method: string, path: string, body?: unknown, expected: number[] = [200, 201, 202]): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.#token}` };
    let payload: BodyInit | undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    // POST and the model update (updateModel) require one; other PUTs ignore it.
    if (method === 'POST' || method === 'PUT') headers['Idempotency-Key'] = randomUUID();
    const response = await stackFetch(new URL(path, this.baseUrl), { method, headers, body: payload });
    if (!expected.includes(response.status))
      throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    const text = await response.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  /** Polls an operation to its end; anything but `succeeded` throws with the operation's error code. */
  async settle(operation: Operation, timeoutMs = 120_000): Promise<Operation> {
    const until = Date.now() + timeoutMs;
    let current = operation;
    while (!TERMINAL.has(current.state)) {
      if (Date.now() > until) throw new Error(`operation ${current.id} still ${current.state} after ${timeoutMs} ms`);
      await new Promise((resolve) => setTimeout(resolve, this.#pollMs));
      current = await this.call<Operation>('GET', `/api/operations/${current.id}`);
    }
    if (current.state !== 'succeeded')
      throw new Error(`operation ${current.id} ${current.state}: ${current.error?.code}`);
    return current;
  }

  /** One file into the staging area, after its file-check (antivirus included); returns the upload id. */
  async upload(file: SeedFile, timeoutMs?: number): Promise<string> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(file.bytes)], { type: file.type }), file.name);
    const done = await this.settle(await this.call<Operation>('POST', '/api/models/uploads', form), timeoutMs);
    if (!done.result?.uploadId) throw new Error(`upload ${file.name}: no uploadId`);
    return done.result.uploadId;
  }

  /** One picture for chapter content (`uploadChapterImage`, all of the upload's checks); returns its `imageId`. */
  async uploadImage(file: SeedFile): Promise<string> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(file.bytes)], { type: file.type }), file.name);
    const image = await this.call<{ imageId?: string }>('POST', '/api/chapters/images', form);
    if (!image?.imageId) throw new Error(`chapter image ${file.name}: no imageId`);
    return image.imageId;
  }

  /**
   * The id of the item named exactly `name` in a listing, or null. The listing filter is a substring match, so on a
   * polluted stack the exact name can sit past the first page: pages of 100 are read until the exact name or the end
   * (DEVCR-M3-3 NIT-5), bounded by `maxPages` so a stack with thousands of look-alikes fails loudly instead of looping.
   */
  async findByName(
    listing: '/api/models' | '/api/chapters' | '/api/quizzes' | '/api/groups',
    name: string,
    maxPages = FIND_MAX_PAGES,
  ): Promise<string | null> {
    for (let page = 0; page < maxPages; page++) {
      const found = await this.call<{ total: number; elements: { id: string; name: string }[] }>(
        'GET',
        `${listing}?name=${encodeURIComponent(name)}&size=${FIND_PAGE_SIZE}&page=${page}`,
      );
      const hit = found.elements.find((item) => item.name === name);
      if (hit) return hit.id;
      if ((page + 1) * FIND_PAGE_SIZE >= found.total || found.elements.length === 0) return null;
    }
    throw new Error(`find ${name}: more than ${maxPages * FIND_PAGE_SIZE} items match in ${listing}`);
  }
}
