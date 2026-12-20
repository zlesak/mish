// Unsigned JWT for tests: the browser never verifies tokens (the API does), it only reads the payload.
const base64url = (value: unknown) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');

export const fakeJwt = (payload: Record<string, unknown>) =>
  `${base64url({ alg: 'none', typ: 'JWT' })}.${base64url(payload)}.signature`;

/**
 * What oidc-client-ts throws when the token endpoint refuses a grant (`ErrorResponse`): `error`, `error_description`
 * and the posted `form`, which holds the refresh token or the code and its PKCE verifier.
 */
export function tokenEndpointError(error: string, form: Record<string, string> = {}) {
  return Object.assign(new Error(error), {
    name: 'ErrorResponse',
    error,
    error_description: `${error} (Keycloak)`,
    form: new URLSearchParams(form),
  });
}
