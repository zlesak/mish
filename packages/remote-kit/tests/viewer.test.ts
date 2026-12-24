import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { managesOwned, useViewer, type Viewer } from '../src/viewer';

const auth = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock('@mish/auth', () => ({ useAuth: () => auth.current }));

const signInFromPage = vi.fn(() => Promise.resolve());
function viewer(state: string, userId?: string, roles: string[] = []): Viewer {
  auth.current = {
    state: { status: state },
    user: userId ? { id: userId } : undefined,
    hasRole: (role: string) => roles.includes(role),
    signInFromPage,
  };
  return renderHook(() => useViewer()).result.current;
}

describe('useViewer', () => {
  it.each([
    ['restoring', undefined, 'restoring'],
    ['anonymous', undefined, 'anonymous'],
    ['authenticated', 'alice', 'signed-in'],
  ])('%s', (state, user, status) => {
    expect(viewer(state, user).status).toBe(status);
  });

  it('knows the roles and signs in from the page', async () => {
    expect(viewer('authenticated', 'alice', ['teacher'])).toMatchObject({ isTeacher: true, isAdmin: false });
    expect(viewer('authenticated', 'root', ['admin'])).toMatchObject({ isTeacher: false, isAdmin: true });
    await viewer('anonymous').signIn();
    expect(signInFromPage).toHaveBeenCalledWith();
  });
});

describe('managesOwned', () => {
  it.each([
    ['their own, teacher', 'alice', ['teacher'], 'alice', true],
    ['their own, no longer a teacher', 'alice', ['admin'], 'alice', false],
    ["someone else's, admin", 'alice', ['admin'], 'bob', true],
    ["someone else's, teacher", 'alice', ['teacher'], 'bob', false],
    ['without an owner, admin', 'alice', ['admin'], null, true],
    ['without an owner, teacher', 'alice', ['teacher'], undefined, false],
    ['anonymous', undefined, ['admin', 'teacher'], 'bob', false],
  ])('%s', (_, user, roles, ownerId, expected) => {
    expect(managesOwned(viewer('authenticated', user, roles), { ownerId })).toBe(expected);
  });
});
