// Groups on the e2e stack (V11-7, ADR 0007 R60–R62): the `seed:group` fixture and the API steps the group specs share.
// The fixture is alice's manual group „Skupina (e2e)“ with bart as its member; erik (the second student, R68) is in no
// group and joins by code where a test needs it. `groupSeeder` is registered in lib/seeding.ts (seed kind `group`,
// listing /api/groups, V11-8); the staging seed has its own group „1. ročník (ukázka)“ (scripts/seed, V11-11). Plain
// API calls, no Playwright UI.
import type { APIRequestContext } from '@playwright/test';

export const SEED_GROUP_NAME = 'Skupina (e2e)';
export const SEED_GROUP_MEMBERS = ['bart'] as const;

interface Group {
  id: string;
  name: string;
  memberIds?: string[];
}

async function ok<T>(response: Awaited<ReturnType<APIRequestContext['get']>>, what: string): Promise<T> {
  if (!response.ok()) throw new Error(`${what}: ${response.status()} ${await response.text()}`);
  return (response.status() === 204 ? undefined : await response.json()) as T;
}

/**
 * The id (`sub`) of a student by login, found as a teacher finds them (searchStudents, R61). The student must be known:
 * signed in at least once (any request of theirs, e.g. `signInViaApi`).
 */
export async function studentId(teacher: APIRequestContext, login: string): Promise<string> {
  const found = await ok<{ id: string; login: string | null }[]>(
    await teacher.get(`/api/users/students?q=${encodeURIComponent(login)}`),
    `search student ${login}`,
  );
  const hit = found.find((s) => s.login === login);
  if (!hit) throw new Error(`student ${login} not found (has the user signed in once?)`);
  return hit.id;
}

/** Any authenticated request records its caller as a known user (R32), which a group member must be. */
export async function signInViaApi(api: APIRequestContext): Promise<void> {
  await ok(await api.get('/api/chapters?size=1'), 'sign-in request');
}

/** A manual group of the caller (`api` = a teacher) with the given members (known users: signed in at least once). */
export async function seedGroup(
  api: APIRequestContext,
  name: string,
  memberIds: readonly string[] = [],
): Promise<Group> {
  const group = await ok<Group>(await api.post('/api/groups', { data: { name } }), `create group ${name}`);
  if (memberIds.length === 0) return group;
  return ok<Group>(
    await api.post(`/api/groups/${group.id}/members`, { data: { userIds: [...memberIds] } }),
    `add members to ${name}`,
  );
}

/** A join code of the group, valid for `hours` from now; the only response that carries the code (R62). */
export async function issueJoinCode(api: APIRequestContext, groupId: string, hours = 24): Promise<string> {
  const validTo = new Date(Date.now() + hours * 3600_000).toISOString();
  const issued = await ok<{ code: string }>(
    await api.post(`/api/groups/${groupId}/join-code`, { data: { validTo } }),
    'issue join code',
  );
  return issued.code;
}

/** Leaves only a grant to `groupId` on the chapter (removes the automatic "all signed-in users" of publishing). */
export async function grantOnlyToGroup(api: APIRequestContext, chapterId: string, groupId: string): Promise<void> {
  const grants = await ok<{ id: string }[]>(await api.get(`/api/chapters/${chapterId}/access-grants`), 'grants');
  for (const g of grants) await ok(await api.delete(`/api/chapters/${chapterId}/access-grants/${g.id}`), 'drop grant');
  await ok(
    await api.post(`/api/chapters/${chapterId}/access-grants`, { data: { target: { type: 'group', groupId } } }),
    'grant to group',
  );
}

/**
 * The `seed:group` seeder (shape of lib/seeding.ts `Seeder`, registered there): alice's group with bart.
 * `create` takes the members' ids (the realm generates them): the warm-up signs bart in once and finds him with
 * `studentId`.
 */
export const groupSeeder = {
  user: 'alice' as const,
  listing: '/api/groups' as const,
  name: SEED_GROUP_NAME,
  exists: async (api: APIRequestContext, id: string): Promise<boolean> => {
    const response = await api.get(`/api/groups/${encodeURIComponent(id)}`);
    if (!response.ok()) return false;
    return ((await response.json()) as Group).name === SEED_GROUP_NAME;
  },
  create: async (api: APIRequestContext, memberSubs: readonly string[]): Promise<string> =>
    (await seedGroup(api, SEED_GROUP_NAME, memberSubs)).id,
};
