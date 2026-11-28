/** MISH realm roles (#65). `admin` does not include `teacher` (D2). */
export const ROLES = ['student', 'teacher', 'admin'] as const;
export type Role = (typeof ROLES)[number];

/** The authenticated caller. `sub` is the user id everywhere (AUTH-003); names never reach logs (AUD-007). */
export interface Principal {
  readonly sub: string;
  readonly roles: ReadonlySet<Role>;
  /** Token expiry (`exp`, epoch seconds). Long-lived responses (SSE) end by then (R16 point 4). */
  readonly expiresAt?: number;
}

/**
 * AUTH-001: roles come only from realm_access.roles; only student/teacher/admin count, everything else
 * (default-roles-mish, offline_access, client roles in resource_access) is ignored.
 */
export function rolesFromClaims(claims: Readonly<Record<string, unknown>>): ReadonlySet<Role> {
  const realmAccess = claims['realm_access'];
  if (typeof realmAccess !== 'object' || realmAccess === null) return new Set();
  const roles = (realmAccess as Record<string, unknown>)['roles'];
  if (!Array.isArray(roles)) return new Set();
  return new Set(roles.filter((r): r is Role => typeof r === 'string' && (ROLES as readonly string[]).includes(r)));
}
