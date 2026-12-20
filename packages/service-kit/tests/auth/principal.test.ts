import { describe, expect, it } from 'vitest';
import { rolesFromClaims } from '../../src/auth/principal';

describe('rolesFromClaims', () => {
  it('AUTH-001 only realm_access.roles, only student/teacher/admin', () => {
    expect([
      ...rolesFromClaims({ realm_access: { roles: ['teacher', 'default-roles-mish', 'offline_access'] } }),
    ]).toEqual(['teacher']);
    expect([...rolesFromClaims({ resource_access: { mish: { roles: ['admin'] } } })]).toEqual([]);
    expect([...rolesFromClaims({})]).toEqual([]);
    expect([...rolesFromClaims({ realm_access: { roles: 'admin' } })]).toEqual([]);
    // Client roles under any client key are ignored, also next to an empty realm role list (W4-6).
    expect([
      ...rolesFromClaims({
        realm_access: { roles: [] },
        resource_access: {
          'mish-api': { roles: ['admin'] },
          'mish-web': { roles: ['teacher'] },
          mish: { roles: ['admin'] },
        },
      }),
    ]).toEqual([]);
  });

  it('AUTH-005 roles add up; admin does not imply teacher (D2)', () => {
    const carol = rolesFromClaims({ realm_access: { roles: ['student', 'admin'] } });
    expect(carol.has('admin')).toBe(true);
    expect(carol.has('teacher')).toBe(false);
  });
});
