// Deleting a model (MOD-010, #82, M2-7 Done): the dialog lists where the model is used, the server refuses to delete
// a used model with 409 MODEL_IN_USE and the dialog names the chapters, and an unused one is deleted for real. A real
// chapter (chapters module, M2-5) uses the model; the usage projection learns it from ChapterModelsChanged (R27).
import { expect, test, type APIRequestContext } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { apiAs, createChapterViaApi, createModelViaApi, deleteChapterViaApi } from '../lib/api';
import { deleteQuiz } from '../lib/quiz-results';
import { useSession } from '../lib/session';
import { texts } from '../lib/texts';
import { areaIdIn, type TextureWithAreas } from '../lib/areas';

/** Waits until the usage projection lists exactly `expected` quizzes for the model (eventual, AS-05). */
async function quizUsageCount(api: APIRequestContext, modelId: string, expected: number) {
  await expect
    .poll(
      async () =>
        ((await (await api.get(`/api/models/${modelId}/usage`)).json()) as { quizzes: unknown[] }).quizzes.length,
      { timeout: 30_000 },
    )
    .toBe(expected);
}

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
    const dialog = page.getByRole('alertdialog', {
      name: texts.models.detail.deleteDialog.title.replace('{name}', name),
    });
    await expect(dialog.getByText(chapterName).first()).toBeVisible();
    const refused = page.waitForResponse(
      (r) => r.request().method() === 'DELETE' && r.url().includes(`/api/models/${modelId}`),
    );
    await dialog.getByRole('button', { name: texts.models.detail.deleteDialog.confirm }).click();
    expect((await refused).status()).toBe(409);
    const refusal = dialog.getByRole('alert');
    await expect(refusal).toContainText('1 kapitola');
    await expect(refusal.getByRole('listitem')).toHaveText([chapterName]);
    await dialog.getByRole('button', { name: texts.common.delete.keep }).click();

    // The chapter goes away: the model is unused and is deleted for real.
    await deleteChapterViaApi(api, chapter);
    await usageCount(api, modelId, 0);
    await page.reload();
    await expect(page.getByText(texts.models.detail.usage.none)).toBeVisible();
    await page.getByRole('button', { name: texts.models.detail.delete, exact: true }).click();
    await page
      .getByRole('alertdialog', { name: texts.models.detail.deleteDialog.title.replace('{name}', name) })
      .getByRole('button', { name: texts.models.detail.deleteDialog.confirm })
      .click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.models.page.title);
    // The remote's toast appears in the region the shell renders (one toast queue, @mish/ui/toast as MF singleton).
    await expect(page.getByRole('region', { name: texts.shell.toast.region })).toContainText(
      texts.models.detail.deleted.replace('{name}', name),
    );
    await page.goto(`/models/${modelId}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.common.unavailable.title);
    await api.dispose();
  },
);

test(
  'M3-10 (#46): a model used by a quiz lists it, the unpublish dialog and the refusal name it, and the model goes once the quiz is gone',
  { tag: ['@models', '@quizzes', '@stack'] },
  async ({ page, context }) => {
    test.setTimeout(180_000);
    const api = await apiAs('alice');
    const suffix = Date.now().toString(36);
    const name = `Koule s kvízem ${suffix}`;
    const quizName = `Kvíz na kouli ${suffix}`;
    const modelId = await createModelViaApi(api, { name, publish: true });
    let quizId: string | undefined;
    try {
      // A question that marks an area of the model's areas texture (R43): the quiz uses the model.
      const model = (await (await api.get(`/api/models/${modelId}`)).json()) as { otherTextures: TextureWithAreas[] };
      const created = await api.post('/api/quizzes', {
        headers: { 'Idempotency-Key': randomUUID() },
        data: {
          name: quizName,
          description: 'Kvíz používá model.',
          chapterId: null,
          timeLimit: 0,
          maxAttempts: null,
          showCorrectAnswers: false,
          questions: [
            {
              type: 'TEXTURE_CLICK',
              questionText: 'Označte oblast',
              points: 1,
              modelId,
              textureId: model.otherTextures[0]!.id!,
              key: { type: 'TEXTURE_CLICK', areaId: areaIdIn(model.otherTextures[0], '#ff0000') },
            },
          ],
        },
      });
      expect(created.status(), await created.text()).toBe(201);
      quizId = ((await created.json()) as { id: string }).id;
      await quizUsageCount(api, modelId, 1);

      await useSession(context, 'alice');
      await page.goto(`/models/${modelId}`);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
      await expect(page.getByRole('link', { name: quizName })).toHaveAttribute('href', `/quizzes/${quizId}`);

      // Unpublishing names the quiz whose model question stops working; cancelled, nothing changes.
      await page.getByRole('button', { name: texts.models.detail.unpublish, exact: true }).click();
      const unpublish = page.getByRole('alertdialog', { name: texts.models.detail.unpublishDialog.title });
      await expect(unpublish.getByText(quizName)).toBeVisible();
      await unpublish.getByRole('button', { name: texts.models.common.cancel, exact: true }).click();

      // Deleting a model used by a quiz is refused with 409 MODEL_IN_USE, the quiz named (MOD-010).
      await page.getByRole('button', { name: texts.models.detail.delete, exact: true }).click();
      const dialog = page.getByRole('alertdialog', {
        name: texts.models.detail.deleteDialog.title.replace('{name}', name),
      });
      await expect(dialog.getByText(quizName).first()).toBeVisible();
      const refused = page.waitForResponse(
        (r) => r.request().method() === 'DELETE' && r.url().includes(`/api/models/${modelId}`),
      );
      await dialog.getByRole('button', { name: texts.models.detail.deleteDialog.confirm }).click();
      expect((await refused).status()).toBe(409);
      await expect(dialog.getByRole('alert').getByRole('listitem').filter({ hasText: quizName })).toHaveCount(1);
      await dialog.getByRole('button', { name: texts.common.delete.keep }).click();

      // Once the quiz is gone the usage is empty and the model is deleted for real.
      await deleteQuiz(api, quizId);
      quizId = undefined;
      await quizUsageCount(api, modelId, 0);
      await page.reload();
      await expect(page.getByText(texts.models.detail.usage.none)).toBeVisible();
      await page.getByRole('button', { name: texts.models.detail.delete, exact: true }).click();
      await page
        .getByRole('alertdialog', { name: texts.models.detail.deleteDialog.title.replace('{name}', name) })
        .getByRole('button', { name: texts.models.detail.deleteDialog.confirm })
        .click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.models.page.title);
    } finally {
      if (quizId) await deleteQuiz(api, quizId);
      await api.dispose();
    }
  },
);
