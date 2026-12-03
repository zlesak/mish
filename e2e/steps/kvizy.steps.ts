// Steps of features/kvizy-vypis.feature (M3-7): the seeded quiz (`seed:quiz`) and quizzes of the worker's own, created
// through the API as alice and deleted afterwards (lib/api.ts).
import { expect, type Page } from '@playwright/test';
import { createBdd, test as base } from 'playwright-bdd';
import { apiAs, createQuizViaApi, deleteQuizViaApi } from '../lib/api';
import type { TestUser } from '../lib/keycloak';
import { readSeed } from '../lib/seed';
import { SEED_CHAPTER_NAME } from '../lib/seed-chapter';
import { quizInput, SEED_QUIZ_NAME } from '../lib/seed-quiz';
import { settle } from '../lib/routes';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';

interface Quizzes {
  run: string;
  draft: { id: string; name: string };
  unlinked: { id: string; name: string };
}

const test = base.extend<{ quizzes: Quizzes }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies by destructuring
  quizzes: async ({}, use) => {
    const run = `${process.pid}-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
    const names = { draft: `Koncept kvízu (e2e) ${run}`, unlinked: `Kvíz bez kapitoly (e2e) ${run}` };
    const api = await apiAs('alice');
    const ids: string[] = [];
    try {
      const draft = await createQuizViaApi(api, quizInput({ name: names.draft }));
      ids.push(draft.id);
      const unlinked = await createQuizViaApi(api, quizInput({ name: names.unlinked }), { publish: true });
      ids.push(unlinked.id);
      await use({
        run,
        draft: { id: draft.id, name: names.draft },
        unlinked: { id: unlinked.id, name: names.unlinked },
      });
    } finally {
      for (const id of ids) await deleteQuizViaApi(api, id);
      await api.dispose();
    }
  },
});
export { test };

const { Given, When, Then } = createBdd(test);

const rows = (page: Page) => page.getByRole('listitem').filter({ has: page.getByRole('heading', { level: 2 }) });
const rowOf = (page: Page, name: string) => rows(page).filter({ hasText: name });
const t = (ref: string) => catalogText(ref);

async function listing(page: Page, run: string, query = '') {
  // The run token isolates this scenario's quizzes from other workers' and from the seed (which shares no token).
  await page.goto(`/quizzes?hledat=${encodeURIComponent(run)}${query}`);
  await settle(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('quizzes:page.title'));
}

Given(
  'existuje koncept kvízu a publikovaný kvíz bez kapitoly od učitelky {string}',
  async ({ quizzes }, user: string) => {
    expect(user).toBe('alice');
    expect(quizzes.draft.id).toBeTruthy();
  },
);

When('student {string} otevře výpis kvízů', async ({ page, context, quizzes }, user: TestUser) => {
  await useSession(context, user);
  await listing(page, quizzes.run);
});

When('učitelka {string} otevře výpis kvízů', async ({ page, context, quizzes }, user: TestUser) => {
  await useSession(context, user);
  await listing(page, quizzes.run);
});

Then('vidí ve výpisu ukázkový kvíz a publikovaný kvíz bez kapitoly', async ({ page, quizzes }) => {
  // The seed's name has no run token: search for the seed by its own name, then back to the run's quizzes.
  await expect(rowOf(page, quizzes.unlinked.name)).toHaveCount(1);
  await page.goto(`/quizzes?hledat=${encodeURIComponent(SEED_QUIZ_NAME)}`);
  await settle(page);
  await expect(rowOf(page, SEED_QUIZ_NAME)).toHaveCount(1);
  await page.goto(`/quizzes?hledat=${encodeURIComponent(quizzes.run)}`);
  await settle(page);
});

Then('ve výpisu není koncept kvízu', async ({ page, quizzes }) => {
  await expect(rowOf(page, quizzes.draft.name)).toHaveCount(0);
});

When('ve filtrech vybere kapitolu ukázkové kapitoly', async ({ page }) => {
  // Without the run token: the chapter filter alone, the seed is the quiz of the seeded chapter.
  await page.goto(`/quizzes?hledat=e2e`);
  await settle(page);
  await page.getByRole('button', { name: new RegExp(`^${t('quizzes:list.filters.panel')}`) }).click();
  // #283: Kapitola is a combobox with search (several chapters at once).
  await page
    .getByRole('combobox', { name: new RegExp(`^${t('quizzes:list.filters.chapter')}`) })
    .fill(SEED_CHAPTER_NAME);
  await page.getByRole('option', { name: SEED_CHAPTER_NAME, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`kapitola=${readSeed().chapter}`));
});

Then('vidí ve výpisu jen ukázkový kvíz', async ({ page, quizzes }) => {
  await expect(rowOf(page, SEED_QUIZ_NAME)).toHaveCount(1);
  await expect(rows(page).filter({ hasText: quizzes.unlinked.name })).toHaveCount(0);
  await expect(rows(page).filter({ hasText: quizzes.draft.name })).toHaveCount(0);
});

When('student {string} otevře adresu konceptu kvízu', async ({ page, context, quizzes }, user: TestUser) => {
  await useSession(context, user);
  await page.goto(`/quizzes/${quizzes.draft.id}`);
  await settle(page);
});

Then('vidí chybovou stránku {string} s textem {string}', async ({ page }, title: string, text: string) => {
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t(title));
  await expect(page.getByText(t(text))).toBeVisible();
});

Then('vidí ve výpisu koncept kvízu se štítkem {string}', async ({ page, quizzes }, badge: string) => {
  await expect(rowOf(page, quizzes.draft.name)).toContainText(badge);
  await expect(rowOf(page, quizzes.unlinked.name)).toHaveCount(1);
});

When('přepne výpis na Moje koncepty', async ({ page }) => {
  await page.getByRole('button', { name: t('quizzes:list.filters.scope.mineDrafts'), exact: true }).click();
  await expect(page).toHaveURL(/rozsah=mine-drafts/);
});

Then('vidí ve výpisu jen koncept kvízu', async ({ page, quizzes }) => {
  await expect(rowOf(page, quizzes.draft.name)).toHaveCount(1);
  await expect(rowOf(page, quizzes.unlinked.name)).toHaveCount(0);
});

When('učitelka {string} otevře detail konceptu kvízu', async ({ page, context, quizzes }, user: TestUser) => {
  await useSession(context, user);
  await page.goto(`/quizzes/${quizzes.draft.id}`);
  await settle(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(quizzes.draft.name);
});

When('klikne na {string}', async ({ page }, button: string) => {
  await page.getByRole('button', { name: button, exact: true }).click();
});

Then('detail nabízí {string}', async ({ page }, button: string) => {
  await expect(page.getByRole('button', { name: button, exact: true })).toBeVisible();
});

Then(
  'student {string} vidí kvíz ve výpisu a v detailu tlačítko {string}',
  async ({ browser, quizzes }, user: TestUser, button: string) => {
    const context = await browser.newContext({ baseURL: process.env['BASE_URL'], ignoreHTTPSErrors: true });
    try {
      await useSession(context, user);
      const page = await context.newPage();
      await listing(page, quizzes.run);
      await expect(rowOf(page, quizzes.draft.name)).toHaveCount(1);
      await page.goto(`/quizzes/${quizzes.draft.id}`);
      await settle(page);
      await expect(page.getByRole('link', { name: button, exact: true })).toBeVisible();
    } finally {
      await context.close();
    }
  },
);

When('učitelka {string} klikne na {string} a potvrdí dialog', async ({ page }, _user: string, button: string) => {
  await page.getByRole('button', { name: button, exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByRole('button', { name: button, exact: true }).click();
});

Then(
  'student {string} kvíz ve výpisu nevidí a detail ukáže stránku o nenačtení',
  async ({ browser, quizzes }, user: TestUser) => {
    const context = await browser.newContext({ baseURL: process.env['BASE_URL'], ignoreHTTPSErrors: true });
    try {
      await useSession(context, user);
      const page = await context.newPage();
      await listing(page, quizzes.run);
      await expect(rowOf(page, quizzes.draft.name)).toHaveCount(0);
      await page.goto(`/quizzes/${quizzes.draft.id}`);
      await settle(page);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('quizzes:detail.error.title'));
    } finally {
      await context.close();
    }
  },
);
