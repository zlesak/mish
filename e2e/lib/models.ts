// Models in the e2e suite (M2-7): the fixture files, EICAR built at run time, and uploading a model through the real
// form (/models/new) as a signed-in teacher. Used by the models specs, the BDD steps and the warm-up's seed.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import { texts } from './texts';
import { waitOutUploadLimit } from './upload-limit';

const fixtures = path.resolve(import.meta.dirname, '../fixtures/models');

/** A file of an upload: `pickFiles` for the form, its bytes for a request of the API. */
export interface UploadFile {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

const fixture = (name: string, mimeType: string): UploadFile => ({
  name,
  mimeType,
  buffer: readFileSync(path.join(fixtures, name)),
});

/** OBJ sphere with texture coordinates, its main texture, an other texture with three areas and its CSV. */
export const modelFiles = {
  obj: () => fixture('koule.obj', 'text/plain'),
  mainTexture: () => fixture('koule.jpg', 'image/jpeg'),
  areasTexture: () => fixture('koule-oblasti.jpg', 'image/jpeg'),
  areasCsv: () => fixture('koule-oblasti.csv', 'text/csv'),
};
export const allModelFiles = () => [
  modelFiles.obj(),
  modelFiles.mainTexture(),
  modelFiles.areasTexture(),
  modelFiles.areasCsv(),
];
/**
 * The same model with the areas texture and its CSV under another file name: textures pair by file name across a
 * replacement (ADR 0009 R88, MOD-030), so this one is a new texture and a question on the old one loses it (the
 * impact dialog's case, MOD-019).
 */
export const renamedAreasModelFiles = () => [
  modelFiles.obj(),
  modelFiles.mainTexture(),
  { ...modelFiles.areasTexture(), name: 'koule-oblasti-nova.jpg' },
  { ...modelFiles.areasCsv(), name: 'koule-oblasti-nova.csv' },
];
/** Area names of koule-oblasti.csv. */
export const AREAS = ['Severní pól', 'Rovník', 'Jižní pól'] as const;

/**
 * The EICAR test string (antivirus test file), assembled here so no file in the repository holds it (gitleaks, AV on
 * developer machines). Never written to disk.
 */
export const eicar = () => ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$', 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'].join('');

/**
 * The multipart body of an upload of `fileName` whose content is EICAR, with the boundary of the request it replaces.
 * ClamAV recognises the EICAR test file only as the whole file (its signature is the file itself, not a pattern inside
 * another one), and the browser's checks refuse such a file as an unknown type before it is sent (#44). So a spec
 * uploads a real JPEG and swaps the body in flight: the server gets the test virus under the JPEG's name, exactly as
 * it would get a file that passes the browser's checks and that clamd blocks.
 */
export function eicarUploadBody(contentType: string, fileName: string): Buffer {
  const boundary = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const b = boundary?.[1] ?? boundary?.[2];
  if (!b) throw new Error(`no multipart boundary in ${contentType}`);
  return Buffer.concat([
    Buffer.from(
      `--${b}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: image/jpeg\r\n\r\n`,
      'latin1',
    ),
    Buffer.from(eicar(), 'latin1'),
    Buffer.from(`\r\n--${b}--\r\n`, 'latin1'),
  ]);
}

export const fileInput = (page: Page) => page.locator('input[type="file"]');

/** The files `pickFiles` wrote: the browser reads them when it uploads, so they go with the worker's process. */
let picked: string | undefined;
function pickedRoot(): string {
  if (picked) return picked;
  const root = mkdtempSync(path.join(tmpdir(), 'mish-e2e-'));
  process.once('exit', () => rmSync(root, { recursive: true, force: true }));
  return (picked = root);
}

/**
 * Gives `files` to a file input the way a person does, from the disk: WebKit may send the content of a file held only in
 * memory empty. Each file has its own directory, so two of one name stay two.
 */
export async function pickFiles(input: Locator, files: UploadFile | readonly UploadFile[]): Promise<void> {
  await input.setInputFiles(
    [files].flat().map((file: UploadFile) => {
      const target = path.join(mkdtempSync(path.join(pickedRoot(), 'file-')), file.name);
      writeFileSync(target, file.buffer);
      return target;
    }),
  );
}

/** A file row of the upload form, by file name. */
export const fileRow = (page: Page, name: string) =>
  page
    .getByRole('listitem')
    .filter({ has: page.getByRole('button', { name: `${texts.models.file.remove} ${name}`, exact: true }) });

/** Waits until every file row says "bez virů" (clean), i.e. the server's file-check of each one succeeded. */
export async function expectFilesClean(page: Page, names: readonly string[]): Promise<void> {
  for (const name of names)
    await expect(fileRow(page, name)).toContainText(texts.models.file.status.clean, { timeout: 60_000 });
}

/** The id of the model whose detail is open (`/models/<id>`). */
export const modelIdOf = (page: Page) => new URL(page.url()).pathname.split('/')[2]!;

/**
 * Uploads a model through /models/new as the signed-in teacher of `page`: name, files, wait for the checks, then save
 * as a draft or publish. Ends on the model's detail; returns its id. Fails loudly on any step (no silent fallback).
 */
export async function uploadModel(
  page: Page,
  { name, files = allModelFiles(), publish }: { name: string; files?: UploadFile[]; publish: boolean },
): Promise<string> {
  await waitOutUploadLimit(page);
  await page.goto('/models/new');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.models.create.title);
  await page.getByRole('textbox', { name: texts.models.form.name }).fill(name);
  await pickFiles(fileInput(page), files);
  await expectFilesClean(
    page,
    files.map((f) => f.name),
  );
  if (publish) {
    // MOD-052: with the author of the work and the licence said, publishing does not ask about them.
    await page.getByRole('textbox', { name: texts.models.form.origin.author }).fill('E2E');
    await page.getByRole('button', { name: new RegExp(texts.models.form.origin.licence) }).click();
    await page.getByRole('option', { name: 'CC0 1.0' }).click();
  }
  await page.getByRole('button', { name: publish ? texts.models.form.publish : texts.models.form.saveDraft }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name, { timeout: 60_000 });
  return modelIdOf(page);
}

/**
 * #244: the edit form keeps the model's stored files; this removes every one of them (the model file is confirmed in
 * its dialog), so the files uploaded next replace the whole set – what a teacher does to swap all files.
 */
export async function removeStoredFiles(page: Page): Promise<void> {
  const stored = page.getByRole('listitem').filter({ hasText: texts.models.file.stored });
  for (let left = await stored.count(); left > 0; left = await stored.count()) {
    const row = stored.first();
    const isModel = /\.(obj|glb)\b/i.test((await row.textContent()) ?? '');
    await row.getByRole('button', { name: new RegExp(`^${texts.models.file.remove}`) }).click();
    if (isModel)
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: texts.models.file.removeModel.remove, exact: true })
        .click();
    await expect(stored).toHaveCount(left - 1);
  }
}
