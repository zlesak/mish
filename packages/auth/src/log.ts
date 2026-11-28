/**
 * What may be logged about an error of the sign-in flow: its name and the OAuth `error` / `error_description`. Never the
 * error object itself: oidc-client-ts's `ErrorResponse` carries the posted `form` (refresh token, code and its PKCE
 * verifier), and a console capture (RUM) would ship it (DEVCR-V4 MINOR-1).
 */
export function describeError(error: unknown): Record<string, string> {
  if (typeof error !== 'object' || error === null) return { type: typeof error };
  const fields: Record<string, string> = {};
  for (const key of ['name', 'error', 'error_description'] as const) {
    const value = (error as Record<string, unknown>)[key];
    if (typeof value === 'string') fields[key] = value;
  }
  return fields;
}

/** Keycloak refused the grant: the refresh token (or code) is dead, the session has ended. Anything else is transient. */
export const isGrantRefused = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { error?: unknown }).error === 'invalid_grant';
