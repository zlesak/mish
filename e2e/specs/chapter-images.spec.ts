// The editor's pictures, pasted content and internal links on the compose stack (V11-6: #51, R58, R59, CH-033…035):
// a picture chosen in the dialog is shrunk by the browser (real pixels), uploaded, saved as an id and shown again after
// a reload; only readers of the chapter get the file (FILE-026); content pasted from Word becomes blocks; an internal
// link chosen in the dialog opens in the reader without a page load, and Kontrola finds one to a chapter that is gone.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { apiAs } from '../lib/api';
import { createOwnChapter, deleteChapters, editorBox, openEditor, type OwnChapter } from '../lib/editor';
import { makePng } from '../lib/png';
import { readSeed } from '../lib/seed';
import { settle } from '../lib/routes';
import { useSession } from '../lib/session';
import { texts } from '../lib/texts';

const t = texts.chapters.editor;
const WORD = readFileSync(
  path.resolve(import.meta.dirname, '../../apps/chapters/tests/editor/content/fixtures/paste/word-document.html'),
  'utf8',
);

let own: OwnChapter;
test.beforeEach(async ({ context }) => {
  await useSession(context, 'alice');
  own = await createOwnChapter(`Obrázky (e2e) ${Date.now().toString(36)}`);
});
test.afterEach(async () => {
  if (own) await deleteChapters([own.id]);
});

/** The caret to the very end of the text (Control+End; the Mac has no End key behaviour for this: Cmd+Down). */
const toEnd = (page: Page) => page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');

const toolbar = (page: Page) => page.getByRole('toolbar', { name: t.toolbar.label });

async function chooseInsert(page: Page, item: string) {
  await toolbar(page).getByRole('button', { name: t.toolbar.insert, exact: true }).click();
  await page.getByRole('menuitem', { name: new RegExp(`^${item}`) }).click();
}

/** Pastes `html` into the editor the way the browser does (a `paste` event with text/html on the clipboard). */
const pasteHtml = (page: Page, html: string) =>
  editorBox(page).evaluate((box, content) => {
    const data = new DataTransfer();
    data.setData('text/html', content);
    box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, html);

test(
  'CH-033: a picture wider than 2560 px is shrunk in the browser, uploaded, saved as an id, shown after a reload, and given only to readers of the chapter',
  { tag: ['@chapters', '@stack'] },
  async ({ page }) => {
    await openEditor(page, `/chapters/${own.id}/edit`);
    await editorBox(page).click();
    await toEnd(page);
    await chooseInsert(page, t.toolbar.image);
    const dialog = page.getByRole('dialog', { name: t.image.title });
    const uploaded = page.waitForResponse(
      (response) => response.url().endsWith('/api/chapters/images') && response.request().method() === 'POST',
    );
    await dialog.getByLabel(t.image.file).setInputFiles({
      name: 'siroky.png',
      mimeType: 'image/png',
      buffer: makePng(3200, 1800),
    });
    const stored = (await (await uploaded).json()) as { imageId: string; width: number; height: number };
    // The browser shrank it before it left: 3200 × 1800 became 2560 × 1440 (the ratio kept).
    expect([stored.width, stored.height]).toEqual([2560, 1440]);
    await expect(dialog.getByRole('status').filter({ hasText: 'siroky.png' })).toBeVisible();
    // The text for screen readers is required.
    await dialog.getByRole('button', { name: t.image.insert, exact: true }).click();
    await expect(dialog.getByText(t.image.altMissing)).toBeVisible();
    await dialog.getByRole('textbox', { name: new RegExp(t.image.alt) }).fill('Barevný přechod');
    await dialog.getByRole('button', { name: t.image.insert, exact: true }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: t.actions.saveDraft, exact: true }).click();
    await expect(page.getByText(t.toast.saved, { exact: true })).toBeVisible();

    const alice = await apiAs('alice');
    const bart = await apiAs('bart');
    interface Block {
      id: string;
      type: string;
      data: { level?: number; file?: { imageId?: string; url?: string } };
    }
    let saved!: { version: number; content: { blocks: Block[] } };
    try {
      saved = (await (await alice.get(`/api/chapters/${own.id}`)).json()) as typeof saved;
      const image = saved.content.blocks.find((b) => b.type === 'image');
      expect(image?.data.file).toEqual({ imageId: stored.imageId });
      expect(JSON.stringify(saved.content)).not.toContain('data:image');

      // Reload: the editor shows the stored picture (through a blob: URL, the file needs the token).
      await openEditor(page, `/chapters/${own.id}/edit`);
      await expect(editorBox(page).locator('img[data-image-id]')).toHaveAttribute('src', /^blob:/);
      // A student cannot read a draft chapter, so the picture of it does not exist for them (FILE-026, D7).
      expect((await bart.get(`/api/chapters/images/${stored.imageId}`)).status()).toBe(404);
      expect(
        (
          await alice.post(`/api/chapters/${own.id}/publish`, {
            data: { version: saved.version, access: { audience: 'all-authenticated' } },
          })
        ).ok(),
      ).toBe(true);
      const served = await bart.get(`/api/chapters/images/${stored.imageId}`);
      expect([served.status(), served.headers()['content-type']]).toEqual([200, 'image/png']);
    } finally {
      await alice.dispose();
      await bart.dispose();
    }

    // The student reads the chapter: the picture arrives lazily as a blob: URL and has its size.
    await useSession(page.context(), 'bart');
    // The picture belongs to the subchapter whose heading comes before it; the reader shows one subchapter at a time.
    const blocks = saved.content.blocks;
    const at = blocks.findIndex((b) => b.type === 'image');
    const heading = blocks
      .slice(0, at)
      .reverse()
      .find((b) => b.type === 'header' && b.data.level === 1);
    await page.goto(`/chapters/${own.id}?subchapter=${heading!.id}`);
    await settle(page);
    const picture = page.getByRole('img', { name: 'Barevný přechod' });
    await picture.scrollIntoViewIfNeeded();
    await expect(picture).toHaveAttribute('src', /^blob:/);
    expect(await picture.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])).toEqual([
      2560, 1440,
    ]);
  },
);

test(
  'CH-034: content pasted from Word becomes headings, paragraphs and a table without mso leftovers',
  { tag: ['@chapters', '@stack'] },
  async ({ page }) => {
    await openEditor(page, `/chapters/${own.id}/edit`);
    await editorBox(page).click();
    await toEnd(page);
    // A paste at the end of a paragraph joins its first block to that paragraph (as in any editor): paste on a new line.
    await page.keyboard.press('Enter');
    await pasteHtml(page, WORD);
    const box = editorBox(page);
    await expect(box.getByRole('heading', { name: 'Stehenní kost' })).toBeVisible();
    await expect(box.getByText('Hlavice je kulovitá a směřuje mediálně.')).toBeVisible();
    await expect(box.locator('td, th')).toHaveCount(4);
    // The picture that was a file on the teacher's disk is not kept and the teacher is told.
    await expect(page.getByText(t.imageDropped.text)).toBeVisible();
    await page.getByRole('button', { name: t.actions.saveDraft, exact: true }).click();
    await expect(page.getByText(t.toast.saved, { exact: true })).toBeVisible();
    const api = await apiAs('alice');
    try {
      const saved = JSON.stringify(
        ((await (await api.get(`/api/chapters/${own.id}`)).json()) as { content: unknown }).content,
      );
      expect(saved).toContain('Hlavice je <b>kulovitá</b> a směřuje <i>mediálně</i>.');
      expect(saved).not.toMatch(/mso|MsoNormal|<span|o:p|file:\/\//);
    } finally {
      await api.dispose();
    }
  },
);

test(
  'CH-035: an internal link chosen in the dialog opens in the reader without a page load; Kontrola finds one to a chapter that is gone',
  { tag: ['@chapters', '@stack'] },
  async ({ page }) => {
    const seeded = readSeed().chapter;
    if (!seeded) throw new Error('no seeded chapter: run the warm-up project first (lib/seed.ts)');
    const alice = await apiAs('alice');
    let targetName: string;
    try {
      targetName = ((await (await alice.get(`/api/chapters/${seeded}`)).json()) as { name: string }).name;
    } finally {
      await alice.dispose();
    }
    await openEditor(page, `/chapters/${own.id}/edit`);
    const box = editorBox(page);
    await box.getByText('Dva hrboly.').click({ clickCount: 3 });
    await toolbar(page).getByRole('button', { name: t.toolbar.link, exact: true }).click();
    const dialog = page.getByRole('dialog', { name: t.link.title });
    await dialog.getByRole('tab', { name: t.link.tabs.app }).click();
    await dialog.getByRole('textbox', { name: t.link.app.search }).fill(targetName);
    await dialog.getByRole('button', { name: targetName, exact: true }).click();
    await dialog.getByRole('button', { name: t.link.confirm, exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(box.locator(`a[href="/chapters/${seeded}"]`)).toBeVisible();

    // A link to a chapter that does not exist is a finding of Kontrola (a warning: saving still works).
    await box.click();
    await toEnd(page);
    await pasteHtml(page, '<p>Viz <a href="/chapters/ffffffffffffffffffffffff">zmizelou kapitolu</a>.</p>');
    await page.getByRole('button', { name: t.check.list, exact: true }).click();
    await expect(page.getByText(/„zmizelou kapitolu“ vede na kapitolu, která neexistuje/).first()).toBeVisible({
      timeout: 15_000,
    });
    await box.locator('a[href="/chapters/ffffffffffffffffffffffff"]').click();
    await toolbar(page).getByRole('button', { name: t.toolbar.link, exact: true }).click();
    await page.getByRole('dialog', { name: t.link.title }).getByRole('button', { name: t.link.remove }).click();
    await page.getByRole('button', { name: t.actions.saveDraft, exact: true }).click();
    await expect(page.getByText(t.toast.saved, { exact: true })).toBeVisible();

    // Publish and read as a student: the link opens the other chapter through the router (no document load).
    const publisher = await apiAs('alice');
    try {
      const { version } = (await (await publisher.get(`/api/chapters/${own.id}`)).json()) as { version: number };
      expect(
        (
          await publisher.post(`/api/chapters/${own.id}/publish`, {
            data: { version, access: { audience: 'all-authenticated' } },
          })
        ).ok(),
      ).toBe(true);
    } finally {
      await publisher.dispose();
    }
    await useSession(page.context(), 'bart');
    await page.goto(`/chapters/${own.id}?subchapter=e3`);
    await settle(page);
    await page.evaluate(() => ((window as unknown as { __stayed: boolean }).__stayed = true));
    await page.getByRole('link', { name: 'Dva hrboly.' }).click();
    await expect(page).toHaveURL(new RegExp(`/chapters/${seeded}`));
    expect(await page.evaluate(() => (window as unknown as { __stayed?: boolean }).__stayed)).toBe(true);
  },
);
