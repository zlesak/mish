import { describe, expect, it } from 'vitest';
import { rolesOf, userOf } from './token';
import { fakeJwt } from './test/fake-jwt';

describe('token (D2)', () => {
  it('roles come only from realm_access.roles; client roles, groups and unknown realm roles are ignored', () => {
    const payload = {
      realm_access: { roles: ['student', 'default-roles-mish', 'offline_access'] },
      resource_access: { 'mish-spa': { roles: ['teacher'] }, account: { roles: ['admin'] } },
      groups: ['/MISH-ucitele'],
      roles: ['admin'],
    };
    expect(rolesOf(payload)).toEqual(['student']);
  });

  it('a token without realm_access has no role', () => {
    expect(rolesOf({ sub: 'u1' })).toEqual([]);
    expect(rolesOf({ realm_access: { roles: 'teacher' } })).toEqual([]);
  });

  it('user = sub, name (else preferred_username) and roles; no sub or not a JWT = no user', () => {
    expect(
      userOf(fakeJwt({ sub: 'u-1', name: 'Alice Učitelová', realm_access: { roles: ['teacher', 'student'] } })),
    ).toEqual({ id: 'u-1', name: 'Alice Učitelová', roles: ['student', 'teacher'] });
    expect(userOf(fakeJwt({ sub: 'u-2', preferred_username: 'bart' }))?.name).toBe('bart');
    expect(userOf(fakeJwt({ name: 'x' }))).toBeUndefined();
    expect(userOf('opaque-token')).toBeUndefined();
  });
});
