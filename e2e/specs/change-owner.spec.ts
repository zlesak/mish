// #113 UI (M2-13): the administrator hands a chapter and a model to another teacher. carol (admin) changes the owner of
// alice's chapter to dana; dana can edit it, alice cannot (API 403; the model's detail has no "Upravit model" for her),
// and the change is audited (owner-changed, read from the app's log where the stack's Docker is reachable).
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { apiAs, createChapterViaApi, createModelViaApi, deleteChapterViaApi } from '../lib/api';
import { settle } from '../lib/routes';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';

/** dana must be a known user (R32: a teacher who signed in at least once): any request of hers records her. */
async function makeKnown(user: 'alice' | 'dana'): Promise<void> {
  const api = await apiAs(user);
  try {
    expect((await api.get('/api/chapters?size=1')).ok()).toBe(true);
  } finally {
    await api.dispose();
  }
}

async function chapterVersion(api: APIRequestContext, id: string): Promise<number> {
  return ((await (await api.get(`/api/chapters/${id}`)).json()) as { version: number }).version;
}

async function modelVersion(api: APIRequestContext, id: string): Promise<number> {
  return ((await (await api.get(`/api/models/${id}`)).json()) as { version: number }).version;
}

async function pickTeacher(
  page: import('@playwright/test').Page,
  titleName: string,
  text: string,
  kind: 'chapters' | 'models',
) {
  await page.getByRole('button', { name: catalogText(`${kind}:owner.button`) }).click();
  const picker = page.getByRole('dialog', { name: new RegExp(titleName) });
  await expect(picker).toBeVisible();
  await picker.getByRole('searchbox').fill('Dana');
  await picker.getByRole('button', { name: new RegExp(text) }).click();
  await picker.getByRole('button', { name: catalogText(`${kind}:owner.pick`) }).click();
  await page
    .getByRole('alertdialog', { name: catalogText(`${kind}:owner.confirm.title`) })
    .getByRole('button', { name: catalogText(`${kind}:owner.confirm.button`) })
    .click();
}

test(
  "carol changes the owner of alice's chapter to dana: dana edits it, alice no longer can, owner-changed is audited",
  { tag: ['@owner', '@stack'] },
  async ({ page, context }) => {
    test.setTimeout(180_000);
    await makeKnown('dana');
    await makeKnown('alice');
    const alice = await apiAs('alice');
    const dana = await apiAs('dana');
    const carol = await apiAs('carol');
    const created: { chapter?: string; model?: string } = {};
    try {
      const modelId = await createModelViaApi(alice, { name: `Model pro předání ${Date.now()}`, publish: true });
      const name = `Kapitola k předání ${randomUUID().slice(0, 8)}`;
      created.model = modelId;
      const chapter = await createChapterViaApi(alice, { name, modelId });
      created.chapter = chapter.id;

      await useSession(context, 'carol');
      await page.goto(`/chapters/${chapter.id}`);
      await settle(page);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
      await pickTeacher(page, name, 'Dana', 'chapters');
      await expect(page.getByRole('alertdialog')).toHaveCount(0);

      const body = (version: number) => ({
        name,
        content: { blocks: [{ id: 'odstavec1', type: 'paragraph', data: { text: 'Upravila Dana.' } }] },
        mainModelId: modelId,
        version,
      });
      const version = await chapterVersion(carol, chapter.id);
      const refused = await alice.put(`/api/chapters/${chapter.id}`, { data: body(version) });
      expect(refused.status(), 'the previous owner may no longer edit').toBe(403);
      const edited = await dana.put(`/api/chapters/${chapter.id}`, { data: body(version) });
      expect(edited.status(), 'the new owner edits').toBe(200);
      // The previous owner still reads it (R35).
      expect((await alice.get(`/api/chapters/${chapter.id}`)).ok()).toBe(true);

      const project = process.env['COMPOSE_PROJECT_NAME'] ?? 'mishv1-e2e';
      try {
        const logs = execFileSync('docker', ['logs', `${project}-app-1`], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          maxBuffer: 256 * 1024 * 1024,
        });
        const record = logs
          .split('\n')
          .filter((line) => line.startsWith('{'))
          .map((line) => JSON.parse(line) as Record<string, unknown>)
          .find((line) => line['event.action'] === 'owner-changed' && line['mish.entity.id'] === chapter.id);
        expect(record, `owner-changed audit record for ${chapter.id}`).toBeTruthy();
        expect(record?.['event.outcome']).toBe('success');
      } catch (error) {
        if ((error as Error).message.includes('owner-changed')) throw error;
        const why = `audit: not verified here (no Docker access: docker logs ${project}-app-1 failed)`;
        test.info().annotations.push({ type: 'audit', description: why });
        console.warn(`[e2e][owner] ${why}`);
      }
    } finally {
      // The test's own content goes away (an admin may delete anyone's): the listings of other specs stay as they were.
      if (created.chapter)
        await deleteChapterViaApi(carol, {
          id: created.chapter,
          version: await chapterVersion(carol, created.chapter),
        });
      if (created.model)
        await carol.delete(`/api/models/${created.model}?version=${await modelVersion(carol, created.model)}`);
      await Promise.all([alice.dispose(), dana.dispose(), carol.dispose()]);
    }
  },
);

test(
  'the same for a model: after the change dana has "Upravit model" and alice has not',
  { tag: ['@owner', '@stack'] },
  async ({ browser, baseURL }) => {
    test.setTimeout(180_000);
    await makeKnown('dana');
    const alice = await apiAs('alice');
    const created: string[] = [];
    try {
      const name = `Model k předání ${randomUUID().slice(0, 8)}`;
      const modelId = await createModelViaApi(alice, { name, publish: true });
      created.push(modelId);
      const as = async (user: 'carol' | 'alice' | 'dana') => {
        const context = await browser.newContext({ baseURL: baseURL!, ignoreHTTPSErrors: true, locale: 'cs-CZ' });
        await useSession(context, user);
        const page = await context.newPage();
        await page.goto(`/models/${modelId}`);
        await settle(page);
        return { page, context };
      };
      const carol = await as('carol');
      await pickTeacher(carol.page, name, 'Dana', 'models');
      await expect(carol.page.getByRole('alertdialog')).toHaveCount(0);
      await carol.context.close();

      const editLink = catalogText('models:detail.edit');
      const danaView = await as('dana');
      await expect(danaView.page.getByRole('link', { name: editLink })).toBeVisible();
      await expect(danaView.page.getByRole('button', { name: catalogText('models:owner.button') })).toHaveCount(0);
      await danaView.context.close();
      const aliceView = await as('alice');
      await expect(aliceView.page.getByRole('heading', { level: 1 })).toHaveText(name);
      await expect(aliceView.page.getByRole('link', { name: editLink })).toHaveCount(0);
      await aliceView.context.close();
    } finally {
      const carol = await apiAs('carol');
      for (const id of created)
        await carol.delete(`/api/models/${id}?version=${await modelVersion(carol, id)}`).catch(() => undefined);
      await Promise.all([carol.dispose(), alice.dispose()]);
    }
  },
);
