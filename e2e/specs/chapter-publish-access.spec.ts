// Publishing a chapter for one group (#248, CRS-023) on the compose stack: alice publishes her draft through the
// editor's dialog, choosing only her group with bart; bart reads it, erik (in no group) gets 404, and the chapter has
// no grant "all signed-in" at any point the API can show.
import { expect, test } from '@playwright/test';
import { apiAs, createChapterViaApi, deleteChapterViaApi } from '../lib/api';
import { seedGroup, signInViaApi, studentId } from '../lib/groups';
import { readSeed } from '../lib/seed';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';

const t = (key: string, values: Record<string, string> = {}) =>
  Object.entries(values).reduce((s, [k, v]) => s.replace(`{${k}}`, v), catalogText(key));

let chapter: { id: string; version: number } | undefined;
let groupId: string | undefined;
const run = `${process.pid}-${Date.now()}`;
const groupName = `Publikace (e2e) ${run}`;

test.beforeAll(async () => {
  const { model } = readSeed();
  if (!model) throw new Error('no seeded model: run the warm-up project first (lib/seed.ts)');
  const [alice, bart, erik] = await Promise.all([apiAs('alice'), apiAs('bart'), apiAs('erik')]);
  try {
    await signInViaApi(bart);
    await signInViaApi(erik);
    groupId = (await seedGroup(alice, groupName, [await studentId(alice, 'bart')])).id;
    chapter = await createChapterViaApi(alice, { name: `Jen pro skupinu (e2e) ${run}`, modelId: model });
  } finally {
    await Promise.all([alice.dispose(), bart.dispose(), erik.dispose()]);
  }
});
test.afterAll(async () => {
  const alice = await apiAs('alice');
  try {
    if (chapter) {
      const now = (await (await alice.get(`/api/chapters/${chapter.id}`)).json()) as { version: number };
      await deleteChapterViaApi(alice, { id: chapter.id, version: now.version });
    }
    if (groupId) await alice.delete(`/api/groups/${groupId}`);
  } finally {
    await alice.dispose();
  }
});

test(
  '#248: alice publishes her draft only for her group – bart reads it, erik does not',
  {
    tag: ['@chapters', '@stack'],
  },
  async ({ page, context }) => {
    await useSession(context, 'alice');
    await page.goto(`/chapters/${chapter!.id}/edit`);
    await expect(page.locator('[data-editor-ready="true"]')).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: catalogText('chapters:editor.actions.publish'), exact: true }).click();
    const dialog = page.getByRole('dialog', { name: catalogText('chapters:editor.publishDialog.titlePlain') });
    await expect(dialog.getByText(catalogText('access:publish.quizzes'))).toBeVisible();
    await dialog.getByRole('button', { name: new RegExp(catalogText('access:publish.audience')) }).click();
    await page.getByRole('option', { name: catalogText('access:publish.audiences.selected') }).click();
    await dialog.getByRole('button', { name: catalogText('access:publish.addGroup') }).click();
    const picker = page.getByRole('dialog', { name: catalogText('access:groupPicker.title') });
    await picker.getByRole('searchbox').fill(groupName.slice(0, 20));
    await picker.getByRole('button', { name: groupName }).click();
    await picker.getByRole('button', { name: catalogText('access:picker.pick') }).click();
    await expect(dialog.getByText(t('access:target.group', { name: groupName }), { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: catalogText('chapters:editor.publishDialog.confirmPlain') }).click();
    await expect(page).toHaveURL(new RegExp(`/chapters/${chapter!.id}(\\?subchapter=[^/]*)?$`), { timeout: 30_000 });

    const [alice, bart, erik] = await Promise.all([apiAs('alice'), apiAs('bart'), apiAs('erik')]);
    try {
      const grants = (await (await alice.get(`/api/chapters/${chapter!.id}/access-grants`)).json()) as {
        target: { type: string; groupId?: string };
      }[];
      expect(grants.map((g) => g.target)).toEqual([{ type: 'group', groupId }]);
      expect((await bart.get(`/api/chapters/${chapter!.id}`)).status()).toBe(200);
      expect((await erik.get(`/api/chapters/${chapter!.id}`)).status()).toBe(404);
    } finally {
      await Promise.all([alice.dispose(), bart.dispose(), erik.dispose()]);
    }
  },
);
