// The Moodle import in the browser (M2-11, #25, #115; board KDoplnky "Import z Moodle") on the compose stack: alice
// imports a book generated at run time (fixtures/moodle), the summary shows the subchapters and what was not converted,
// the editor opens with the draft; a refused ZIP shows the catalogue message and the guide. Axe on the dialog and the
// summary.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { book, BOOK_TITLE, zipSlip, type ArchiveFile } from '../fixtures/moodle/archives';
import { deleteChapters, editorBox, openEditor } from '../lib/editor';
import { pickFiles } from '../lib/models';
import { settle } from '../lib/routes';
import { SEED_MODEL_NAME } from '../lib/seed';
import { useSession } from '../lib/session';
import { texts } from '../lib/texts';

const t = texts.chapters.import;
const picker = texts.chapters.editor.picker;
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

/** The branch `key {…}` of an ICU select in a catalogue text (enough for the plain branches used here). */
const branch = (icu: string, key: string) => new RegExp(`\\b${key} \\{([^{}]*)\\}`).exec(icu)?.[1] ?? '';

const created: string[] = [];
test.afterAll(async () => {
  if (created.length > 0) await deleteChapters(created);
});
test.beforeEach(async ({ context }) => {
  await useSession(context, 'alice');
});

async function axe(page: Page, where: string, problems: string[]) {
  const { violations } = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(AXE_TAGS).analyze();
  for (const v of violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'))
    problems.push(`${where}: ${v.id} (${v.impact}) ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

/** Opens the import from the listing, chooses the seeded model and the archive, starts it. */
async function importArchive(page: Page, archive: ArchiveFile, problems: string[]) {
  await page.goto('/chapters');
  await settle(page);
  await page.getByRole('button', { name: t.open }).first().click();
  const dialog = page.getByRole('dialog', { name: t.title });
  await expect(dialog).toBeVisible();
  await axe(page, 'import dialog', problems);
  await dialog.getByRole('button', { name: t.model.choose }).click();
  const select = page.getByRole('dialog', { name: picker.titleMain });
  await select.getByRole('searchbox', { name: picker.search }).fill(SEED_MODEL_NAME.slice(0, 12));
  await select.getByRole('button', { name: SEED_MODEL_NAME, exact: true }).click();
  await select.getByRole('button', { name: picker.confirm }).click();
  await expect(select).toBeHidden();
  await expect(dialog.getByText(SEED_MODEL_NAME)).toBeVisible();
  await pickFiles(dialog.locator('input[type="file"]'), archive);
  await dialog.getByRole('button', { name: t.start, exact: true }).click();
}

test(
  'alice imports a Moodle book: summary with subchapters and not-converted items, then the editor with the draft',
  { tag: ['@chapters', '@stack', '@a11y'] },
  async ({ page }) => {
    const problems: string[] = [];
    const started = Date.now();
    await importArchive(page, book(), problems);
    const summary = page.getByRole('dialog', { name: t.done.titleWarnings });
    await expect(summary).toBeVisible({ timeout: 60_000 });
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    test.info().annotations.push({ type: 'import time (book, upload to summary)', description: `${seconds} s` });
    await expect(summary).toContainText(`„${BOOK_TITLE}“`);
    await expect(summary).toContainText('2 podkapitoly');
    await expect(summary).toContainText('4 obrázky');
    const items = summary.getByRole('listitem');
    await expect(items).toHaveCount(2);
    await expect(items.filter({ hasText: branch(t.skipped.UNSUPPORTED_ELEMENT, 'h5p') })).toHaveCount(1);
    await expect(items.filter({ hasText: branch(t.skipped.UNSUPPORTED_ELEMENT, 'video') })).toHaveCount(1);
    await expect(summary).toContainText(t.done.modelsHint);
    // #403: the summary replaced the progress and its focused button; the keyboard is on the summary (a group named by
    // the dialog's title), not on <body>.
    await expect(summary.getByRole('group', { name: t.done.titleWarnings })).toBeFocused();
    await axe(page, 'import summary', problems);
    await summary.getByRole('button', { name: t.done.openEditor }).click();
    await expect(page).toHaveURL(/\/chapters\/[^/]+\/edit$/);
    const id = new URL(page.url()).pathname.split('/')[2]!;
    created.push(id);
    await openEditor(page, `/chapters/${id}/edit`);
    await expect(editorBox(page)).toContainText('Mozkovna');
    expect(problems).toEqual([]);
  },
);

test(
  'a refused ZIP (zip slip) shows "Tento soubor neumíme importovat", the catalogue reason and the Moodle guide',
  { tag: ['@chapters', '@stack'] },
  async ({ page }) => {
    const problems: string[] = [];
    await importArchive(page, zipSlip(), problems);
    // #403: the failure takes the focus and is read by it: a group named by its own title, no alert region too, so it
    // is announced once.
    const failure = page.getByRole('dialog').getByRole('group', { name: t.failed.title, exact: true });
    await expect(failure).toBeVisible({ timeout: 60_000 });
    await expect(failure).toBeFocused();
    await expect(failure).toContainText(branch(texts.errors.ARCHIVE_REJECTED, 'unsafePath'));
    await expect(failure).toContainText(t.failed.guide);
    await axe(page, 'import failure', problems);
    expect(problems).toEqual([]);
  },
);
