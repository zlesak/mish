// Groups and chapter access through a group on a deployed stack (V11-7, ADR 0007 R60–R62, DoD #120 in the cut),
// API-level as each persona: alice creates a group with bart (found by searchStudents), grants a chapter only to it;
// bart reads it, erik (in no group) gets 404 in the detail and does not find it in the list; alice issues a join code,
// erik joins with it as typed (lower case, hyphen) and reads the chapter; bart removed from the group → 404 at once.
// The UI of groups comes with V11-8 (features/skupiny.feature).
import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { apiAs } from '../lib/api';
import { grantOnlyToGroup, issueJoinCode, seedGroup, signInViaApi, studentId } from '../lib/groups';
import { readSeed } from '../lib/seed';

test.describe('groups through the API on the stack (V11-7)', { tag: ['@groups', '@stack'] }, () => {
  let alice: APIRequestContext;
  let bart: APIRequestContext;
  let erik: APIRequestContext;
  const cleanup: (() => Promise<unknown>)[] = [];

  test.beforeAll(async () => {
    [alice, bart, erik] = await Promise.all([apiAs('alice'), apiAs('bart'), apiAs('erik')]);
    await Promise.all([signInViaApi(bart), signInViaApi(erik)]);
  });
  test.afterAll(async () => {
    for (const step of cleanup.reverse()) await step().catch(() => undefined);
    await Promise.all([alice?.dispose(), bart?.dispose(), erik?.dispose()]);
  });

  test('CRS-016/017: skupina vidí kapitolu, jiný student ne; zápis kódem; odebraný člen ztratí přístup', async () => {
    const modelId = readSeed().model;
    expect(modelId, 'the warm-up seeded a model').toBeTruthy();
    const bartId = await studentId(alice, 'bart');
    const erikId = await studentId(alice, 'erik');
    const group = await seedGroup(alice, `Skupina ${randomUUID().slice(0, 8)} (e2e)`, [bartId]);
    cleanup.push(() => alice.delete(`/api/groups/${group.id}`));
    expect(group.memberIds).toEqual([bartId]);

    const created = await alice.post('/api/chapters', {
      data: {
        name: `Kapitola pro skupinu ${randomUUID().slice(0, 8)} (e2e)`,
        description: null,
        content: { blocks: [{ id: 'p1', type: 'paragraph', data: { text: 'Jen pro skupinu.' } }] },
        mainModelId: modelId,
        subchapterModels: [],
      },
    });
    expect(created.status(), await created.text()).toBe(201);
    const chapter = (await created.json()) as { id: string; name: string; version: number };
    cleanup.push(async () => {
      const current = (await (await alice.get(`/api/chapters/${chapter.id}`)).json()) as { version: number };
      return alice.delete(`/api/chapters/${chapter.id}?version=${current.version}`);
    });
    expect(
      (
        await alice.post(`/api/chapters/${chapter.id}/publish`, {
          data: { version: chapter.version, access: { audience: 'all-authenticated' } },
        })
      ).status(),
    ).toBe(200);
    await grantOnlyToGroup(alice, chapter.id, group.id);

    const listed = async (api: APIRequestContext) =>
      (
        (await (await api.get(`/api/chapters?size=100&name=${encodeURIComponent('Kapitola pro skupinu')}`)).json()) as {
          elements: { id: string }[];
        }
      ).elements.some((c) => c.id === chapter.id);

    // bart ∈ G reads it; erik ∉ G: 404 (D7) and not in the list.
    expect((await bart.get(`/api/chapters/${chapter.id}`)).status()).toBe(200);
    expect(await listed(bart)).toBe(true);
    expect((await erik.get(`/api/chapters/${chapter.id}`)).status()).toBe(404);
    expect(await listed(erik)).toBe(false);

    // A code issued by alice, typed by erik in lower case with a hyphen → member → reads it.
    const code = await issueJoinCode(alice, group.id);
    const typed = `${code.slice(0, 4).toLowerCase()}-${code.slice(4).toLowerCase()}`;
    const joined = await erik.post('/api/groups/join', { data: { code: typed } });
    expect(joined.status(), await joined.text()).toBe(200);
    // What the group opened and whose it is (CRS-047), nothing about its members or code.
    expect(await joined.json()).toEqual({
      groupId: group.id,
      name: group.name,
      ownerName: expect.any(String),
      chapters: [{ id: chapter.id, name: chapter.name }],
      courses: [],
    });
    expect((await erik.get(`/api/chapters/${chapter.id}`)).status()).toBe(200);
    expect(await listed(erik)).toBe(true);
    const detail = (await (await alice.get(`/api/groups/${group.id}`)).json()) as {
      memberIds: string[];
      joinCode: unknown;
    };
    expect([...detail.memberIds].sort()).toEqual([bartId, erikId].sort());
    expect(JSON.stringify(detail)).not.toContain(code);

    // bart removed → 404 at the next request (CRS-016); a wrong code is the same 422 for everyone (CRS-017).
    expect((await alice.delete(`/api/groups/${group.id}/members/${bartId}`)).status()).toBe(204);
    expect((await bart.get(`/api/chapters/${chapter.id}`)).status()).toBe(404);
    const wrong = await bart.post('/api/groups/join', { data: { code: 'ZZZZZZZZ' } });
    expect([wrong.status(), ((await wrong.json()) as { code: string }).code]).toEqual([422, 'JOIN_CODE_INVALID']);

    // Students do not see groups at all; another teacher does not see alice's group (CRS-019, Q14 B).
    expect((await erik.get(`/api/groups/${group.id}`)).status()).toBe(403);
    const dana = await apiAs('dana');
    try {
      expect((await dana.get(`/api/groups/${group.id}`)).status()).toBe(404);
    } finally {
      await dana.dispose();
    }
  });
});
