// Steps of features/kapitoly-cteni.feature: the chapter the warm-up seeded (`seed:chapter`) and a draft chapter of
// the worker's own (lib/chapters.ts).
import { expect, type Page } from '@playwright/test';
import { createBdd, test as base } from 'playwright-bdd';
import { disposeReading, readingFixture, type ReadingFixture } from '../lib/chapters';
import { SEED_SUBCHAPTER_4_TEXT } from '../lib/seed-chapter';
import type { TestUser } from '../lib/keycloak';
import { settle } from '../lib/routes';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';

const test = base.extend<object, { reading: ReadingFixture }>({
  reading: [
    // eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies by destructuring
    async ({}, use) => {
      const reading = await readingFixture();
      await use(reading);
      await disposeReading(reading);
    },
    { scope: 'worker' },
  ],
});
export { test };

const { Given, When, Then } = createBdd(test);

const shownText = (page: Page) => page.locator('section[data-step-content]:not([hidden])');
const modelHeading = (page: Page) => page.getByRole('heading', { level: 2, name: /^Model: / });
const modelName = (reading: ReadingFixture, key: string) =>
  ({ hlavni: reading.modelNames.main, podkapitola: reading.modelNames.second })[key]!;

async function openChapter(page: Page, path: string) {
  await page.goto(path);
  await settle(page);
}

Given('student {string} otevře publikovanou testovací kapitolu', async ({ page, context, reading }, user: TestUser) => {
  await useSession(context, user);
  await openChapter(page, `/chapters/${reading.published.id}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(reading.published.name);
});

Given(
  'student {string} otevře publikovanou testovací kapitolu na podkapitole {int}',
  async ({ page, context, reading }, user: TestUser, n: number) => {
    await useSession(context, user);
    await openChapter(page, `/chapters/${reading.published.id}?podkapitola=${reading.subchapterIds[n - 1]}`);
  },
);

Given('student {string} otevře testovací koncept kapitoly', async ({ page, context, reading }, user: TestUser) => {
  await useSession(context, user);
  await openChapter(page, `/chapters/${reading.draft.id}`);
});

Then('vidí podkapitolu {int} s modelem {string}', async ({ page, reading }, n: number, model: string) => {
  await expect(shownText(page).getByRole('heading', { level: 2 }).first()).toHaveText(reading.subchapters[n - 1]!);
  await expect(modelHeading(page)).toHaveText(`Model: ${modelName(reading, model)}`);
});

When('klikne v pruhu postupu na podkapitolu {int}', async ({ page, reading }, n: number) => {
  await page
    .getByRole('navigation', { name: /^Podkapitoly: / })
    .getByRole('button', { name: `${n}. ${reading.subchapters[n - 1]}` })
    .click();
});

When('v Obsahu kapitoly vybere podkapitolu {int}', async ({ page, reading }, n: number) => {
  await page.getByRole('button', { name: catalogText('chapters:reader.toc.open') }).click();
  await page
    .getByRole('list', { name: catalogText('chapters:reader.toc.list') })
    .getByRole('button', { name: new RegExp(`^${n}\\s*${reading.subchapters[n - 1]}`) })
    .click();
});

Then('adresa nese podkapitolu {int}', async ({ page, reading }, n: number) => {
  await expect.poll(() => new URL(page.url()).searchParams.get('podkapitola')).toBe(reading.subchapterIds[n - 1]);
});

When('obnoví stránku kapitoly', async ({ page }) => {
  await page.reload();
  await settle(page);
});

Then('vidí stránku {string} s textem {string}', async ({ page }, title: string, text: string) => {
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(catalogText(title));
  await expect(page.getByText(catalogText(text))).toBeVisible();
});

Then('vidí hlášku {string}', async ({ page }, text: string) => {
  await expect(page.getByText(catalogText(text), { exact: true }).last()).toBeVisible();
});

Then('text podkapitoly {int} jde číst', async ({ page, reading }, n: number) => {
  await expect(shownText(page).getByRole('heading', { level: 2 }).first()).toHaveText(reading.subchapters[n - 1]!);
  await expect(shownText(page).getByText(SEED_SUBCHAPTER_4_TEXT)).toBeVisible();
});
