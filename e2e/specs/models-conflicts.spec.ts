// File conflicts of the upload form (board MStavy2, M2-7 Done): a second model file asks Nahradit / Ponechat; keeping
// leaves the first model, replacing swaps it. Checks right after dropping (#44): a ".jpg" that is a PDF is refused in
// the browser and never uploaded.
import { expect, test } from '@playwright/test';
import { expectFilesClean, fileInput, fileRow, modelFiles } from '../lib/models';
import { useSession } from '../lib/session';
import { texts } from '../lib/texts';

test(
  'a second model file asks Nahradit / Ponechat; a fake .jpg is refused before upload',
  { tag: ['@models', '@stack', '@cross-browser'] },
  async ({ page, context }) => {
    test.setTimeout(120_000);
    await useSession(context, 'alice');
    const uploads: string[] = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/api/models/uploads')) uploads.push(r.postDataBuffer()?.toString('latin1') ?? '');
    });
    await page.goto('/models/novy');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.models.create.title);
    const obj = modelFiles.obj();
    await fileInput(page).setInputFiles([obj]);
    await expectFilesClean(page, [obj.name]);

    // A second model: keep the current one.
    const second = { ...modelFiles.obj(), name: 'druha-koule.obj' };
    await fileInput(page).setInputFiles([second]);
    let dialog = page.getByRole('dialog', { name: texts.models.conflict.model.title.replace('{name}', obj.name) });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: texts.models.conflict.keep }).click();
    await expect(dialog).toHaveCount(0);
    await expect(fileRow(page, second.name)).toHaveCount(0);
    await expect(fileRow(page, obj.name)).toBeVisible();

    // Again: replace it.
    await fileInput(page).setInputFiles([second]);
    dialog = page.getByRole('dialog', { name: texts.models.conflict.model.title.replace('{name}', obj.name) });
    await dialog.getByRole('button', { name: texts.models.conflict.replace }).click();
    await expectFilesClean(page, [second.name]);
    await expect(page.getByRole('listitem').filter({ hasText: /^OBJkoule\.obj/ })).toHaveCount(0);

    // Type by content: a PDF named .jpg is refused in the browser, with the reason, and never sent.
    const sent = uploads.length;
    await fileInput(page).setInputFiles([
      { name: 'textura.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('%PDF-1.7\n%%EOF\n') },
    ]);
    const fake = fileRow(page, 'textura.jpg');
    await expect(fake.getByRole('alert')).toContainText('textura.jpg');
    await expect(fake).toContainText(texts.models.file.status.invalid);
    expect(uploads.length).toBe(sent);
  },
);
