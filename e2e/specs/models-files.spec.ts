// #241 and #244 on the release: a model with three textures uploaded with a secondary texture first – the teacher picks
// the main texture, "Přejít na soubor" focuses and marks the file, the preview shows the model with its texture switch
// before saving; then editing the model adds one texture without uploading the model file again (MOD-022).
import { expect, test, type Page } from '@playwright/test';
import { apiAs } from '../lib/api';
import { expectFilesClean, fileInput, pickFiles, fileRow, modelFiles, modelIdOf, type UploadFile } from '../lib/models';
import { deleteModels } from '../lib/quiz-editor-fixture';
import { modelRendered } from '../lib/scene';
import { readSeed } from '../lib/seed';
import { useSession } from '../lib/session';
import { texts } from '../lib/texts';
import { waitOutUploadLimit } from '../lib/upload-limit';

const t = texts.models;
const renamed = (file: UploadFile, name: string): UploadFile => ({ ...file, name });
/** The sphere of the fixtures with two area textures (copies of koule-oblasti) named like the femur of #241. */
const femurFiles = () => [
  renamed(modelFiles.areasTexture(), 'koule-casti1.jpg'),
  renamed(modelFiles.areasCsv(), 'koule-casti1.csv'),
  modelFiles.mainTexture(),
  renamed(modelFiles.areasTexture(), 'koule-casti2.jpg'),
  renamed(modelFiles.areasCsv(), 'koule-casti2.csv'),
  modelFiles.obj(),
];
const mainRadio = (page: Page, file: string) =>
  page.getByRole('radio', { name: `${t.file.mainChoice} ${file}`, exact: true });

test(
  '#241 / #244: main texture chosen after upload, file highlight, preview; an edit adds a texture and keeps the rest',
  { tag: ['@models', '@stack'] },
  async ({ page, context }) => {
    test.setTimeout(240_000);
    await useSession(context, 'alice');
    await waitOutUploadLimit(page);
    const name = `Tři textury ${Date.now()}`;
    await page.goto('/models/new');
    await page.getByRole('textbox', { name: t.form.name }).fill(name);
    const files = femurFiles();
    await pickFiles(fileInput(page), files);
    await expectFilesClean(
      page,
      files.map((f) => f.name),
    );

    // The first image is the main one; its CSV is an error with a link that focuses and marks the file's row.
    await expect(mainRadio(page, 'koule-casti1.jpg')).toBeChecked();
    await page.getByRole('button', { name: t.check.list, exact: true }).click();
    await page.getByRole('link', { name: t.check.goToFile }).first().click();
    const row = fileRow(page, 'koule-casti1.csv');
    await expect(row).toBeFocused();
    await expect(row).toHaveAttribute('data-highlighted', '');

    // The teacher picks the main texture (keyboard on the radio group); the error is gone, the preview opens.
    await mainRadio(page, 'koule.jpg').check();
    await expect(page.getByRole('button', { name: t.form.preview.show })).toBeVisible();
    await page.getByRole('button', { name: t.form.preview.show }).click();
    await modelRendered(page);
    // The viewer's textures (VUI), in the panel "Textura a oblasti" (#668), offers the main texture and two others.
    // Beside the pictures the preview is narrow, so the panel starts closed.
    await page.locator('[data-panel-toggle="panel"] button').click();
    await expect(page.getByRole('group', { name: texts.viewer.textures.label }).getByRole('radio')).toHaveCount(3);
    await page.getByRole('button', { name: t.form.saveDraft }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(name, { timeout: 90_000 });
    const modelId = modelIdOf(page);

    const api = await apiAs('alice');
    try {
      const detail = (await (await api.get(`/api/models/${modelId}`)).json()) as {
        model: { id: string; size?: number };
        mainTexture: { name: string };
        otherTextures: { name: string }[];
      };
      expect(detail.mainTexture.name).toBe('koule');
      expect(detail.otherTextures.map((x) => x.name).sort()).toEqual(['koule-casti1', 'koule-casti2']);
      expect(detail.model.size).toBeGreaterThan(0);

      // Edit: the stored files are in their groups; one new texture is uploaded, nothing else.
      const uploads: string[] = [];
      page.on('request', (r) => {
        if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/models/uploads') uploads.push(r.url());
      });
      await page.goto(`/models/${modelId}/edit`);
      await expect(page.getByRole('list', { name: t.form.group.model })).toContainText('koule.obj');
      await expect(mainRadio(page, 'koule')).toBeChecked();
      const added = renamed(modelFiles.areasTexture(), 'koule-casti3.jpg');
      await pickFiles(fileInput(page), [added]);
      await expectFilesClean(page, [added.name]);
      await page.getByRole('button', { name: t.form.saveDraft, exact: true }).click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(name, { timeout: 90_000 });
      expect(uploads).toHaveLength(1);
      await expect
        .poll(
          async () =>
            ((await (await api.get(`/api/models/${modelId}`)).json()) as { otherTextures: unknown[] }).otherTextures
              .length,
          { timeout: 90_000 },
        )
        .toBe(3);
      const after = (await (await api.get(`/api/models/${modelId}`)).json()) as { model: { id: string } };
      expect(after.model.id).toBe(detail.model.id); // the model file is the same stored file
    } finally {
      await api.dispose();
    }
  },
);

// #815: a phone with large text. The save's spinner makes the bar's row taller, which must not let the bar go and take
// the pressed button thousands of pixels down the page. The route answers the save itself, with a refusal: nothing
// reaches the server, and the seeded model stays as it is.
test(
  'large text on a phone: the pressed save button stays where it is (#815)',
  { tag: ['@models', '@stack', '@cross-browser'] },
  async ({ page, context }) => {
    await useSession(context, 'alice');
    const id = readSeed().model;
    if (!id) throw new Error('no seeded model: run the warm-up project first (lib/seed.ts)');
    const api = await apiAs('alice');
    const stored = async () => (await (await api.get(`/api/models/${id}`)).json()) as { name: string; version: number };
    let answer!: () => void;
    const gate = new Promise<void>((resolve) => (answer = resolve));
    try {
      const before = await stored();
      await page.route(`**/api/models/${id}`, async (route) => {
        if (route.request().method() !== 'PUT') return route.fallback();
        await gate;
        await route.fulfill({
          status: 422,
          contentType: 'application/problem+json',
          body: JSON.stringify({ type: 'about:blank', title: 'Refused', status: 422, code: 'VALIDATION_FAILED' }),
        });
      });
      await page.setViewportSize({ width: 390, height: 700 });
      await page.goto(`/models/${id}/edit`);
      const name = page.getByRole('textbox', { name: t.form.name });
      await expect(name).toHaveValue(before.name);
      await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
      await name.fill(`${before.name} velké písmo`);
      const bar = page.locator('[data-mish-save-bar]');
      const button = bar.locator('[data-save-button="draft"]');
      await button.scrollIntoViewIfNeeded();
      const unstuck = await bar.getAttribute('data-unstuck');
      await button.click();
      await expect(button).toHaveAttribute('aria-disabled', 'true');
      await expect(button).toBeInViewport({ ratio: 1 });
      expect(await bar.getAttribute('data-unstuck'), 'a save does not decide whether the bar sticks').toBe(unstuck);
      // Answered here, before the page closes: a request still held then may go on to the server (seen in WebKit).
      answer();
      await expect(page.getByText(t.form.saveFailed)).toBeVisible();
      expect(await stored()).toMatchObject({ name: before.name, version: before.version });
    } finally {
      answer();
      await api.dispose();
    }
  },
);

// MOD-044: a corrected file added under the name of a refused one takes its place.
test(
  'a corrected areas file of the same name replaces the refused one; the model can be saved (#921)',
  { tag: ['@models', '@stack', '@cross-browser'] },
  async ({ page, context }) => {
    test.setTimeout(120_000);
    await useSession(context, 'alice');
    await waitOutUploadLimit(page);
    const name = `Oprava oblastí ${Date.now()}`;
    let id: string | undefined;
    try {
      await page.goto('/models/new');
      await page.getByRole('textbox', { name: t.form.name }).fill(name);
      const csv = modelFiles.areasCsv();
      const broken = { ...csv, buffer: Buffer.from('#ff0000;Hlavice\nRovník\n') };
      await pickFiles(fileInput(page), [modelFiles.obj(), modelFiles.mainTexture(), modelFiles.areasTexture(), broken]);
      await expect(fileRow(page, csv.name)).toContainText(t.file.status.invalid);
      await pickFiles(fileInput(page), renamed(csv, csv.name.toUpperCase()));
      await expectFilesClean(page, [csv.name.toUpperCase()]);
      // By its name in any case: one row, the new one.
      await expect(page.getByRole('button', { name: new RegExp(`${csv.name}$`, 'i') })).toHaveCount(1);
      await expect(fileRow(page, csv.name.toUpperCase())).toContainText(t.file.tookOver);
      await page.getByRole('button', { name: t.form.saveDraft }).click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(name, { timeout: 60_000 });
      id = modelIdOf(page);
    } finally {
      if (id) await deleteModels([id]);
    }
  },
);
