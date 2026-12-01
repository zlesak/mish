/* global __ENV, __VU */
// k6 side of the M3-11 scenarios: sessions of the test realm (password grant of `mish-e2e`, refresh before expiry) and
// one `call` that tags every API request, so thresholds can single out `/api/**` from Keycloak traffic (nfr.md:
// "http_req_duration for /api/** excluding upload and download"). Runs only inside k6.
import http from 'k6/http';
import { idempotencyKey } from './plan.js';

export const BASE_URL = __ENV.BASE_URL || 'https://localhost:9543';
export const PASSWORD = __ENV.K6_PASSWORD || 'password';
const TOKEN_URL = `${BASE_URL}/auth/realms/mish/protocol/openid-connect/token`;
/** Refresh this long before the access token (300 s in the test realm) expires. */
const REFRESH_MARGIN_S = 60;

const JSON_HEADERS = { 'Content-Type': 'application/json' };

function fromTokenResponse(response, username) {
  const body = response.json();
  return {
    username,
    access: body.access_token,
    refresh: body.refresh_token,
    expiresAt: Date.now() / 1000 + Number(body.expires_in),
  };
}

/** Password grant; null (and the request is counted as failed under scope:login) when Keycloak refuses. */
export function login(username, password = PASSWORD) {
  const response = http.post(
    TOKEN_URL,
    { grant_type: 'password', client_id: 'mish-e2e', username, password },
    { tags: { scope: 'login', name: 'token-password' } },
  );
  return response.status === 200 ? fromTokenResponse(response, username) : null;
}

/** The session with a fresh access token: refreshed through the token endpoint when it is about to expire. */
export function fresh(session) {
  if (session.expiresAt - Date.now() / 1000 > REFRESH_MARGIN_S) return session;
  const response = http.post(
    TOKEN_URL,
    { grant_type: 'refresh_token', client_id: 'mish-e2e', refresh_token: session.refresh },
    { tags: { scope: 'login', name: 'token-refresh' } },
  );
  if (response.status === 200) Object.assign(session, fromTokenResponse(response, session.username));
  return session;
}

/**
 * Password grants for many users at once (batches of `batchSize` parallel requests): a class signing in together,
 * which is also what calibrates zone `login` (30 r/s, burst 300). Returns the sessions in order; a refused sign-in
 * is null.
 */
export function loginMany(usernames, batchSize = 25, password = PASSWORD) {
  const sessions = [];
  for (let from = 0; from < usernames.length; from += batchSize) {
    const names = usernames.slice(from, from + batchSize);
    const responses = http.batch(
      names.map((username) => [
        'POST',
        TOKEN_URL,
        { grant_type: 'password', client_id: 'mish-e2e', username, password },
        { tags: { scope: 'login', name: 'token-password' } },
      ]),
    );
    responses.forEach((response, i) =>
      sessions.push(response.status === 200 ? fromTokenResponse(response, names[i]) : null),
    );
  }
  return sessions;
}

let counter = 0;

/**
 * One API request as `session`. `op` names the operation for thresholds (`start`, `save`, `submit`, ...); POSTs get an
 * Idempotency-Key. `expected` lists the statuses that are not failures (the default callback treats 4xx as failed).
 */
export function call(session, method, path, { body, op, name, runId = '0', expected, extraTags } = {}) {
  fresh(session);
  const headers = { ...JSON_HEADERS, Authorization: `Bearer ${session.access}` };
  if (method === 'POST') {
    counter += 1;
    headers['Idempotency-Key'] = idempotencyKey(runId, counter + __VU * 1_000_000);
  }
  const params = {
    headers,
    tags: {
      scope: 'api',
      op: op || 'other',
      name: name || `${method} ${path.split('?')[0].replace(/\/[0-9A-Za-z_-]{16,}/g, '/:id')}`,
      ...extraTags,
    },
  };
  if (expected) params.responseCallback = http.expectedStatuses(...expected);
  return http.request(method, `${BASE_URL}${path}`, body === undefined ? null : JSON.stringify(body), params);
}
