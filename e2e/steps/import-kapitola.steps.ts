// Steps of the PV-12 scenario in features/kapitoly-tvorba.feature (#52, R93, CH-040): the Moodle import into alice's
// own draft from its editor, "Přidat na konec". The draft comes from tvorba.steps.ts (createOwnChapter, deleted after
// the scenario); the book is generated at run time (fixtures/moodle); texts from the cs catalogs (lib/texts.ts).
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { book } from '../fixtures/moodle/archives';
import { editorBox } from '../lib/editor';
import { pickFiles } from '../lib/models';
import { texts } from '../lib/texts';
import { test } from './tvorba.steps';

const t = texts.chapters.import;
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
/** The book's subchapters (fixtures/moodle: bookArchive). */
const BOOK_SUBCHAPTERS = ['Mozkovna', 'Obličejová část'];

const { When, Then } = createBdd(test);

const dialog = (page: Page) => page.getByRole('dialog');
const mode = (label: string) => ({ 'Přidat na konec': t.target.append, 'Nahradit obsah': t.target.replace })[label]!;

When('v editoru importuje knihu z Moodle volbou {string}', async ({ page }, label: string) => {
  await page.getByRole('button', { name: t.open }).click();
  const form = page.getByRole('dialog', { name: t.target.title });
  await expect(form).toBeVisible();
  await pickFiles(form.locator('input[type="file"]'), book());
  await form.getByRole('button', { name: mode(label), exact: true }).click();
});

Then('souhrn importu říká, že na konec kapitoly přibyly {int} podkapitoly', async ({ page }, n: number) => {
  const summary = page.getByRole('dialog', { name: t.done.titleWarnings });
  await expect(summary).toBeVisible({ timeout: 60_000 });
  // "Na konec kapitoly přibyly 2 podkapitoly, …" (the plural branch of the catalogue text).
  await expect(summary).toContainText(`přibyly ${n} podkapitoly`);
  await expect(summary).not.toContainText(texts.chapters.import.done.draft);
});

// Firefox crashes the page inside axe-core over the editor with a dialog open (historie.steps.ts, FIX-firefox-crash).
Then('dialog importu nemá vážné ani kritické chyby přístupnosti', async ({ page, browserName }) => {
  if (browserName === 'firefox') return;
  const { violations } = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(AXE_TAGS).analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
});

When('v souhrnu zvolí {string}', async ({ page }, label: string) => {
  expect(label).toBe(t.target.show);
  await dialog(page).getByRole('button', { name: t.target.show }).click();
  await expect(dialog(page)).toBeHidden();
});

Then('editor ukazuje původní podkapitoly a za nimi podkapitoly knihy', async ({ page, editing }) => {
  const box = editorBox(page);
  // The editor starts again from the new version (the page keys the form on it).
  await expect(box).toContainText(BOOK_SUBCHAPTERS[1]!, { timeout: 30_000 });
  const text = (await box.textContent()) ?? '';
  const order = [...editing.own!.subchapters, ...BOOK_SUBCHAPTERS].map((s) => text.indexOf(s));
  expect(order.every((i) => i >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  await expect(box).toContainText('Tělo je prohnuté.');
});
