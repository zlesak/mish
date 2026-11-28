import { describeError } from './log';
// Reading the access token in the browser. The token is not verified here (the API verifies every request, T-B5-02);
// the UI only needs the user's id, name and roles to decide what to show (hiding is not protection, AUTH-012).

/** Roles of MISH (D1, docs/security/permissions.yaml); other realm roles (default-roles-mish, offline_access) are ignored. */
export const roles = ['student', 'teacher', 'admin'] as const;
export type Role = (typeof roles)[number];

export interface AuthUser {
  /** `sub` of the token: the user's id in Keycloak. */
  readonly id: string;
  /** Display name (`name`, else `preferred_username`); never used for decisions. */
  readonly name: string;
  readonly roles: readonly Role[];
}

/** Decoded JSON payload of a JWT, or undefined when it is not one. */
export function decodePayload(token: string): Record<string, unknown> | undefined {
  const part = token.split('.')[1];
  if (part === undefined) return undefined;
  try {
    const base64 = part.replaceAll('-', '+').replaceAll('_', '/');
    const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
    const json = new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
    const payload: unknown = JSON.parse(json);
    return typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : undefined;
  } catch (error) {
    // Not a JWT: the caller treats the token as carrying no user (and the API will refuse it).
    console.warn('[@mish/auth] access token is not a readable JWT', describeError(error));
    return undefined;
  }
}

/**
 * Roles only from `realm_access.roles` (D2, AUTH-001): not from client roles (`resource_access`) or groups, which the
 * API ignores too, so the UI never shows what the server would refuse.
 */
export function rolesOf(payload: Record<string, unknown>): Role[] {
  const realmAccess = payload['realm_access'];
  const list =
    typeof realmAccess === 'object' && realmAccess !== null ? (realmAccess as { roles?: unknown }).roles : undefined;
  if (!Array.isArray(list)) return [];
  return roles.filter((role) => list.includes(role));
}

export function userOf(accessToken: string): AuthUser | undefined {
  const payload = decodePayload(accessToken);
  const sub = payload?.['sub'];
  if (payload === undefined || typeof sub !== 'string' || sub === '') return undefined;
  const name = [payload['name'], payload['preferred_username']].find((v) => typeof v === 'string' && v !== '');
  return { id: sub, name: typeof name === 'string' ? name : sub, roles: rolesOf(payload) };
}
