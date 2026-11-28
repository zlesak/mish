/** Longer return paths are not ours (the router never builds them) and only cost parsing. */
const MAX_LENGTH = 2048;

/**
 * Where to go after sign-in: only a path of this origin (open-redirect guard). Anything that would or could leave the
 * app becomes the home page:
 * - an absolute URL of another origin, `javascript:` and other schemes;
 * - a protocol-relative `//host`, also when dot segments resolve to one (`/a/..//evil`, `/%2e%2e//evil`, DEVCR-V4);
 * - backslashes, control characters, tabs and newlines (the URL parser drops or rewrites them);
 * - encoded slashes and backslashes (`%2F`, `%5C`), which no route of ours uses;
 * - very long input.
 * The input is resolved with `new URL(value, origin)`; the result must have this origin and is returned as the resolved
 * path + query + hash, checked again for `//`.
 */
export function safeReturnTo(value: unknown, origin: string): string {
  if (typeof value !== 'string' || value === '' || value.length > MAX_LENGTH) return '/';
  // eslint-disable-next-line no-control-regex -- control characters are exactly what this refuses
  if (/[\u0000-\u001f\u007f\\]/.test(value) || /%(2f|5c)/i.test(value)) return '/';
  const local = value.startsWith(origin + '/') ? value.slice(origin.length) : value;
  if (!local.startsWith('/') || local.startsWith('//')) return '/';
  let url: URL;
  try {
    url = new URL(local, origin);
  } catch (error) {
    console.warn('[@mish/auth] unreadable returnTo ignored', error instanceof Error ? error.name : typeof error);
    return '/';
  }
  const path = `${url.pathname}${url.search}${url.hash}`;
  return url.origin === origin && path.startsWith('/') && !path.startsWith('//') ? path : '/';
}
