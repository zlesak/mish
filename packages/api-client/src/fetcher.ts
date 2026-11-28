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
  return (type.includes('json') ? await response.json() : await response.text()) as T;
}
