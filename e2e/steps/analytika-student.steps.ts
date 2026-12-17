// Steps of features/analytika-student.feature (AN-6). Texts by "<namespace>:<key>" of the cs catalogs (lib/texts.ts).
// NOT RUN locally (no stack): written to typecheck and lint, to be verified by the first CI run.
import { expect } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import type { TestUser } from '../lib/keycloak';
import { settle } from '../lib/routes';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';
import { test } from './kvizy-vysledky.steps';

const { When, Then } = createBdd(test);
const t = (ref: string) => catalogText(ref);
const SUMMARY = '/api/analytics/me/summary';

/** The summary requests of the page, recorded from before it loads (a Playwright page listener per scenario). */
const asked = new WeakMap<object, string[]>();

When('uživatel {string} otevře svůj profil', async ({ page, context }, user: TestUser) => {
  await useSession(context, user);
  const urls: string[] = [];
  asked.set(page, urls);
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === SUMMARY) urls.push(request.url());
  });
  await page.goto('/profile');
  await settle(page);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});

Then('profil ukazuje „Moje studium“ s částmi čtení a výsledků', async ({ page }) => {
  const study = page.getByRole('region', { name: t('shell:profile.study.title') });
  await expect(study).toBeVisible();
  await expect(study.getByRole('region', { name: t('shell:profile.study.reading.title') })).toBeVisible();
  await expect(study.getByRole('region', { name: t('shell:profile.study.tips.title') })).toBeVisible();
  await expect(study.getByRole('region', { name: t('shell:profile.study.results.title') })).toBeVisible();
});

Then('žádost o shrnutí studia nenesla žádný parametr', async ({ page }) => {
  await expect.poll(() => asked.get(page)?.length ?? 0).toBeGreaterThan(0);
  for (const url of asked.get(page)!) expect([...new URL(url).searchParams.keys()]).toEqual([]);
});

Then('profil nemá sekci „Moje studium“ a shrnutí se nevyžádalo', async ({ page }) => {
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('region', { name: t('shell:profile.study.title') })).toHaveCount(0);
  expect(asked.get(page) ?? []).toEqual([]);
});
