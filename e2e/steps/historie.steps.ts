// Steps of features/kapitoly-historie.feature (PV-13, #54). The draft comes from tvorba.steps.ts (createOwnChapter,
// deleted after the scenario with its history, CH-042); texts from the cs catalogs (lib/texts.ts).
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { openEditor } from '../lib/editor';
import { texts } from '../lib/texts';
import { test } from './tvorba.steps';

const t = texts.chapters.editor;
const h = t.history;
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const RENAMED = ' – přejmenováno';

const { When, Then } = createBdd(test);

const nameField = (page: Page) => page.getByRole('textbox', { name: new RegExp(`^${t.basics.name}`) });
const historyDialog = (page: Page) => page.getByRole('dialog', { name: h.title });
const fill = (text: string, values: Record<string, string | number>) =>
  Object.entries(values).reduce((s, [k, v]) => s.replace(`{${k}}`, String(v)), text);

When('kapitolu přejmenuje, uloží koncept a znovu otevře editor', async ({ page, editing }) => {
  const own = editing.own!;
  await nameField(page).fill(own.name + RENAMED);
  await page.getByRole('button', { name: t.actions.saveDraft }).click();
  await expect(page).toHaveURL(new RegExp(`/chapters/${own.id}(\\?podkapitola=[^/]*)?$`));
  await openEditor(page, `/chapters/${own.id}/upravit`);
  await expect(nameField(page)).toHaveValue(own.name + RENAMED);
});

When('v editoru otevře historii verzí', async ({ page }) => {
  await page.getByRole('button', { name: t.actions.history }).click();
  await expect(historyDialog(page)).toBeVisible();
});

Then('seznam ukazuje verzi {int} s původním názvem kapitoly', async ({ page, editing }, version: number) => {
  const list = historyDialog(page).getByRole('list', { name: h.list });
  const item = list
    .getByRole('listitem')
    .filter({ hasText: fill(h.item, { version, when: '', who: '' }).split(' · ')[0]! });
  await expect(item).toHaveCount(1);
  await expect(item).toContainText(editing.own!.name);
  await expect(item).not.toContainText(RENAMED);
});

// Playwright's Firefox build crashes the page ("Page crashed", inside axe.runPartial) while axe-core runs over the
// editor with this dialog open: Full CI of PR #346 (14. 12. 2026), 2 of 2 attempts, on the version list, before any
// preview renders. The trace shows no canvas or WebGL (the editor's model preview is not opened), a small DOM and no
// render loop; Chromium and WebKit pass the same check. It is the same browser bug as FIX-firefox-crash in M3 and the
// groups, overview, courses and models steps, so Chromium and WebKit keep this axe check and Firefox runs the rest of
// the scenario (list, read-only preview, restore).
Then('dialog historie nemá vážné ani kritické chyby přístupnosti', async ({ page, browserName }) => {
  if (browserName === 'firefox') return;
  const { violations } = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(AXE_TAGS).analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
});

When('si zobrazí verzi {int}', async ({ page }, version: number) => {
  const prefix = fill(h.item, { version, when: '', who: '' }).split(' · ')[0]!;
  await historyDialog(page)
    .getByRole('button', { name: new RegExp(`^${h.show}: ${prefix} ·`) })
    .click();
});

Then('náhled ukazuje původní název a text kapitoly jen ke čtení', async ({ page, editing }) => {
  const dialog = historyDialog(page);
  const preview = dialog.getByRole('region', { name: fill(h.previewTitle, { version: 1, name: editing.own!.name }) });
  await expect(preview).toContainText('Tělo je prohnuté.');
  await expect(preview).toContainText(editing.own!.subchapters[0]!);
  // read only: the reader's renderer, nothing editable
  await expect(preview.locator('[contenteditable="true"], input, textarea')).toHaveCount(0);
});

When('verzi obnoví a obnovení potvrdí', async ({ page }) => {
  const dialog = historyDialog(page);
  await dialog.getByRole('button', { name: h.restore }).click();
  await expect(dialog.getByText(fill(h.confirmTitle, { version: 1 }))).toBeVisible();
  const restored = page.waitForResponse(
    (r) => r.request().method() === 'POST' && /\/api\/chapters\/[^/]+\/versions\/1\/restore/.test(r.url()),
  );
  await dialog.getByRole('button', { name: h.confirm, exact: true }).click();
  expect((await restored).status()).toBe(200);
});

Then('editor ukazuje původní název kapitoly', async ({ page, editing }) => {
  await expect(historyDialog(page)).toBeHidden();
  await expect(nameField(page)).toHaveValue(editing.own!.name);
  await expect(page.getByText(fill(h.restored, { version: 1 }))).toBeVisible();
});

Then('historie verzí ukazuje i přejmenovanou verzi', async ({ page, editing }) => {
  await page.getByRole('button', { name: t.actions.history }).click();
  const list = historyDialog(page).getByRole('list', { name: h.list });
  // version 1 (the original), version 2 (the renamed one, replaced by the restore)
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(list.getByRole('listitem').first()).toContainText(editing.own!.name + RENAMED);
});
