// Steps of features/hledani.feature (SRC-007, SRC-008; #462: the chapters listing has one search, and it is full
// text): each scenario makes alice's published chapter and draft through the API (lib/search.ts), waits for the
// search projection, and deletes both afterwards; the personas use the real UI. Texts by "<namespace>:<key>" of the
// cs catalogs (lib/texts.ts).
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
const data = (fixture: Fixture): SearchScenario => {
  if (!fixture.data) throw new Error('the scenario has no chapters: its Given step makes them');
  return fixture.data;
};
/** The names of the chapters in the listing's rows (each row's title is an h2 link). */
const rowNames = (page: Page) => page.getByRole('main').getByRole('heading', { level: 2 });

async function switchTo(context: BrowserContext, user: TestUser) {
  await context.clearCookies();
  await useSession(context, user);
}

async function searchListing(page: Page, context: BrowserContext, user: TestUser, typed: string) {
  await switchTo(context, user);
  await page.goto('/chapters');
  await settle(page);
  const search = page.getByRole('searchbox', { name: t('chapters:list.filters.search') });
  // #462: the field says it looks in the text of the chapters too; there is no other switch next to it.
  await expect(search).toHaveAttribute('placeholder', t('chapters:list.filters.searchPlaceholder'));
  await expect(page.getByRole('search').getByRole('checkbox')).toHaveCount(0);
  await search.fill(typed);
  await expect(page).toHaveURL(new RegExp(`q=${typed}`));
}

Given(
  'učitelka {string} má publikovanou kapitolu a koncept se stejným slovem v textu',
  async ({ search }, _t: string) => {
    await search.make();
  },
);

When(
  'student {string} ve výpisu kapitol hledá to slovo bez diakritiky',
  async ({ page, context, search }, user: TestUser) => {
    await searchListing(page, context, user, data(search).typed);
  },
);

When(
  'učitelka {string} ve výpisu kapitol hledá to slovo bez diakritiky',
  async ({ page, context, search }, user: TestUser) => {
    await searchListing(page, context, user, data(search).typed);
  },
);

Then('ve výpisu vidí jen publikovanou kapitolu', async ({ page, search }) => {
  const { published, written } = data(search);
  // SRC-007: found by its text alone, the name does not contain the word.
  expect(published.name.toLowerCase()).not.toContain(written.toLowerCase());
  await expect(rowNames(page)).toHaveText([published.name]);
});

Then('koncept ve výpisu není', async ({ page, search }) => {
  const { draft, draftOnly } = data(search);
  await expect(page.getByText(draft.name)).toHaveCount(0);
  await expect(page.getByText(draftOnly)).toHaveCount(0);
});

When('otevře nalezenou kapitolu', async ({ page, search }) => {
  await page.getByRole('link', { name: data(search).published.name }).click();
});

Then('je ve čtečce té kapitoly', async ({ page, search }) => {
  const { published } = data(search);
  await expect(page).toHaveURL(new RegExp(`/chapters/${published.id}`));
  await expect(page.getByRole('heading', { level: 1, name: published.name })).toBeVisible();
});

Then('ve výpisu vidí obě kapitoly', async ({ page, search }) => {
  const { draft, published } = data(search);
  await expect(rowNames(page)).toHaveText([draft.name, published.name].sort((a, b) => a.localeCompare(b, 'cs')));
});

When('zvolí zobrazit jen své koncepty', async ({ page }) => {
  await page
    .getByRole('group', { name: t('chapters:list.filters.scope.label') })
    .getByRole('button', { name: t('chapters:list.filters.scope.mineDrafts') })
    .click();
  await expect(page).toHaveURL(/scope=mine-drafts/u);
});

Then('ve výpisu vidí jen koncept', async ({ page, search }) => {
  const { draft, typed } = data(search);
  // The search stays and the filter narrows its result (SRC-007: the other filters still apply).
  await expect(page).toHaveURL(new RegExp(`q=${typed}`));
  await expect(rowNames(page)).toHaveText([draft.name]);
});

// Playwright's Firefox build crashed the page ("Page crashed") while axe-core ran on this feature (full-ci runs
// 49317430428 and 49317109247, 14. 12. 2026), the same browser bug as FIX-firefox-crash (skupiny.steps.ts,
// modely-verze.steps.ts). Chromium and WebKit keep the check; Firefox still runs the rest of the scenarios.
Then('na výpisu kapitol není vážný problém přístupnosti', async ({ page, browserName, search }) => {
  if (browserName === 'firefox') return;
  await expect(rowNames(page)).toHaveText([data(search).published.name]);
  const { violations } = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
});
