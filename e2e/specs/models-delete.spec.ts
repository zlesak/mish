// Deleting a model (MOD-010, #82, M2-7 Done): the dialog lists where the model is used, the server refuses to delete
// a used model with 409 MODEL_IN_USE and the dialog names the chapters, and an unused one is deleted for real. A real
// chapter (chapters module, M2-5) uses the model; the usage projection learns it from ChapterModelsChanged (R27).
import { expect, test, type APIRequestContext } from '@playwright/test';
import { apiAs, createChapterViaApi, createModelViaApi, deleteChapterViaApi } from '../lib/api';
import { useSession } from '../lib/session';
import { texts } from '../lib/texts';

/** Waits until the usage projection lists exactly `expected` chapters for the model (eventual, AS-05). */
async function usageCount(api: APIRequestContext, modelId: string, expected: number) {
  await expect
    .poll(
      async () =>
        ((await (await api.get(`/api/models/${modelId}/usage`)).json()) as { chapters: unknown[] }).chapters.length,
      {
        timeout: 30_000,
      },
    )
    .toBe(expected);
}

test(
  'delete: a model used by a chapter is refused with its chapters named; once unused it is deleted',
  { tag: ['@models', '@stack'] },
  async ({ page, context }) => {
    test.setTimeout(150_000);
    const api = await apiAs('alice');
    const suffix = Date.now().toString(36);
    const name = `Koule ke smazání ${suffix}`;
    const chapterName = `Kapitola s koulí ${suffix}`;
    const modelId = await createModelViaApi(api, { name, publish: false });
    const chapter = await createChapterViaApi(api, { name: chapterName, modelId });
    await usageCount(api, modelId, 1);

    await useSession(context, 'alice');
    await page.goto(`/models/${modelId}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
    await expect(page.getByRole('link', { name: chapterName })).toBeVisible();

    await page.getByRole('button', { name: texts.models.detail.delete, exact: true }).click();
    const dialog = page.getByRole('alertdialog', { name: texts.models.detail.deleteDialog.title });
    await expect(dialog.getByText(chapterName).first()).toBeVisible();
    const refused = page.waitForResponse(
      (r) => r.request().method() === 'DELETE' && r.url().includes(`/api/models/${modelId}`),
    );
    await dialog.getByRole('button', { name: texts.models.detail.deleteDialog.confirm }).click();
    expect((await refused).status()).toBe(409);
    const refusal = dialog.getByRole('alert');
    await expect(refusal).toContainText('1 kapitola');
    await expect(refusal.getByRole('listitem')).toHaveText([chapterName]);
    await dialog.getByRole('button', { name: texts.models.common.cancel }).click();

    // The chapter goes away: the model is unused and is deleted for real.
    await deleteChapterViaApi(api, chapter);
    await usageCount(api, modelId, 0);
    await page.reload();
    await expect(page.getByText(texts.models.detail.usage.none)).toBeVisible();
    await page.getByRole('button', { name: texts.models.detail.delete, exact: true }).click();
    await page
      .getByRole('alertdialog', { name: texts.models.detail.deleteDialog.title })
      .getByRole('button', { name: texts.models.detail.deleteDialog.confirm })
      .click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.models.page.title);
    // The remote's toast appears in the region the shell renders (one toast queue, @mish/ui/toast as MF singleton).
    await expect(page.getByRole('region', { name: texts.shell.toast.region })).toContainText(
      texts.models.detail.deleted.replace('{name}', name),
    );
    await page.goto(`/models/${modelId}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.shell.notFound.title);
    await api.dispose();
  },
);
