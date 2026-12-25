// The one request path of the generated client (orval `mutator`): @mish/auth's authFetch adds `Authorization` (R16)
// and `X-Request-Id`, waits through an ended session (re-login without navigation), and a failure becomes ApiError.
import { authFetch } from '@mish/auth';
import { toApiError } from './problem';

export async function apiFetch<T>(url: string, init: RequestInit): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has('Accept')) headers.set('Accept', 'application/json, application/problem+json');
  if (typeof init.body === 'string' && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const response = await authFetch(url, { ...init, headers });
  if (!response.ok) throw await toApiError(response);
  if (response.status === 204 || response.headers.get('Content-Length') === '0') return undefined as T;
  const type = response.headers.get('Content-Type') ?? '';
  return (await bodyOf(response, type).catch(cutOff)) as T;
}

/** JSON parsed, a text as a string, and a file (a picture, a model) as its bytes in a Blob. */
function bodyOf(response: Response, type: string): Promise<unknown> {
  if (type.includes('json')) return response.json();
  return type === '' || type.startsWith('text/') ? response.text() : response.blob();
}

/** The connection dropped in the middle of the answer: as a request that failed (marked in @mish/auth). */
function cutOff(error: unknown): never {
  if (error instanceof TypeError) Object.assign(error, { network: true });
  throw error;
}
