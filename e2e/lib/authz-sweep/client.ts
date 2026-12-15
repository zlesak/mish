// The in-process HTTP client of the authorization sweep: one keep-alive Playwright request context for the whole run,
// the identity's bearer token per request, at most `rate` requests a second over everything it sends (token grants
// included), a few requests in flight. A 429 of a gateway zone (upload, import, impact) is waited out with the zone's
// Retry-After and sent again, so the limits of nginx never show up as cells.
import { randomUUID } from 'node:crypto';
import { request as playwrightRequest, type APIRequestContext } from '@playwright/test';
import { bearerTokenOf, stackUrl } from '../api';
import type { TestUser } from '../keycloak';
import type { CellRequest } from './cells';
import type { IdentityName } from './oracle';

export interface SweepResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly ms: number;
  /** How many times a 429 was waited out. */
  readonly retries: number;
}

const PERSONAS: readonly IdentityName[] = ['alice', 'bart', 'carol', 'dana', 'erik'];

/** `exp` of a JWT in seconds (0 when unreadable). */
export function expiryOf(token: string): number {
  try {
    return (JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as { exp?: number }).exp ?? 0;
  } catch {
    return 0;
  }
}

/** Start times at least 1000/rate ms apart; `slot()` resolves when the next request may start. */
export class RateLimiter {
  private next = 0;
  constructor(
    private readonly rate: number,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}
  async slot(): Promise<void> {
    const at = Math.max(this.now(), this.next);
    this.next = at + 1000 / this.rate;
    const wait = at - this.now();
    if (wait > 0) await this.sleep(wait);
  }
}

/**
 * nginx zones stricter than the sweep's rate (infra/nginx/templates/default.conf.template): `import` lets 30 requests a
 * minute through per address. The sweep paces them itself instead of collecting 429s; any other 429 waits Retry-After.
 */
const ZONES: readonly { readonly match: RegExp; readonly rate: number }[] = [
  { match: /^\/api\/chapters\/imports\//, rate: 0.45 },
];

export class SweepClient {
  private readonly zones = ZONES.map((z) => ({ match: z.match, limiter: new RateLimiter(z.rate) }));
  private readonly tokens = new Map<IdentityName, { token: string; exp: number }>();
  private constructor(
    private readonly context: APIRequestContext,
    private readonly limiter: RateLimiter,
    /** Synthetic students of the test realm: identity → username (password grant of the test client). */
    private readonly synthetic: Readonly<Partial<Record<IdentityName, string>>>,
  ) {}

  static async create(rate: number, synthetic: Readonly<Partial<Record<IdentityName, string>>>) {
    const context = await playwrightRequest.newContext({ baseURL: stackUrl(), ignoreHTTPSErrors: true });
    return new SweepClient(context, new RateLimiter(rate), synthetic);
  }

  async dispose() {
    await this.context.dispose();
  }

  /** A token with at least a minute left (the realm's tokens live 300 s, a sweep runs longer). */
  async tokenOf(identity: IdentityName): Promise<string> {
    const kept = this.tokens.get(identity);
    if (kept && kept.exp - Date.now() / 1000 > 60) return kept.token;
    await this.limiter.slot();
    let token: string;
    const username = this.synthetic[identity];
    if (username) {
      const response = await this.context.post('/auth/realms/mish/protocol/openid-connect/token', {
        form: {
          grant_type: 'password',
          client_id: 'mish-e2e',
          username,
          password: process.env['K6_PASSWORD'] ?? 'password',
        },
      });
      if (!response.ok()) throw new Error(`token for ${username}: ${response.status()} (perf/k6/create-users.sh run?)`);
      token = ((await response.json()) as { access_token: string }).access_token;
    } else if (PERSONAS.includes(identity)) {
      token = await bearerTokenOf(identity as TestUser);
    } else throw new Error(`no credentials for ${identity}`);
    this.tokens.set(identity, { token, exp: expiryOf(token) });
    return token;
  }

  async send(identity: IdentityName, request: CellRequest, timeoutMs = 20_000): Promise<SweepResponse> {
    for (let retries = 0; ; retries++) {
      const headers: Record<string, string> = { accept: 'application/json, application/problem+json, */*' };
      if (identity !== 'anonymous') headers['authorization'] = `Bearer ${await this.tokenOf(identity)}`;
      if (request.idempotencyKey) headers['idempotency-key'] = randomUUID();
      if (request.method !== 'GET') await this.zones.find((z) => z.match.test(request.url))?.limiter.slot();
      await this.limiter.slot();
      const started = Date.now();
      const response = await this.context.fetch(request.url, {
        method: request.method,
        headers,
        ...(request.json !== undefined ? { data: request.json } : {}),
        ...(request.multipart ? { multipart: toForm(request.multipart) } : {}),
        failOnStatusCode: false,
        maxRedirects: 0,
        timeout: timeoutMs,
      });
      const body = await response.text();
      if (response.status() === 429 && retries < 20) {
        const after = Number(response.headers()['retry-after'] ?? '3');
        await new Promise((r) => setTimeout(r, (Number.isFinite(after) && after > 0 ? after : 3) * 1000));
        continue;
      }
      return { status: response.status(), headers: response.headers(), body, ms: Date.now() - started, retries };
    }
  }
}

function toForm(parts: NonNullable<CellRequest['multipart']>): FormData {
  const form = new FormData();
  for (const [name, value] of parts) {
    if (typeof value === 'string') form.append(name, value);
    else form.append(name, new Blob([new Uint8Array(value.buffer)], { type: value.mimeType }), value.name);
  }
  return form;
}

/** Runs `work` over `items` with at most `concurrency` in flight (the limiter keeps the rate). */
export async function pool<T, R>(
  items: readonly T[],
  concurrency: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}
