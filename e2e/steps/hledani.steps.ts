// Steps of features/hledani.feature (PV-11, #53; SRC-022…024): each scenario makes alice's published chapter and
// draft through the API (lib/search.ts), waits for the search projection, and deletes both afterwards; the personas
// use the real UI. Texts by "<namespace>:<key>" of the cs catalogs (lib/texts.ts).
import AxeBuilder from '@axe-core/playwright';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { createBdd, test as base } from 'playwright-bdd';
import { apiAs } from '../lib/api';
import type { TestUser } from '../lib/keycloak';
import { settle } from '../lib/routes';
import { disposeSearchScenario, searchScenario, whenIndexed, type SearchScenario } from '../lib/search';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

interface Fixture {
  data?: SearchScenario;
  make: () => Promise<SearchScenario>;
}

const test = base.extend<{ search: Fixture }>({
  search: [
    // eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies by destructuring
    async ({}, use) => {
      const alice = await apiAs('alice');
      const fixture: Fixture = {
        make: async () => {
          fixture.data = await searchScenario(alice);
          await whenIndexed(alice, fixture.data);
          return fixture.data;
        },
      };
      try {
        await use(fixture);
      } finally {
        await disposeSearchScenario(alice, fixture.data);
        await alice.dispose();
      }
    },
    { timeout: 120_000 },
  ],
});
export { test };

const { Given, When, Then } = createBdd(test);
const t = (ref: string) => catalogText(ref);
/** An ICU message with plain `{name}` and `{name, number}` arguments filled in (no plural in these). */
const fill = (template: string, values: Record<string, string | number>) =>
  template.replace(/\{(\w+)(?:, number)?\}/gu, (_, key: string) => String(values[key]));
const data = (fixture: Fixture): SearchScenario => {
  if (!fixture.data) throw new Error('the scenario has no chapters: its Given step makes them');
  return fixture.data;
};
const results = (page: Page) => page.getByRole('region', { name: t('chapters:contentSearch.title') });

async function switchTo(context: BrowserContext, user: TestUser) {
  await context.clearCookies();
  await useSession(context, user);
}

async function searchInContent(page: Page, context: BrowserContext, user: TestUser, typed: string) {
  await switchTo(context, user);
  await page.goto('/chapters');
  await settle(page);
  await page.getByRole('searchbox', { name: t('chapters:list.filters.search') }).fill(typed);
  await expect(page).toHaveURL(new RegExp(`hledat=${typed}`));
  await page.getByRole('checkbox', { name: t('chapters:contentSearch.toggle') }).check();
  await expect(page).toHaveURL(/obsah=1/u);
  await expect(results(page)).toBeVisible();
}

Given(
  'učitelka {string} má publikovanou kapitolu a koncept se stejným slovem v textu',
  async ({ search }, _t: string) => {
    await search.make();
  },
);

When(
  'student {string} ve výpisu kapitol hledá to slovo bez diakritiky v obsahu',
  async ({ page, context, search }, user: TestUser) => {
    await searchInContent(page, context, user, data(search).typed);
  },
);

When(
  'učitelka {string} ve výpisu kapitol hledá to slovo bez diakritiky v obsahu',
  async ({ page, context, search }, user: TestUser) => {
    await searchInContent(page, context, user, data(search).typed);
  },
);

Then('vidí jen publikovanou kapitolu s úryvkem, ve kterém je slovo zvýrazněné', async ({ page, search }) => {
  const { published, written } = data(search);
  const box = results(page);
  await expect(box.getByRole('heading', { level: 3 })).toHaveText([published.name]);
  // SRC-023: the original word (with its diacritics) is the highlight, drawn as <mark> from offsets
  await expect(box.locator('mark')).toHaveText([written]);
});

Then('text konceptu ve výsledcích není', async ({ page, search }) => {
  const { draft, draftOnly } = data(search);
  await expect(results(page).getByText(draft.name)).toHaveCount(0);
  await expect(page.getByText(draftOnly)).toHaveCount(0);
});

When('otevře úryvek', async ({ page, search }) => {
  const { written } = data(search);
  await results(page)
    .getByRole('link', { name: new RegExp(written) })
    .click();
});

Then('je čtečka na druhé podkapitole a hledání v kapitole ukazuje první výskyt slova', async ({ page, search }) => {
  const { published, subchapterIds, typed } = data(search);
  await expect(page).toHaveURL(
    new RegExp(`/chapters/${published.id}\\?podkapitola=${subchapterIds[1]}&hledat=${typed}`),
  );
  await expect(page.getByRole('heading', { level: 1, name: published.name })).toBeVisible();
  await page.getByRole('button', { name: t('chapters:reader.toc.open') }).click();
  await expect(page.getByRole('searchbox', { name: t('chapters:reader.search.label') })).toHaveValue(typed);
  await expect(
    page.getByRole('status').filter({ hasText: fill(t('chapters:reader.search.at'), { index: 1, count: 1, step: 2 }) }),
  ).toBeVisible();
  // The occurrence is painted (CSS Custom Highlight API, as the reader's own search).
  expect(
    await page.evaluate(() =>
      (CSS as unknown as { highlights: Map<string, unknown> }).highlights.has('mish-chapter-search'),
    ),
  ).toBe(true);
});

Then('vidí obě kapitoly a úryvek konceptu nese jeho vlastní slovo', async ({ page, search }) => {
  const { draft, published, draftOnly } = data(search);
  const box = results(page);
  await expect(box.getByRole('heading', { level: 3 })).toHaveText(
    [draft.name, published.name].sort((a, b) => a.localeCompare(b, 'cs')),
  );
  await expect(box.getByText(draftOnly, { exact: false })).toBeVisible();
});

// Playwright's Firefox build crashes the page ("Page crashed") while axe-core runs on these results (full-ci runs
// 49317430428 and 49317109247, 14. 12. 2026), the same browser bug as FIX-firefox-crash (skupiny.steps.ts,
// modely-verze.steps.ts). Chromium and WebKit keep the check; Firefox still runs the rest of the scenarios.
Then('na výsledcích hledání není vážný problém přístupnosti', async ({ page, browserName }) => {
  if (browserName === 'firefox') return;
  await expect(results(page).locator('mark').first()).toBeVisible();
  const { violations } = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
});
