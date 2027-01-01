// Steps of features/analytika-ucitel.feature (AN-5). The quiz, its chapter and bart's attempt come from the worker fixture
// of features/kvizy-vysledky.feature (lib/quiz-results.ts); the model is the seeded one (alice's, lib/seeding.ts). Texts by
// "<namespace>:<key>" of the cs catalogs (lib/texts.ts).
import { expect, type Page } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { apiAs } from '../lib/api';
import type { TestUser } from '../lib/keycloak';
import { settle } from '../lib/routes';
import { readSeed } from '../lib/seed';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';
import { test } from './kvizy-vysledky.steps';

const { When, Then } = createBdd(test);
const t = (ref: string) => catalogText(ref);

async function open(page: Page, path: string) {
  await page.goto(path);
  await settle(page);
}

/** The status each user gets from one analytics GET: the owner and the admin 200, another teacher and a student 403. */
async function statusesOf(path: string, users: readonly TestUser[]): Promise<number[]> {
  const out: number[] = [];
  for (const user of users) {
    const api = await apiAs(user);
    try {
      out.push((await api.get(path)).status());
    } finally {
      await api.dispose();
    }
  }
  return out;
}

Then('kapitola ukazuje „Dosah kapitoly“ se zprávou o málo datech a bez tabulky', async ({ page }) => {
  const heading = page.getByRole('heading', { level: 2, name: t('analytics:reach.title') });
  await expect(heading).toBeVisible();
  const section = page.locator('section', { has: heading });
  await expect(section.getByText(t('analytics:reach.insufficient.title'))).toBeVisible();
  await expect(section.getByRole('table')).toHaveCount(0);
});

Then(
  'dosah testovací kapitoly přes API vidí {string} a {string}, ale {string} a student {string} dostanou 403',
  async ({ results }, owner: TestUser, admin: TestUser, foreign: TestUser, student: TestUser) => {
    const path = `/api/analytics/chapters/${results.chapter.id}/reach`;
    expect(await statusesOf(path, [owner, admin, foreign, student])).toEqual([200, 200, 403, 403]);
    // Nothing identifies a learner (R77): counts only, and below 5 students not even the count (R91).
    const api = await apiAs(owner);
    try {
      const body = (await (await api.get(path)).json()) as { learnerCount: number | null; sufficient: boolean };
      expect(body.sufficient).toBe(false);
      expect(body.learnerCount).toBeNull();
      expect(Object.keys(body).sort()).toEqual([
        'chapterId',
        'learnerCount',
        'readingTimeMeasured',
        'subchapters',
        'sufficient',
      ]);
    } finally {
      await api.dispose();
    }
  },
);

When('uživatel {string} otevře detail testovacího modelu', async ({ page, context }, user: TestUser) => {
  await useSession(context, user);
  const id = readSeed().model;
  if (!id) throw new Error('no seeded model: run the warm-up project first (lib/seed.ts)');
  await open(page, `/models/${id}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});

// The seeded model is shared by the whole run: quizzes of other features answer its areas texture before this scenario
// (vyplneni, kvizy-*), so whether the panel is empty depends on the order. What is deterministic is that the panel shows
// exactly what the owner's API says: the empty notice for no areas, otherwise a table with one row per area.
Then('model ukazuje „Problémové oblasti“ shodně s tím, co vidí vlastník přes API', async ({ page }) => {
  await expect(page.getByRole('heading', { level: 2, name: t('analytics:areas.title') })).toBeVisible();
  const api = await apiAs('alice');
  let areas: unknown[];
  try {
    const response = await api.get(`/api/analytics/models/${readSeed().model}/problem-areas`);
    expect(response.status()).toBe(200);
    areas = ((await response.json()) as { areas: unknown[] }).areas;
  } finally {
    await api.dispose();
  }
  const table = page.getByRole('table', { name: t('analytics:areas.caption') });
  if (areas.length === 0) {
    await expect(page.getByText(t('analytics:areas.empty.title'))).toBeVisible();
    await expect(table).toHaveCount(0);
  } else {
    await expect(table).toBeVisible();
    // header + one row per area
    await expect(table.getByRole('row')).toHaveCount(areas.length + 1);
    await expect(page.getByText(t('analytics:areas.empty.title'))).toHaveCount(0);
  }
});

Then('model nemá sekci {string}', async ({ page }, title: string) => {
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading', { level: 2, name: title })).toHaveCount(0);
});

Then(
  'problémové oblasti testovacího modelu přes API vidí {string} a {string}, ale {string} a student {string} dostanou 403',
  // eslint-disable-next-line no-empty-pattern -- playwright-bdd requires the destructuring pattern, no fixture needed
  async ({}, owner: TestUser, admin: TestUser, foreign: TestUser, student: TestUser) => {
    const id = readSeed().model;
    expect(await statusesOf(`/api/analytics/models/${id}/problem-areas`, [owner, admin, foreign, student])).toEqual([
      200, 200, 403, 403,
    ]);
  },
);

When('uživatel {string} otevře přehled svého testovacího kvízu', async ({ page, context, results }, user: TestUser) => {
  await useSession(context, user);
  await open(page, `/quizzes/${results.quiz.id}/results`);
  await expect(page.getByRole('table', { name: t('quiz-results:overview.distribution.caption') })).toBeVisible();
});

Then('přehled má „Kvalitu otázek“ se dvěma otázkami a s hlášením, že je málo studentů', async ({ page }) => {
  const table = page.getByRole('table', { name: t('quiz-results:overview.quality.caption') });
  await expect(table).toBeVisible();
  // header + 2 questions; one student is below the 10 of the discrimination (AN-020)
  await expect(table.getByRole('row')).toHaveCount(3);
  await expect(
    table.getByText(t('quiz-results:overview.quality.needsStudents').replace('{count, number}', '10')),
  ).toHaveCount(2);
});

Then('přehled u „Studia a výsledku“ hlásí, že je zatím málo dat', async ({ page }) => {
  const heading = page.getByRole('heading', { level: 2, name: t('quiz-results:overview.study.title') });
  await expect(heading).toBeVisible();
  await expect(page.getByText(t('quiz-results:overview.study.notEnough'))).toBeVisible();
  await expect(page.getByRole('table', { name: t('quiz-results:overview.study.caption') })).toHaveCount(0);
});

Then(
  'porovnání studia a výsledku přes API vidí {string} a {string}, ale {string} a student {string} dostanou 403 a bez dat nic neprozradí',
  async ({ results }, owner: TestUser, admin: TestUser, foreign: TestUser, student: TestUser) => {
    const path = `/api/analytics/quizzes/${results.quiz.id}/study-impact`;
    expect(await statusesOf(path, [owner, admin, foreign, student])).toEqual([200, 200, 403, 403]);
    const api = await apiAs(owner);
    try {
      const body = (await (await api.get(path)).json()) as { readers: unknown; others: unknown; chapterId: string };
      // AN-029: groups below 5 students come as null, both of them
      expect(body.readers).toBeNull();
      expect(body.others).toBeNull();
      expect(body.chapterId).toBe(results.chapter.id);
    } finally {
      await api.dispose();
    }
  },
);
