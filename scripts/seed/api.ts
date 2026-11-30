// The stack's API for the seed (fetch, no dependencies): a token from the test realm, uploads through the staging
// area with their file-check operation, models and chapters created, published and found again by name.
import { randomUUID } from 'node:crypto';
import type { SeedFile } from './data.ts';

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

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
    const response = await fetch(new URL('/auth/realms/mish/protocol/openid-connect/token', baseUrl), {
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
    if (method === 'POST') headers['Idempotency-Key'] = randomUUID();
    const response = await fetch(new URL(path, this.baseUrl), { method, headers, body: payload });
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

  /** The id of the item named exactly `name` in a listing (`/api/models` or `/api/chapters`), or null. */
  async findByName(listing: '/api/models' | '/api/chapters', name: string): Promise<string | null> {
    const page = await this.call<{ elements: { id: string; name: string }[] }>(
      'GET',
      `${listing}?name=${encodeURIComponent(name)}&size=50`,
    );
    return page.elements.find((item) => item.name === name)?.id ?? null;
  }
}
