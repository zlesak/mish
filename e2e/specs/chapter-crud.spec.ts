// The chapter editor (M2-10: #25, #49, R33, R34; boards KEditor, KStavy) on the compose stack, the parts the Czech
// feature (features/kapitoly-tvorba.feature) does not cover: Tiptap is downloaded only on the editor routes (network),
// zero CSP violations while editing with every tool (injectCSS: false, no CSP change), axe on the editor with its
// toolbar and dialogs, and the editor keyboard path (Tab to the toolbar, Ctrl/Cmd+Shift+A). M2-14 (old chapter-crud,
// relations CH-009): deleting a chapter from the editor.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { isEditorPackage } from '@mish/mf-config/checks';
import { apiAs, createChapterViaApi, deleteChapterViaApi } from '../lib/api';
import { acceptLeaveQuestion, draftKeys } from '../lib/local-draft';
import {
  createOwnChapter,
  deleteChapters,
  editorBox,
  modelControl,
  openEditor,
  rowLabel,
  type OwnChapter,
} from '../lib/editor';
import { catalogText } from '../lib/texts';
import { AREAS } from '../lib/models';
import { apps, measure, recordJs } from '../lib/release';
import { readSeed } from '../lib/seed';
import { settle } from '../lib/routes';
import { useSession } from '../lib/session';
import { texts } from '../lib/texts';

const t = texts.chapters.editor;
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

let own: OwnChapter;
test.beforeAll(async () => {
  own = await createOwnChapter(`Editor spec (e2e) ${Date.now().toString(36)}`);
});
test.afterAll(async () => {
  if (own) await deleteChapters([own.id]);
});
test.beforeEach(async ({ context }) => {
  await useSession(context, 'alice');
});

/** Downloaded files of the release that hold the editor library (Tiptap/ProseMirror: the `editor` budget kind). */
const editorFiles = (requested: readonly string[]) =>
  measure(requested)
    .filter((file) => file.kind === 'editor')
    .map((file) => file.path);

/** Every release file that is editor code, by the chunk maps (what a static import would pull into a route). */
const releaseEditorFiles = apps.flatMap((app) =>
  Object.entries(app.chunkMap)
    .filter(([file, info]) => file.endsWith('.js') && info.packages.some(isEditorPackage))
    .map(([file]) => app.base + file),
);

async function visit(page: Page, path: string) {
  await page.goto(path);
  await settle(page);
  await page.waitForLoadState('networkidle');
}

/** Chooses an item of a toolbar menu ("Vložit"); waits for the focus to come back to the editor (Tiptap, next frame). */
async function insertItem(page: Page, menu: string, item: string) {
  await page.getByRole('toolbar', { name: t.toolbar.label }).getByRole('button', { name: menu, exact: true }).click();
  await page.getByRole('menuitem', { name: new RegExp(`^${item}`) }).click();
  await expect(editorBox(page)).toBeFocused();
}

test(
  'Tiptap is not downloaded on /chapters and /chapters/:id, only on the editor (R34, nfr.md editor row)',
  { tag: ['@chapters', '@stack', '@platform'] },
  async ({ page }) => {
    const requested = recordJs(page);
    await visit(page, '/chapters');
    const seeded = readSeed().chapter;
    if (!seeded) throw new Error('no seeded chapter: run the warm-up project first (lib/seed.ts)');
    await visit(page, `/chapters/${seeded}`);
    await expect(page.locator('[data-viewer-state]')).toHaveAttribute('data-viewer-state', /idle|fallback/, {
      timeout: 30_000,
    });
    expect(releaseEditorFiles.length, 'the release has an editor chunk').toBeGreaterThan(0);
    expect(editorFiles(requested), 'editor code on the listing or the reader').toEqual([]);

    // Mutant (M2-10 Done): a static import of the editor into the listing would put its chunk into the listing's
    // downloads; the same check reports it.
    expect(editorFiles([...requested, releaseEditorFiles[0]!])).toEqual([releaseEditorFiles[0]]);

    await openEditor(page, '/chapters/new');
    expect(editorFiles(requested).length, 'Tiptap on the editor route').toBeGreaterThan(0);
  },
);

test(
  'editing with every tool causes no CSP violation and no page error (injectCSS: false, the CSP unchanged)',
  { tag: ['@chapters', '@stack'] },
  async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error' && /Content Security Policy|Refused to/i.test(message.text()))
        errors.push(message.text());
    });
    page.on('pageerror', (error) => errors.push(error.message));
    await openEditor(page, `/chapters/${own.id}/edit`);
    await editorBox(page).click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Nový odstavec');
    const toolbar = page.getByRole('toolbar', { name: t.toolbar.label });
    for (const name of [t.toolbar.bold, t.toolbar.italic, t.toolbar.underline, t.toolbar.strike, t.toolbar.code])
      await toolbar.getByRole('button', { name, exact: true }).click();
    for (const name of [t.toolbar.bulletList, t.toolbar.orderedList])
      await toolbar.getByRole('button', { name, exact: true }).click();
    // Quote, code block and table are in "Vložit"; the menu gives the focus back to the editor on the next frame.
    for (const name of [t.toolbar.quote, t.toolbar.codeBlock]) await insertItem(page, t.toolbar.insert, name);
    await page.keyboard.press('Enter');
    await insertItem(page, t.toolbar.insert, t.toolbar.table);
    await toolbar.getByRole('button', { name: t.toolbar.undo, exact: true }).click();
    await toolbar.getByRole('button', { name: t.toolbar.redo, exact: true }).click();
    // The table's tools appear with the caret inside it.
    await editorBox(page).locator('th').first().click();
    await toolbar.getByRole('button', { name: t.toolbar.tableTools, exact: true }).click();
    await expect(page.getByRole('menuitem', { name: t.toolbar.rowAdd })).toBeVisible();
    await page.keyboard.press('Escape');
    // No <style> element added by the editor (Tiptap would inject one without injectCSS: false).
    const inlineStyles = await page.evaluate(() =>
      [...document.querySelectorAll('style')]
        .map((s) => s.textContent ?? '')
        .filter((text) => /ProseMirror|tiptap/.test(text)),
    );
    expect(inlineStyles).toEqual([]);
    expect(errors).toEqual([]);
  },
);

test(
  'axe on the editor, its toolbar and its dialogs: no serious or critical violation',
  { tag: ['@chapters', '@stack', '@a11y'] },
  async ({ page }) => {
    await openEditor(page, `/chapters/${own.id}/edit`);
    const problems: string[] = [];
    const check = async (where: string) => {
      const { violations } = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
      for (const v of violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'))
        problems.push(`${where}: ${v.id} (${v.impact}) ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
    };
    await check('editor');
    const toolbar = page.getByRole('toolbar', { name: t.toolbar.label });
    await editorBox(page).click();
    await toolbar.getByRole('button', { name: t.toolbar.link, exact: true }).click();
    await expect(page.getByRole('dialog', { name: t.link.title })).toBeVisible();
    await check('link dialog');
    await page.keyboard.press('Escape');
    await toolbar.getByRole('button', { name: t.toolbar.insert, exact: true }).click();
    await check('insert menu');
    await page.getByRole('menuitem', { name: t.toolbar.image }).click();
    await expect(page.getByRole('dialog', { name: t.image.title })).toBeVisible();
    await check('image dialog');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: t.actions.preview }).click();
    await expect(page.locator('[data-preview="students"]')).toBeVisible();
    await check('student preview');
    // The preview has the whole window: the page behind it is neither seen nor reached; Escape gives it back.
    await expect(editorBox(page)).toBeHidden();
    await expect(page.getByRole('button', { name: t.actions.backToEdit })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-preview="students"]')).toHaveCount(0);
    await expect(editorBox(page)).toBeVisible();
    await expect(page.getByRole('button', { name: t.actions.preview })).toBeFocused();
    // Back closes the preview and stays in the editor, without the question about leaving.
    await page.getByRole('button', { name: t.actions.preview }).click();
    await expect(page.locator('[data-preview="students"]')).toBeVisible();
    await page.goBack();
    await expect(page.locator('[data-preview="students"]')).toHaveCount(0);
    await expect(editorBox(page)).toBeVisible();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    expect(problems).toEqual([]);
  },
);

test(
  'keyboard: Tab reaches the toolbar and the text; Ctrl/Cmd+Shift+A on a selection opens the area dialog',
  { tag: ['@chapters', '@stack'] },
  async ({ page }) => {
    await openEditor(page, `/chapters/${own.id}/edit`);
    const blockType = page.getByLabel(t.toolbar.blockType);
    for (let i = 0; i < 80 && !(await blockType.evaluate((el) => el === document.activeElement)); i++)
      await page.keyboard.press('Tab');
    await expect(blockType).toBeFocused();
    for (let i = 0; i < 40 && !(await editorBox(page).evaluate((el) => el === document.activeElement)); i++)
      await page.keyboard.press('Tab');
    await expect(editorBox(page)).toBeFocused();
    await page.keyboard.press('ControlOrMeta+Home');
    await page.keyboard.press('Shift+End');
    await page.keyboard.press('ControlOrMeta+Shift+KeyA');
    const dialog = page.getByRole('dialog', { name: t.area.title });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('combobox', { name: t.area.model, exact: true })).toBeFocused();
  },
);

// Old system chapter-crud "…and delete" and relations (CH-009 without quizzes, SRC-006, MOD-010 the other way): the
// teacher deletes her chapter from the editor after a confirmation naming it; it is gone from the listing, its
// address and the API, and its models are no longer used by it (the usage projection, R27, is eventual: polled).
test(
  'a teacher deletes her chapter from the editor: gone from the listing and the API, its model no longer used by it',
  { tag: ['@chapters', '@stack'] },
  async ({ page }) => {
    const doomed = await createOwnChapter(`Smazat (e2e) ${Date.now().toString(36)}`);
    const api = await apiAs('alice');
    try {
      const usedBy = async () =>
        (
          (await (await api.get(`/api/models/${readSeed().model}/usage`)).json()) as { chapters: { id: string }[] }
        ).chapters
          .map((c) => c.id)
          .includes(doomed.id);
      await expect.poll(usedBy, { message: 'the usage projection lists the new chapter' }).toBe(true);

      await openEditor(page, `/chapters/${doomed.id}/edit`);
      await page.getByRole('button', { name: t.actions.delete, exact: true }).click();
      const dialog = page.getByRole('alertdialog', { name: t.deleteDialog.title.replace('{name}', doomed.name) });
      await expect(dialog).toContainText(doomed.name);
      await dialog.getByRole('button', { name: t.deleteDialog.confirm, exact: true }).click();
      await expect(page).toHaveURL(/\/chapters$/);
      await expect(page.getByText(t.toast.deleted.replace('{name}', doomed.name))).toBeVisible();

      await page.goto(`/chapters?q=${encodeURIComponent(doomed.name)}`);
      await settle(page);
      await expect(page.getByRole('heading', { level: 2, name: texts.chapters.list.noMatch.title })).toBeVisible();
      expect((await api.get(`/api/chapters/${doomed.id}`)).status()).toBe(404);
      await expect.poll(usedBy, { message: 'the usage projection drops the deleted chapter' }).toBe(false);
    } finally {
      await api.dispose();
      await deleteChapters([doomed.id]);
    }
  },
);

test(
  'a changed chapter survives a reload: the local draft is offered and restored (R57, NAV-007)',
  { tag: ['@chapters', '@stack'] },
  async ({ page }) => {
    acceptLeaveQuestion(page);
    const name = () => page.getByRole('textbox', { name: new RegExp(`^${t.basics.name}`) });
    await openEditor(page, `/chapters/${own.id}/edit`);
    await name().fill(`${own.name} rozepsáno`);
    // Written after five seconds of changes, under the user id of the token (never without it).
    await expect.poll(() => draftKeys(page), { timeout: 20_000 }).toEqual([expect.stringMatching(/^[^:]+:chapter:/)]);
    await page.reload();
    await settle(page);
    const offer = page.getByRole('button', { name: t.localDraft.restore });
    await expect(offer).toBeVisible({ timeout: 30_000 });
    await offer.click();
    await expect(name()).toHaveValue(`${own.name} rozepsáno`);
    // After a save nothing is left to offer.
    await page.getByRole('button', { name: t.actions.saveDraft, exact: true }).click();
    await expect(page.getByText(t.toast.saved, { exact: true })).toBeVisible();
    await expect.poll(() => draftKeys(page)).toEqual([]);
  },
);

test(
  'leaving with changes offers Uložit koncept, which saves and goes on (NAV-006)',
  { tag: ['@chapters', '@stack'] },
  async ({ page }) => {
    await openEditor(page, `/chapters/${own.id}/edit`);
    const changed = `${own.name} koncept`;
    await page.getByRole('textbox', { name: new RegExp(`^${t.basics.name}`) }).fill(changed);
    await page.getByRole('button', { name: t.actions.cancel, exact: true }).click();
    const dialog = page.getByRole('alertdialog', { name: t.leave.title });
    await expect(dialog.getByRole('button', { name: t.leave.stay })).toBeVisible();
    await expect(dialog.getByRole('button', { name: t.leave.leave })).toBeVisible();
    await dialog.getByRole('button', { name: t.leave.saveDraft }).click();
    await expect(page).toHaveURL(new RegExp(`/chapters/${own.id}$`));
    const api = await apiAs('alice');
    try {
      expect(((await (await api.get(`/api/chapters/${own.id}`)).json()) as { name: string }).name).toBe(changed);
    } finally {
      await api.dispose();
    }
  },
);

test(
  'Back with changes asks first; staying keeps the text, leaving goes back (NAV-006)',
  { tag: ['@chapters', '@stack', '@cross-browser'] },
  async ({ page }) => {
    await page.goto(`/chapters/${own.id}`);
    await settle(page);
    // A link of the same document, so that Back stays in the app (a new document gets the browser's own question).
    await page.evaluate((href) => {
      const link = Object.assign(document.createElement('a'), { href });
      document.body.append(link);
      link.click();
      link.remove();
    }, `/chapters/${own.id}/edit`);
    await expect(page.locator('[data-editor-ready="true"]')).toBeVisible({ timeout: 30_000 });
    const name = page.getByRole('textbox', { name: new RegExp(`^${t.basics.name}`) });
    const changed = `${await name.inputValue()} zpět`;
    await name.fill(changed);
    const dialog = page.getByRole('alertdialog', { name: t.leave.title });
    await page.goBack();
    await dialog.getByRole('button', { name: t.leave.stay }).click();
    await expect(page).toHaveURL(new RegExp(`/chapters/${own.id}/edit$`));
    await expect(name).toHaveValue(changed);
    await page.goBack();
    await dialog.getByRole('button', { name: t.leave.leave }).click();
    // The reader may add the subchapter it opens.
    await expect(page).toHaveURL(new RegExp(`/chapters/${own.id}(\\?subchapter=[^&]*)?$`));
    await expect(name).toHaveCount(0);
  },
);

// #615 (CH-050): the main area of a subchapter's model, chosen by hand, saved and there after opening the editor again.
test(
  'a main area chosen for a subchapter is saved and shown when the editor opens again',
  { tag: ['@chapters', '@stack'] },
  async ({ page }) => {
    const chapter = await createOwnChapter(`Hlavní oblast (e2e) ${Date.now().toString(36)}`);
    try {
      const row = rowLabel(1, chapter.subchapters[0]!);
      await openEditor(page, `/chapters/${chapter.id}/edit`);
      await modelControl(page, row).click();
      await page.getByRole('menuitem', { name: t.mainArea.choose, exact: true }).click();
      const dialog = page.getByRole('dialog', { name: t.mainArea.title.replace('{row}', row) });
      await dialog.getByRole('combobox', { name: t.area.texture, exact: true }).selectOption({ index: 1 });
      await dialog.getByRole('combobox', { name: t.area.area, exact: true }).selectOption({ label: AREAS[0] });
      await dialog.getByRole('button', { name: t.mainArea.confirm, exact: true }).click();
      await page.getByRole('button', { name: t.actions.saveDraft, exact: true }).click();
      await expect(page.getByText(t.toast.saved, { exact: true })).toBeVisible();
      await openEditor(page, `/chapters/${chapter.id}/edit`);
      await expect(page.locator('[data-row="e1"]')).toContainText(AREAS[0]);
    } finally {
      await deleteChapters([chapter.id]);
    }
  },
);

/** The save of the chapter waits until `answer()`, then the server refuses it with a finding (422). Nothing is stored. */
async function heldRefusal(page: Page, id: string) {
  let answer!: () => void;
  const gate = new Promise<void>((resolve) => (answer = resolve));
  await page.route(`**/api/chapters/${id}`, async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    await gate;
    await route.fulfill({
      status: 422,
      contentType: 'application/problem+json',
      body: JSON.stringify({
        type: 'about:blank',
        title: 'Validation failed',
        status: 422,
        code: 'VALIDATION_FAILED',
        errors: [{ field: 'content', code: 'CHAPTER_CONTENT_EMPTY' }],
      }),
    });
  });
  return answer;
}

// #815: WebKit ran the frame that asked for the focus before the notice was on the page.
test(
  'a refusal by the server after scrolling down is focused and in sight (#815)',
  { tag: ['@chapters', '@stack', '@cross-browser'] },
  async ({ page }) => {
    await openEditor(page, `/chapters/${own.id}/edit`);
    await page.getByRole('textbox', { name: new RegExp(`^${t.basics.name}`) }).fill(`${own.name} odmítnuto`);
    const answer = await heldRefusal(page, own.id);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.locator('[data-mish-save-bar] [data-opens="draft"]').click();
    // The route answers it: the chapter is not written.
    answer();
    const notice = page.getByText(t.blocked.title);
    await expect(notice).toBeInViewport();
    await expect
      .poll(() => notice.evaluate((node) => node.closest('[tabindex]') === document.activeElement))
      .toBe(true);
  },
);

// #815: the check of the editor refuses before anything is sent. WebKit focused the notice without scrolling to it.
test(
  'a refusal by the check after scrolling down is focused and in sight (#815)',
  { tag: ['@chapters', '@stack', '@cross-browser'] },
  async ({ page }) => {
    await openEditor(page, `/chapters/${own.id}/edit`);
    await page.getByRole('textbox', { name: new RegExp(`^${t.basics.name}`) }).clear();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.locator('[data-mish-save-bar] [data-opens="draft"]').click();
    const notice = page.getByText(t.blocked.title);
    await expect(notice).toBeInViewport();
    await expect
      .poll(() => notice.evaluate((node) => node.closest('[tabindex]') === document.activeElement))
      .toBe(true);
  },
);

// #815: a phone on its side, where the bar stands in the page. The bar grew as the refusal came and scrolled back to the
// pressed button, away from the notice that had just taken the focus.
test(
  'a refusal by the server on a phone on its side stays in sight (#815)',
  { tag: ['@chapters', '@stack', '@cross-browser'] },
  async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await openEditor(page, `/chapters/${own.id}/edit`);
    await page.getByRole('textbox', { name: new RegExp(`^${t.basics.name}`) }).fill(`${own.name} odmítnuto`);
    const answer = await heldRefusal(page, own.id);
    await page.locator('[data-mish-save-bar] [data-opens="draft"]').click();
    // The route answers it: the chapter is not written.
    answer();
    const notice = page.getByText(t.blocked.title);
    await expect
      .poll(() => notice.evaluate((node) => node.closest('[tabindex]') === document.activeElement))
      .toBe(true);
    // The bar scrolls two frames after it has grown: the notice is looked at once that is over.
    await page.evaluate(async () => {
      for (let i = 0; i < 10; i += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    await expect(notice).toBeInViewport();
  },
);

/** Waits some frames: what the editor scrolls, it scrolls a frame or two after the press. */
const settled = (page: Page) =>
  page.evaluate(async () => {
    for (let i = 0; i < 10; i += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
  });

// #865: a chapter much longer than the window. Nothing is saved, so the text may be changed freely.
test(
  'the toolbar stays under the header while the text is in the window and never covers the line written (#865)',
  { tag: ['@chapters', '@stack', '@cross-browser'] },
  async ({ page }) => {
    test.slow();
    const api = await apiAs('alice');
    const blocks = [
      { id: 'h1', type: 'header', data: { text: 'Dlouhá kapitola', level: 1 } },
      ...Array.from({ length: 80 }, (_, n) => ({
        id: `p${n}`,
        type: 'paragraph',
        data: {
          text:
            n === 30
              ? 'Odstavec 30 s odkazem na <a href="/chapters/000000000000000000000000">chybějící kapitolu</a>.'
              : `Odstavec ${n} dlouhé kapitoly.`,
        },
      })),
      // Empty subchapters: the findings of the check.
      ...Array.from({ length: 12 }, (_, n) => ({ id: `s${n}`, type: 'header', data: { text: `Část ${n}`, level: 1 } })),
    ];
    const long = await createChapterViaApi(api, {
      name: `Dlouhá kapitola (e2e) ${Date.now().toString(36)}`,
      modelId: readSeed().model!,
      blocks,
    });
    try {
      const toolbar = page.getByRole('toolbar', { name: t.toolbar.label });
      /** "Přejít" of the finding about the link in paragraph 30. */
      const toTheLink = page
        .getByRole('listitem')
        .filter({ hasText: 'chybějící kapitolu' })
        .getByRole('button', { name: t.check.goTo });
      const paragraph = (n: number) => editorBox(page).locator('p', { hasText: new RegExp(`^Odstavec ${n} `) });
      const box = async (locator: Locator) => (await locator.boundingBox())!;
      /** How far the toolbar is from the header's lower edge, or from the window's where the header has left. */
      const gap = () =>
        toolbar.evaluate((bar) => {
          const header = document.querySelector('header')!.getBoundingClientRect().bottom;
          return Math.round(bar.getBoundingClientRect().top - Math.max(0, header));
        });
      /** The line with the caret starts below the toolbar. */
      const caretBelowToolbar = () =>
        toolbar.evaluate((bar) => {
          const range = window.getSelection()!.getRangeAt(0);
          return Math.round(range.getBoundingClientRect().top - bar.getBoundingClientRect().bottom);
        });
      const open = async (width: number, height: number, text = '100%') => {
        await page.setViewportSize({ width, height });
        await openEditor(page, `/chapters/${long.id}/edit`);
        await page.evaluate((size) => (document.documentElement.style.fontSize = size), text);
        // Little stands under the text: room for the page to scroll past its end.
        await page.evaluate(() => (document.body.style.paddingBlockEnd = '100vh'));
        // Twelve empty subchapters: the author opens the list of Kontrola first (#867, #994). The finding
        // of the link is there once its target has been looked up.
        const list = page.getByRole('button', { name: t.check.list, exact: true });
        await expect(list).toHaveAttribute('aria-expanded', 'false');
        await list.click();
        await expect(toTheLink).toHaveCount(1);
        // The bar keeps the page still for the frames after the press took its focus.
        await settled(page);
        await paragraph(40).evaluate((node) => node.scrollIntoView({ block: 'center' }));
      };

      for (const [width, height, text] of [
        [1280, 800, '100%'],
        [768, 1024, '100%'],
        [390, 844, '100%'],
        [1280, 800, '200%'],
      ] as const) {
        await test.step(`${width} × ${height}, text ${text}`, async () => {
          await open(width, height, text);
          await expect.poll(async () => Math.abs(await gap())).toBeLessThanOrEqual(2);

          // A tool keeps the selection and the place in the text.
          await paragraph(40).click({ clickCount: 3 });
          // The click itself may scroll to the line, a frame later.
          await settled(page);
          const place = await page.evaluate(() => window.scrollY);
          // By the mouse where the button is: a locator's click would scroll to it first.
          const bold = await box(toolbar.getByRole('button', { name: t.toolbar.bold, exact: true }));
          await page.mouse.click(bold.x + bold.width / 2, bold.y + bold.height / 2);
          await expect(paragraph(40).locator('strong')).toHaveText('Odstavec 40 dlouhé kapitoly.');
          await expect(editorBox(page)).toBeFocused();
          await settled(page);
          expect(await page.evaluate(() => window.scrollY)).toBe(place);

          // The line being written under the toolbar is brought from under it.
          await page.keyboard.press('ArrowRight');
          const hidden = (await box(paragraph(40))).y - (await box(toolbar)).y;
          await page.evaluate((by) => window.scrollBy(0, by), hidden);
          await page.keyboard.type(' Dál.');
          await expect.poll(caretBelowToolbar).toBeGreaterThanOrEqual(0);

          // Focus on a tool moves nothing, also where the phone's header has left.
          await paragraph(50).evaluate((node) => node.scrollIntoView({ block: 'center' }));
          await settled(page);
          const before = await page.evaluate(() => window.scrollY);
          await toolbar.getByLabel(t.toolbar.blockType).focus();
          await settled(page);
          expect(await page.evaluate(() => window.scrollY)).toBe(before);

          // So is the place a finding leads to, from below it. Pressed without scrolling the panel into view.
          await paragraph(70).evaluate((node) => node.scrollIntoView({ block: 'center' }));
          await toTheLink.dispatchEvent('click');
          await expect(paragraph(30)).toBeInViewport();
          await expect
            .poll(async () => (await box(paragraph(30))).y - ((await box(toolbar)).y + (await box(toolbar)).height))
            .toBeGreaterThanOrEqual(0);

          // It leaves with the end of the text.
          // Whole pixels: WebKit scrolls by those only, and a fraction of the toolbar would be left in the window.
          await editorBox(page).evaluate((node) => window.scrollBy(0, Math.ceil(node.getBoundingClientRect().bottom)));
          await expect(toolbar).not.toBeInViewport();
        });
      }

      await test.step('a low window: it stands in the page', async () => {
        await open(844, 390);
        await expect(toolbar).not.toBeInViewport();
      });
    } finally {
      await deleteChapterViaApi(api, long);
      await api.dispose();
    }
  },
);

/** A chapter of the test's own with a table above a long text, deleted after `use`. */
async function withTableChapter(use: (id: string) => Promise<void>) {
  const api = await apiAs('alice');
  const blocks = [
    { id: 'h1', type: 'header', data: { text: 'Kapitola s tabulkou', level: 1 } },
    {
      id: 't1',
      type: 'table',
      data: {
        withHeadings: true,
        content: [
          ['Kost', 'Počet'],
          ['femur', '2'],
        ],
      },
    },
    ...Array.from({ length: 40 }, (_, n) => ({ id: `p${n}`, type: 'paragraph', data: { text: `Odstavec ${n}.` } })),
  ];
  const chapter = await createChapterViaApi(api, {
    name: `Kapitola s tabulkou (e2e) ${Date.now().toString(36)}`,
    modelId: readSeed().model!,
    blocks,
  });
  try {
    await use(chapter.id);
  } finally {
    await deleteChapterViaApi(api, chapter);
    await api.dispose();
  }
}

// #917: the row in a table on a narrow window.
test(
  'entering a table moves nothing in the toolbar and "Další" stays whole (#917)',
  { tag: ['@chapters', '@stack', '@cross-browser'] },
  async ({ page }) => {
    test.slow();
    await withTableChapter(async (id) => {
      const toolbar = page.getByRole('toolbar', { name: t.toolbar.label });
      const button = (name: string) => toolbar.getByRole('button', { name, exact: true });
      const text = editorBox(page).locator('p', { hasText: /^Odstavec 0\.$/ });
      const cell = editorBox(page).locator('td').first();
      /** The items the row shows, with their places; the table tools' own button aside. */
      const row = () =>
        toolbar.evaluate(
          (bar, tableTools) =>
            [...bar.querySelectorAll<HTMLElement>('select, button')]
              .filter((el) => !el.closest('[inert]') && el.textContent !== tableTools)
              .map((el) => {
                const { x, width } = el.getBoundingClientRect();
                return `${el.getAttribute('aria-label') ?? el.textContent} ${Math.round(x)} ${Math.round(width)}`;
              }),
          t.toolbar.tableTools,
        );
      const overflow = () => toolbar.evaluate((bar) => bar.scrollWidth - bar.clientWidth);

      for (const [width, height] of [
        [320, 700],
        [390, 844],
        [600, 1024],
        [768, 1024],
        [1280, 800],
      ] as const) {
        await test.step(`${width} × ${height}: in and out of the table`, async () => {
          await page.setViewportSize({ width, height });
          await openEditor(page, `/chapters/${id}/edit`);
          await text.click();
          await settled(page);
          const outside = await row();
          await cell.click();
          await settled(page);
          await expect.poll(overflow).toBeLessThanOrEqual(0);
          expect(await row()).toEqual(outside);
          // A tablet has no keyboard shortcut for them.
          if (width >= 768)
            for (const name of [t.toolbar.undo, t.toolbar.redo])
              await expect(button(name)).toBeInViewport({ ratio: 1 });
          if (width < 768) {
            // The second press is the item itself.
            await expect(button(t.toolbar.more)).toBeInViewport({ ratio: 1 });
            await button(t.toolbar.more).click();
            await expect(page.getByRole('menuitem', { name: t.toolbar.rowAdd })).toBeVisible();
            await page.keyboard.press('Escape');
          } else {
            // From a tablet's width all of them fit: nothing waits in a menu.
            await expect(button(t.toolbar.tableTools)).toBeInViewport({ ratio: 1 });
            await expect(button(t.toolbar.more)).toHaveCount(0);
            for (const name of [t.toolbar.bold, t.toolbar.code, t.toolbar.orderedList])
              await expect(button(name)).toBeInViewport({ ratio: 1 });
          }
        });
      }

      await test.step('768 wide: larger text, the same width', async () => {
        await page.setViewportSize({ width: 768, height: 1024 });
        await openEditor(page, `/chapters/${id}/edit`);
        await cell.click();
        for (const size of ['125%', '150%', '100%']) {
          await page.evaluate((value) => (document.documentElement.style.fontSize = value), size);
          await settled(page);
          await expect.poll(overflow, size).toBeLessThanOrEqual(0);
          // Larger words fold some of them into "Další"; at the usual size the table tools have their own button.
          const last = button(size === '100%' ? t.toolbar.tableTools : t.toolbar.more);
          await expect(last).toBeInViewport({ ratio: 1 });
        }
      });
    });
  },
);

// #917: in a table "Další" holds more items than a phone's window is high.
test(
  'the last item of "Další" in a table is reached and pressed on a small phone (#917)',
  { tag: ['@chapters', '@stack', '@cross-browser'] },
  async ({ page }) => {
    test.slow();
    await withTableChapter(async (id) => {
      const toolbar = page.getByRole('toolbar', { name: t.toolbar.label });
      for (const [width, height] of [
        [390, 664],
        [320, 568],
      ] as const) {
        await test.step(`${width} × ${height}`, async () => {
          await page.setViewportSize({ width, height });
          await openEditor(page, `/chapters/${id}/edit`);
          await editorBox(page).locator('td').first().click();
          await settled(page);
          await toolbar.getByRole('button', { name: t.toolbar.more, exact: true }).click();
          const menu = page.getByRole('menu');
          const last = menu.getByRole('menuitem').last();
          await expect(last).toHaveText(t.toolbar.orderedList);
          await expect(last).not.toBeInViewport({ ratio: 1 });
          const place = await page.evaluate(() => window.scrollY);
          // The pointer over the list; a locator's hover would scroll the page to it first.
          const list = (await menu.boundingBox())!;
          await page.mouse.move(list.x + list.width / 2, list.y + list.height / 2);
          await page.mouse.wheel(0, 2000);
          await expect(last).toBeInViewport({ ratio: 1 });
          expect(await page.evaluate(() => window.scrollY)).toBe(place);
          // Where it is: a locator's press would scroll to it first.
          const box = (await last.boundingBox())!;
          await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
          await expect(editorBox(page).locator('td ol')).toHaveCount(1);
          // Back for the next size, which opens the chapter again.
          await page.keyboard.press('ControlOrMeta+z');
          await expect(editorBox(page).locator('td ol')).toHaveCount(0);
          acceptLeaveQuestion(page);
        });
      }
    });
  },
);

// #917: a tool focused where the toolbar stands low, above the save bar.
test(
  'focusing a tool in view moves no page where the toolbar stands low in the window (#917)',
  { tag: ['@chapters', '@stack', '@cross-browser'] },
  async ({ page }) => {
    test.slow();
    await withTableChapter(async (id) => {
      const toolbar = page.getByRole('toolbar', { name: t.toolbar.label });
      for (const [width, height, top] of [
        [1280, 800, 560],
        [390, 844, 591],
      ] as const) {
        await test.step(`${width} × ${height}: a tool in view is focused`, async () => {
          await page.setViewportSize({ width, height });
          await openEditor(page, `/chapters/${id}/edit`);
          await toolbar.evaluate((bar, to) => window.scrollBy(0, bar.getBoundingClientRect().top - to), top);
          await settled(page);
          const place = await page.evaluate(() => window.scrollY);
          await expect(toolbar).toBeInViewport({ ratio: 1 });
          await toolbar.getByLabel(t.toolbar.blockType).focus();
          await settled(page);
          expect(await page.evaluate(() => window.scrollY)).toBe(place);
          await page.keyboard.press('End');
          await settled(page);
          expect(await page.evaluate(() => window.scrollY)).toBe(place);
        });
      }

      await test.step('390 × 844: the toolbar ends just above the save bar', async () => {
        await page.setViewportSize({ width: 390, height: 844 });
        await openEditor(page, `/chapters/${id}/edit`);
        await toolbar.evaluate((bar) => {
          const save = getComputedStyle(document.documentElement).getPropertyValue('--mish-save-bar-height');
          const cookie = getComputedStyle(document.documentElement).getPropertyValue('--mish-cookie-bar-height');
          const covered = window.innerHeight - parseFloat(save || '0') - parseFloat(cookie || '0');
          window.scrollBy(0, bar.getBoundingClientRect().bottom - covered + 2);
        });
        await settled(page);
        const place = await page.evaluate(() => window.scrollY);
        await toolbar.getByLabel(t.toolbar.blockType).focus();
        await settled(page);
        expect(await page.evaluate(() => window.scrollY)).toBe(place);
      });
    });
  },
);

// #875: in a low window the save bar stands in the page; what stops the save is said in it, beside the button.
for (const size of [
  { width: 844, height: 390 },
  { width: 400, height: 300 },
  // #994: a small phone, where the bar is let go when its row is high.
  { width: 320, height: 568 },
]) {
  test(
    `in a low window the reason and the pressed button are in the window together (${size.width}×${size.height})`,
    { tag: ['@chapters', '@stack', '@cross-browser'] },
    async ({ page }) => {
      await page.setViewportSize(size);
      await openEditor(page, '/chapters/new');
      const save = page.getByRole('button', { name: catalogText('chapters:editor.actions.saveDraft') });
      await save.click();
      await expect(page.getByText(catalogText('chapters:editor.blocked.title'))).toBeInViewport();
      // The bar scrolls two frames after it has grown: both are looked at once that is over.
      await page.evaluate(async () => {
        for (let i = 0; i < 10; i += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
      });
      await expect(page.getByRole('alert').filter({ hasText: t.blocked.title })).toBeInViewport();
      await expect(save).toBeInViewport({ ratio: 1 });
    },
  );
}

// #875: the delete button is at the top of the page, the save bar of a low window far below it.
test(
  'in a low window a failed delete is said by the button that was pressed (844×390)',
  { tag: ['@chapters', '@stack', '@cross-browser'] },
  async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.route(`**/api/chapters/${own.id}?*`, (route) =>
      route.request().method() === 'DELETE'
        ? route.fulfill({ status: 500, contentType: 'application/problem+json', body: '{"status":500}' })
        : route.fallback(),
    );
    await openEditor(page, `/chapters/${own.id}/edit`);
    const button = page.getByRole('button', { name: t.actions.delete, exact: true });
    await button.click();
    const dialog = page.getByRole('alertdialog', { name: t.deleteDialog.title.replace('{name}', own.name) });
    await dialog.getByRole('button', { name: t.deleteDialog.confirm, exact: true }).click();
    const notice = page.getByRole('alert').filter({ hasText: catalogText('chapters:editor.left.deleteUnknown') });
    await expect(notice).toHaveCount(1);
    await expect(notice).toBeInViewport({ ratio: 1 });
  },
);
