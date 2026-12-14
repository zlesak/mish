// Replacing the files of a model a quiz uses (V11-9, #42, ADR 0007 R63/R64): the form shows the impact dialog before
// saving (MOD-019), "Uložit i tak" saves, and bart's result over the old version still shows its scene because the old
// tree stays and his snapshot may download it (MOD-020, FILE-028); erik, without an attempt, gets 404 for the old file.
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { apiAs, createModelViaApi, deleteQuizViaApi } from '../lib/api';
import { expectFilesClean, fileInput, removeStoredFiles, renamedAreasModelFiles } from '../lib/models';
import { AREA_COLORS, CORRECT_AREA } from '../lib/quiz-player-fixture';
import { modelRendered } from '../lib/scene';
import { useSession } from '../lib/session';
import { texts } from '../lib/texts';
import { areaIdIn, type TextureWithAreas } from '../lib/areas';

async function ok<T>(response: Awaited<ReturnType<APIRequestContext['get']>>, what: string): Promise<T> {
  if (!response.ok()) throw new Error(`${what}: ${response.status()} ${await response.text()}`);
  return (await response.json()) as T;
}

interface ModelDetail {
  version: number;
  viewerFileId: string | null;
  model: { id: string };
  otherTextures: ({ id: string; textureFileId: string } & TextureWithAreas)[];
}

test(
  'impact: replacing a model a quiz uses asks first, saves, and bart’s result keeps its scene',
  { tag: ['@models', '@stack'] },
  async ({ page, context }) => {
    test.setTimeout(240_000);
    const alice = await apiAs('alice');
    const bart = await apiAs('bart');
    const erik = await apiAs('erik');
    const suffix = randomUUID().slice(0, 8);
    const modelName = `Koule s dopadem ${suffix}`;
    const modelId = await createModelViaApi(alice, { name: modelName, publish: true });
    const before = await ok<ModelDetail>(await alice.get(`/api/models/${modelId}`), 'model');
    const texture = before.otherTextures[0]!;
    const oldViewer = before.viewerFileId ?? before.model.id;

    const quizName = `Kvíz nad koulí ${suffix}`;
    const created = await ok<{ id: string; version: number }>(
      await alice.post('/api/quizzes', {
        headers: { 'Idempotency-Key': randomUUID() },
        data: {
          name: quizName,
          description: 'Kvíz pro e2e dopadů úpravy modelu (V11-9).',
          chapterId: null,
          timeLimit: 0,
          maxAttempts: null,
          showCorrectAnswers: false,
          questions: [
            {
              type: 'TEXTURE_CLICK',
              questionText: 'Označte na modelu severní pól.',
              points: 1,
              modelId,
              textureId: texture.id,
              key: { type: 'TEXTURE_CLICK', areaId: areaIdIn(texture, AREA_COLORS[CORRECT_AREA]) },
            },
          ],
        },
      }),
      'create quiz',
    );
    await ok(
      await alice.post(`/api/quizzes/${created.id}/publish`, { data: { version: created.version } }),
      'publish quiz',
    );
    try {
      // The usage projection learns about the quiz (QuizModelsChanged), so the replacement keeps the old tree.
      await expect
        .poll(
          async () =>
            ((await (await alice.get(`/api/models/${modelId}/usage`)).json()) as { quizzes: unknown[] }).quizzes.length,
          { timeout: 30_000 },
        )
        .toBe(1);
      // bart takes the quiz and submits: his result's snapshot names the old files.
      const attempt = await ok<{ attemptId: string }>(
        await bart.post('/api/attempts', { data: { quizId: created.id } }),
        'start attempt',
      );
      const result = await ok<{ id: string }>(
        await bart.post(`/api/attempts/${attempt.attemptId}/submit`, {
          headers: { 'Idempotency-Key': randomUUID() },
          data: { answers: [] },
        }),
        'submit attempt',
      );

      // alice replaces all files in the form: the impact dialog names the quiz and question 1 (MOD-019).
      await useSession(context, 'alice');
      await page.goto(`/models/${modelId}/upravit`);
      await expect(page.getByRole('heading', { level: 1 })).toContainText(modelName);
      // #244: stored files stay unless removed; this flow replaces the whole set.
      await removeStoredFiles(page);
      // MOD-030: the same files would pair one to one and lose nothing; a renamed areas texture is a new texture.
      const files = renamedAreasModelFiles();
      await fileInput(page).setInputFiles(files);
      await expectFilesClean(
        page,
        files.map((f) => f.name),
      );
      await page.getByRole('button', { name: texts.models.form.save, exact: true }).click();
      const dialog = page.getByRole('alertdialog', { name: texts.models.form.impact.title });
      await expect(dialog).toBeVisible({ timeout: 30_000 });
      await expect(dialog.getByRole('link', { name: new RegExp(quizName) })).toHaveAttribute(
        'href',
        `/quizzes/${created.id}/upravit`,
      );
      await expect(dialog).toContainText(texts.models.form.impact.textureIds);
      // The dialog has no serious or critical axe violation, light and dark (DEVCR-V11-9 NIT-4).
      // Reduced motion makes the colour transitions of the theme switch instant (global.css): axe read the dialog
      // mid-transition and reported a false dark-mode contrast in 2 of 3 runs (V11-11 exit run).
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
        const axe = await new AxeBuilder({ page })
          .include('[role="alertdialog"]')
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
          .analyze();
        expect(
          axe.violations
            .filter((v) => v.impact === 'serious' || v.impact === 'critical')
            .map((v) => `${scheme} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
        ).toEqual([]);
      }
      await page.emulateMedia({ colorScheme: 'light' });
      await dialog.getByRole('button', { name: texts.models.form.impact.save }).click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(modelName, { timeout: 90_000 });
      await expect
        .poll(async () => (await ok<ModelDetail>(await alice.get(`/api/models/${modelId}`), 'model')).model.id, {
          timeout: 90_000,
        })
        .not.toBe(before.model.id);

      // FILE-028: the old files for bart's snapshot, never for erik.
      expect((await bart.get(`/api/models/${modelId}/files/${oldViewer}`)).status()).toBe(200);
      expect((await bart.get(`/api/models/${modelId}/files/${texture.textureFileId}`)).status()).toBe(200);
      expect((await erik.get(`/api/models/${modelId}/files/${oldViewer}`)).status()).toBe(404);

      // bart's result page still renders the model of the old version.
      await context.clearCookies();
      await useSession(context, 'bart');
      const fileResponses: number[] = [];
      page.on('response', (r) => {
        if (r.url().includes(`/api/models/${modelId}/files/`)) fileResponses.push(r.status());
      });
      await page.goto(`/quizzes/vysledky/${result.id}`);
      await page.getByRole('button', { name: /^Otázka 1, / }).click();
      await modelRendered(page);
      expect(fileResponses.length).toBeGreaterThan(0);
      expect(fileResponses.every((s) => s === 200)).toBe(true);
    } finally {
      await deleteQuizViaApi(alice, created.id);
      await Promise.all([alice.dispose(), bart.dispose(), erik.dispose()]);
    }
  },
);
