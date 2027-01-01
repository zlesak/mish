// Steps of features/modely-verze.feature (PV-7, #231; ADR 0009 R88; MOD-031, MOD-032, CH-038). Each scenario makes
// alice's published model, a published quiz with a texture question on "Rovník" and a published chapter with an area
// link to it through the API, then replaces the areas texture and its CSV in the real form; the quiz and the chapter
// are deleted afterwards. Texts by "<namespace>:<key>" of the cs catalogs (lib/texts.ts).
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { apiAs, createModelViaApi, deleteChapterViaApi, deleteQuizViaApi } from '../lib/api';
import { areaIdIn, type TextureWithAreas } from '../lib/areas';
import { switchColorScheme } from '../lib/color-scheme';
import { expectFilesClean, fileInput, pickFiles, modelFiles, removeStoredFiles, type UploadFile } from '../lib/models';
import { settle } from '../lib/routes';
import { catalogText } from '../lib/texts';
import { waitOutUploadLimit } from '../lib/upload-limit';
import { test as base } from './prihlaseni.steps';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const LINK_TEXT = 'pás kolem koule';
/** koule-oblasti.csv: the band "Rovník" is #00ff00 between the poles. */
const ROVNIK = '#00ff00';

interface ModelDetail {
  name: string;
  otherTextures: ({ id: string } & TextureWithAreas)[];
}

interface Versions {
  modelId: string;
  modelName: string;
  quiz: { id: string; name: string };
  chapter: { id: string; name: string };
  /** The areas texture ("Oblasti") and the stable id of "Rovník" before the replacement. */
  textureId: string;
  rovnikId: string;
}

const test = base.extend<{ versions: { data?: Versions; api?: APIRequestContext } }>({
  versions: [
    // eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies by destructuring
    async ({}, use) => {
      const state: { data?: Versions; api?: APIRequestContext } = {};
      await use(state);
      if (state.api && state.data) {
        await deleteQuizViaApi(state.api, state.data.quiz.id);
        const chapter = await state.api.get(`/api/chapters/${state.data.chapter.id}`);
        if (chapter.ok())
          await deleteChapterViaApi(state.api, {
            id: state.data.chapter.id,
            version: ((await chapter.json()) as { version: number }).version,
          });
      }
      await state.api?.dispose();
    },
    { scope: 'test' },
  ],
});
export { test };

const { Given, When, Then } = createBdd(test);

async function ok<T>(response: Awaited<ReturnType<APIRequestContext['get']>>, what: string): Promise<T> {
  if (!response.ok()) throw new Error(`${what}: ${response.status()} ${await response.text()}`);
  return (await response.json()) as T;
}
const areasTexture = (model: ModelDetail) => {
  const texture = model.otherTextures.find((t) => (t.areas?.length ?? 0) > 0);
  if (!texture) throw new Error('the model has no areas texture');
  return texture;
};
const dialogOf = (page: Page) => page.getByRole('alertdialog', { name: catalogText('models:form.impact.title') });
const fill = (template: string, values: Record<string, string>) =>
  Object.entries(values).reduce((text, [key, value]) => text.replace(`{${key}}`, value), template);

Given(
  'má publikovaný model s kvízem a kapitolou, které ukazují na oblast {string}',
  async ({ versions }, area: string) => {
    const api = await apiAs('alice');
    versions.api = api;
    const run = randomUUID().slice(0, 8);
    const modelName = `Koule verze ${run}`;
    const modelId = await createModelViaApi(api, { name: modelName, publish: true });
    const texture = areasTexture(await ok<ModelDetail>(await api.get(`/api/models/${modelId}`), 'model'));
    expect(texture.areas?.find((a) => a.color === ROVNIK)?.name).toBe(area);
    const rovnikId = areaIdIn(texture, ROVNIK);

    const quizName = `Kvíz verze ${run}`;
    const quiz = await ok<{ id: string; version: number }>(
      await api.post('/api/quizzes', {
        headers: { 'Idempotency-Key': randomUUID() },
        data: {
          name: quizName,
          description: 'Kvíz pro e2e verzí modelu (PV-7).',
          chapterId: null,
          timeLimit: 0,
          maxAttempts: null,
          showCorrectAnswers: false,
          questions: [
            {
              type: 'TEXTURE_CLICK',
              questionText: `Označte na modelu oblast ${area}.`,
              points: 1,
              modelId,
              textureId: texture.id,
              key: { type: 'TEXTURE_CLICK', areaId: rovnikId },
            },
          ],
        },
      }),
      'create quiz',
    );
    await ok(await api.post(`/api/quizzes/${quiz.id}/publish`, { data: { version: quiz.version } }), 'publish quiz');

    const chapterName = `Kapitola verze ${run}`;
    const link =
      `<mark class="texture-link" data-model-id="${modelId}" data-texture-id="${texture.id}" ` +
      `data-area-id="${rovnikId}">${LINK_TEXT}</mark>`;
    const chapter = await ok<{ id: string; version: number }>(
      await api.post('/api/chapters', {
        headers: { 'Idempotency-Key': randomUUID() },
        data: {
          name: chapterName,
          mainModelId: modelId,
          content: {
            blocks: [
              { id: 'v1', type: 'header', data: { text: 'Koule', level: 1 } },
              { id: 'v2', type: 'paragraph', data: { text: `Oblast ${link} se po náhradě modelu nerozbije.` } },
            ],
          },
        },
      }),
      'create chapter',
    );
    versions.data = {
      modelId,
      modelName,
      quiz: { id: quiz.id, name: quizName },
      chapter: { id: chapter.id, name: chapterName },
      textureId: texture.id,
      rovnikId,
    };
    await ok(
      await api.post(`/api/chapters/${chapter.id}/publish`, {
        data: { version: chapter.version, access: { audience: 'all-authenticated' } },
      }),
      'publish chapter',
    );
  },
);

/**
 * The areas texture as a 128 × 128 JPEG with three flat bands (like the fixture koule-oblasti.jpg), the middle one in
 * `middle`. Drawn by the browser's encoder; `page.evaluate` runs outside the page's CSP.
 */
async function bandsJpeg(page: Page, middle: string): Promise<Buffer> {
  const bytes = await page.evaluate(async (colour) => {
    const canvas = new OffscreenCanvas(128, 128);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(0, 0, 128, 43);
    ctx.fillStyle = colour;
    ctx.fillRect(0, 43, 128, 42);
    ctx.fillStyle = '#0000ff';
    ctx.fillRect(0, 85, 128, 43);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.95 });
    return [...new Uint8Array(await blob.arrayBuffer())];
  }, middle);
  return Buffer.from(bytes);
}

/**
 * Replaces every file in the edit form with the same model whose areas texture and CSV keep their file names
 * (koule-oblasti.*): the texture pairs by its file name (MOD-029) and its areas by colour, else by name (MOD-030).
 */
async function replaceAreas(page: Page, data: Versions, middle: { color: string; name: string }) {
  await waitOutUploadLimit(page);
  await page.goto(`/models/${data.modelId}/edit`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(data.modelName);
  const texture = await bandsJpeg(page, middle.color);
  await removeStoredFiles(page);
  const csv = ['#ff0000;Severní pól', `${middle.color};${middle.name}`, '#0000ff;Jižní pól', ''].join('\n');
  const files: UploadFile[] = [
    modelFiles.obj(),
    modelFiles.mainTexture(),
    { name: 'koule-oblasti.jpg', mimeType: 'image/jpeg', buffer: texture },
    { name: 'koule-oblasti.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) },
  ];
  await pickFiles(fileInput(page), files);
  await expectFilesClean(
    page,
    files.map((f) => f.name),
  );
  await page.getByRole('button', { name: catalogText('models:form.save'), exact: true }).click();
  await expect(dialogOf(page)).toBeVisible({ timeout: 30_000 });
}

When(
  'nahradí texturu oblastí a CSV, ve kterém má oblast {string} jinou barvu',
  async ({ page, versions }, area: string) => {
    await replaceAreas(page, versions.data!, { color: '#ffff00', name: area });
  },
);
When(
  'nahradí texturu oblastí a CSV, ve kterém je místo oblasti {string} oblast {string} jiné barvy',
  async ({ page, versions }, _old: string, area: string) => {
    await replaceAreas(page, versions.data!, { color: '#ffff00', name: area });
  },
);

Then(
  'dialog dopadů ukáže oblast {string} mezi přepojenými se změnou barvy a ostatní oblasti jedním počtem',
  async ({ page }, area: string) => {
    const dialog = dialogOf(page);
    const region = dialog.getByRole('region', { name: catalogText('models:form.impact.relinked.title') });
    const changes = [
      catalogText('models:form.impact.relinked.color'),
      catalogText('models:form.impact.relinked.texture'),
    ].join(', ');
    await expect(region.getByRole('listitem')).toHaveText([
      fill(catalogText('models:form.impact.relinked.item'), { name: area, texture: 'Oblasti', changes }),
    ]);
    // NIT-3: the two poles only got the new texture file: one count line, no rows.
    await expect(region).toContainText('2 oblasti mají jen nový soubor textury');
    // Nothing breaks: no question, link or removed area.
    await expect(dialog.getByRole('link')).toHaveCount(0);
    await expect(dialog.getByRole('region', { name: catalogText('models:form.impact.removed.title') })).toHaveCount(0);
  },
);

const assignBox = (page: Page, area: string) =>
  dialogOf(page)
    .getByRole('region', { name: catalogText('models:form.impact.removed.title') })
    .getByRole('combobox', {
      name: `${fill(catalogText('models:form.impact.removed.area'), { name: area, texture: 'Oblasti' })} – ${catalogText(
        'models:form.impact.removed.assign',
      )}`,
    });
const quizLink = (page: Page, versions: Versions) =>
  dialogOf(page).getByRole('link', { name: new RegExp(`^${versions.quiz.name}`) });

Then(
  'dialog dopadů ukáže oblast {string} mezi odebranými a kvíz s rozbitou otázkou',
  async ({ page, versions }, area: string) => {
    await expect(assignBox(page, area)).toBeVisible();
    await expect(quizLink(page, versions.data!)).toHaveAttribute('href', `/quizzes/${versions.data!.quiz.id}/edit`);
    await expect(dialogOf(page)).toContainText(catalogText('models:form.impact.after'));
  },
);

When(
  'v dialogu dopadů přiřadí oblast {string} k nové oblasti {string}',
  async ({ page }, area: string, target: string) => {
    await assignBox(page, area).selectOption({ label: target });
  },
);

Then('dialog dopadů už kvíz s rozbitou otázkou neukazuje', async ({ page, versions }) => {
  // MINOR-4: the preview with the assignment (areaMapping) no longer reports the question.
  await expect(quizLink(page, versions.data!)).toHaveCount(0, { timeout: 15_000 });
  await expect(dialogOf(page)).not.toContainText(catalogText('models:form.impact.after'));
});

// Playwright's Firefox build crashes the page ("Page crashed") while axe-core runs on this dialog (full-ci run
// 49307963086, both scenarios, 14. 12. 2026), the same browser bug as FIX-firefox-crash (skupiny.steps.ts,
// prehled.steps.ts). Chromium and WebKit keep the check; Firefox still runs the rest of the scenarios.
Then('dialog dopadů nemá vážné nálezy axe ve světlém ani tmavém režimu', async ({ page, browserName }) => {
  if (browserName === 'firefox') return;
  for (const scheme of ['light', 'dark'] as const) {
    // Reduced motion makes the theme's transitions instant (V11-11); switchColorScheme also waits for WebKit's
    // inherited colours to follow the switch, which axe otherwise reads stale (#350).
    await switchColorScheme(page, scheme, { reducedMotion: 'reduce' });
    const axe = await new AxeBuilder({ page }).include('[role="alertdialog"]').withTags(AXE_TAGS).analyze();
    expect(
      axe.violations
        .filter((v) => v.impact === 'serious' || v.impact === 'critical')
        .map(
          (v) =>
            `${scheme} ${v.id}: ${v.nodes.map((n) => `${n.target.join(' ')} (${n.any.map((a) => a.message).join('; ')})`).join(', ')}`,
        ),
    ).toEqual([]);
  }
  await switchColorScheme(page, 'light');
});

When('uloží změny modelu i tak', async ({ page, versions }) => {
  await dialogOf(page)
    .getByRole('button', { name: catalogText('models:form.impact.save') })
    .click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(versions.data!.modelName, { timeout: 90_000 });
});

Then('otázka kvízu je platná', async ({ versions }) => {
  const { api, data } = versions;
  // QZ-043 / QZ-048: the quiz check reads the current model; the question's areaId is still there.
  await expect
    .poll(
      async () => (await ok<{ issues: unknown[] }>(await api!.get(`/api/quizzes/${data!.quiz.id}`), 'quiz')).issues,
      { timeout: 30_000 },
    )
    .toEqual([]);
});

Then('oblast {string} má id, které měla oblast {string}', async ({ versions }, area: string, _old: string) => {
  const { api, data } = versions;
  const model = await ok<ModelDetail>(await api!.get(`/api/models/${data!.modelId}`), 'model');
  const texture = model.otherTextures.find((t) => t.id === data!.textureId);
  expect(texture?.areas?.find((a) => a.name === area)?.areaId).toBe(data!.rovnikId);
});

Then('oblast {string} má barvu {string} a své původní id', async ({ versions }, area: string, color: string) => {
  const { api, data } = versions;
  // MOD-030: recoloured, same name → the same areaId in the same texture.
  const model = await ok<ModelDetail>(await api!.get(`/api/models/${data!.modelId}`), 'model');
  const texture = model.otherTextures.find((t) => t.id === data!.textureId);
  expect(texture?.areas?.find((a) => a.name === area)).toEqual({ areaId: data!.rovnikId, color, name: area });
});

Then('odkaz v kapitole vybere ve čtečce oblast {string}', async ({ page, versions }, area: string) => {
  await page.goto(`/chapters/${versions.data!.chapter.id}`);
  await settle(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(versions.data!.chapter.name);
  const viewer = page.locator('[data-viewer-state]');
  await expect(viewer).toHaveAttribute('data-viewer-state', /idle|fallback/, { timeout: 30_000 });
  // CH-037/CH-038: the link names the area by id; the reader finds it in the current model and highlights it.
  await page.locator('section[data-step-content]:not([hidden])').getByRole('button', { name: LINK_TEXT }).click();
  await expect(page.getByRole('status').filter({ hasText: area })).toContainText(
    fill(catalogText('viewer:areas.selected'), { name: area }),
  );
});
