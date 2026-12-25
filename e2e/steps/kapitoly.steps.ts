// Steps of features/kapitoly-cteni.feature: the chapter the warm-up seeded (`seed:chapter`) and a draft chapter of
// the worker's own (lib/chapters.ts).
import { expect, type Page } from '@playwright/test';
import { createBdd, test as base } from 'playwright-bdd';
import {
  disposeOwnChapter,
  disposeReading,
  ownChapterFixture,
  readingFixture,
  type OwnChapter,
  type ReadingFixture,
} from '../lib/chapters';
import { apiAs } from '../lib/api';
import { SEED_SUBCHAPTER_4_TEXT } from '../lib/seed-chapter';
import type { TestUser } from '../lib/keycloak';
import { settle } from '../lib/routes';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';

const test = base.extend<object, { reading: ReadingFixture; own: OwnChapter }>({
  own: [
    // eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies by destructuring
    async ({}, use) => {
      const own = await ownChapterFixture();
      await use(own);
      await disposeOwnChapter(own);
    },
    { scope: 'worker' },
  ],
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
  // The first subchapter named in the address: without an anchor the reader resumes on this user's last one (CH-031), which
  // other scenarios and specs move. Only the resume scenario (own chapter) depends on stored progress.
  await openChapter(page, `/chapters/${reading.published.id}?subchapter=${reading.subchapterIds[0]}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(reading.published.name);
});

Given(
  'student {string} otevře publikovanou testovací kapitolu na podkapitole {int}',
  async ({ page, context, reading }, user: TestUser, n: number) => {
    await useSession(context, user);
    await openChapter(page, `/chapters/${reading.published.id}?subchapter=${reading.subchapterIds[n - 1]}`);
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
  await expect.poll(() => new URL(page.url()).searchParams.get('subchapter')).toBe(reading.subchapterIds[n - 1]);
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

// ------------------------------------------------------------------------------------- reading progress (#88, R56)

const progressBar = (page: Page) => page.getByRole('navigation', { name: /^Podkapitoly: / });

Given(
  'student {string} otevře svou testovací kapitolu bez podkapitoly',
  async ({ page, context, own }, user: TestUser) => {
    await useSession(context, user);
    await page.goto(`/chapters/${own.id}`);
    await settle(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(own.name);
  },
);

// Reading to the end of the shown subchapter (CH-030). Without WebGL 2 (Firefox on CI) the notice and the list of
// areas stand above the text, so even a short subchapter does not end on the first screen.
const readToEnd = (page: Page) =>
  page.locator('[data-step-end]:not([hidden])').evaluate((end) => end.scrollIntoView({ block: 'center' }));

Then('vidí v ní podkapitolu {int}', async ({ page, own }, n: number) => {
  await expect(shownText(page).getByRole('heading', { level: 2 }).first()).toHaveText(own.subchapters[n - 1]!);
  await readToEnd(page);
});

When('v ní klikne v pruhu postupu na podkapitolu {int}', async ({ page, own }, n: number) => {
  await progressBar(page)
    .getByRole('button', { name: new RegExp(`^${n}\\. ${own.subchapters[n - 1]}`) })
    .click();
  await expect(shownText(page).getByRole('heading', { level: 2 }).first()).toHaveText(own.subchapters[n - 1]!);
  await readToEnd(page);
});

// The reader writes at most once per 10 s per chapter, so the server catches up after up to ~20 s.
Then(
  'server si pamatuje jako poslední podkapitolu {int} a přečtených {int}',
  async ({ own }, last: number, read: number) => {
    const api = await apiAs('bart');
    try {
      await expect
        .poll(
          async () => {
            const progress = (await (await api.get(`/api/chapters/${own.id}/reading-progress`)).json()) as {
              lastSubchapterId: string | null;
              readSubchapterIds: string[];
            };
            return `${progress.lastSubchapterId}:${progress.readSubchapterIds.length}`;
          },
          { timeout: 60_000, intervals: [1000] },
        )
        .toBe(`${own.subchapterIds[last - 1]}:${read}`);
    } finally {
      await api.dispose();
    }
  },
);

When('odejde na výpis kapitol', async ({ page }) => {
  await page.getByRole('link', { name: catalogText('chapters:reader.backToList') }).click();
  await expect(page).toHaveURL(/\/chapters\/?$/);
});

When('znovu otevře svou testovací kapitolu bez podkapitoly', async ({ page, own }) => {
  await page.goto(`/chapters/${own.id}`);
  await settle(page);
});

Then('adresa nese svou podkapitolu {int}', async ({ page, own }, n: number) => {
  await expect.poll(() => new URL(page.url()).searchParams.get('subchapter')).toBe(own.subchapterIds[n - 1]);
  await expect(shownText(page).getByRole('heading', { level: 2 }).first()).toHaveText(own.subchapters[n - 1]!);
});

Then('pruh postupu hlásí přečteno {int} z {int}', async ({ page }, read: number, total: number) => {
  await expect(
    page.getByText(
      catalogText('chapters:reader.progress.count')
        .replace('{read, number}', String(read))
        .replace('{total, number}', String(total)),
    ),
  ).toBeVisible();
});

Then(
  'podkapitoly {int} a {int} v pruhu postupu jsou označené jako přečtené',
  async ({ page, own }, a: number, b: number) => {
    for (const n of [a, b]) {
      await expect(
        progressBar(page).getByRole('button', {
          name: catalogText('chapters:reader.progress.stepRead')
            .replace('{number, number}', String(n))
            .replace('{title}', own.subchapters[n - 1]!),
        }),
      ).toBeVisible();
    }
  },
);
