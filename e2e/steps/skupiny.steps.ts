// Steps of features/skupiny.feature (V11-8, #120): a published chapter and a group name per scenario (cleaned up
// through the API), and the UI of the group pages and of the "Zpřístupnění" panel, one persona after another in one page.
// #457: the group pages are part of the module Kurzy (/courses/groups, /courses/join), reached from the course listing.
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { createBdd, test as base } from 'playwright-bdd';
import { apiAs, createChapterViaApi, deleteChapterViaApi } from '../lib/api';
import { createPublishedCourse, deleteCourseViaApi } from '../lib/courses';
import { grantOnlyToGroup, seedGroup, signInViaApi } from '../lib/groups';
import type { TestUser } from '../lib/keycloak';
import { readSeed } from '../lib/seed';
import { settle } from '../lib/routes';
import { useSession } from '../lib/session';
import { catalogText, formatText } from '../lib/texts';

interface Scenario {
  chapter: { id: string; name: string; version: number };
  groupName: string;
  groupId?: string;
  code?: string;
  /** The course of the course scenario, and the empty group its chapter's own grant goes to. */
  course?: { id: string; name: string };
  emptyGroupId?: string;
}

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

const test = base.extend<{ scenario: Scenario }>({
  scenario: [
    // eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies by destructuring
    async ({}, use) => {
      const modelId = readSeed().model;
      if (!modelId) throw new Error('no seeded model: run the warm-up project first (lib/seed.ts)');
      const run = randomUUID().slice(0, 8);
      const alice = await apiAs('alice');
      // The students are known to the API once they have made a request (R61: only known users are found).
      for (const student of ['bart', 'erik'] as const) {
        const api = await apiAs(student);
        await signInViaApi(api);
        await api.dispose();
      }
      const name = `Kapitola skupin ${run} (e2e)`;
      const created = await createChapterViaApi(alice, { name, modelId });
      const published = await alice.post(`/api/chapters/${created.id}/publish`, {
        data: { version: created.version, access: { audience: 'all-authenticated' } },
      });
      if (!published.ok()) throw new Error(`publish chapter: ${published.status()} ${await published.text()}`);
      const scenario: Scenario = {
        chapter: { id: created.id, name, version: created.version },
        groupName: `Skupina ${run} (e2e)`,
      };
      try {
        await use(scenario);
      } finally {
        if (scenario.course) await deleteCourseViaApi(alice, scenario.course.id).catch(() => undefined);
        if (scenario.groupId) await alice.delete(`/api/groups/${scenario.groupId}`).catch(() => undefined);
        if (scenario.emptyGroupId) await alice.delete(`/api/groups/${scenario.emptyGroupId}`).catch(() => undefined);
        const current = (await (await alice.get(`/api/chapters/${created.id}`)).json()) as { version: number };
        await deleteChapterViaApi(alice, { id: created.id, version: current.version }).catch(() => undefined);
        await alice.dispose();
      }
    },
    { timeout: 120_000 },
  ],
});
export { test };

const { Given, When, Then } = createBdd(test);
const t = (ref: string) => catalogText(ref);

/** Signs `user` in on this page: their warm-up session replaces the previous persona's cookies. */
async function switchTo(context: BrowserContext, user: TestUser) {
  await context.clearCookies();
  await useSession(context, user);
}
async function open(page: Page, path: string) {
  await page.goto(path);
  await settle(page);
}
// `exact`: the empty group of the course scenario is named "Prázdná <group>", so a substring match finds two options.
async function choose(page: Page, label: string, option: string, exact = false) {
  await page.getByRole('button', { name: new RegExp(label) }).click();
  await page.getByRole('option', { name: option, exact }).click();
}
async function axeClean(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
}

Given('učitel {string} má vlastní publikovanou kapitolu', async ({ context }, user: TestUser) => {
  await switchTo(context, user);
});

// #1060: by the item of the main navigation, not by typing the URL.
When('v hlavní navigaci zvolí Skupiny a založí tam skupinu', async ({ page, scenario }) => {
  await open(page, '/courses');
  const nav = page.getByRole('navigation', { name: t('shell:nav.label') });
  await nav.getByRole('link', { name: t('shell:nav.groups'), exact: true }).click();
  await expect(page).toHaveURL(/\/courses\/groups$/);
  await expect(nav.locator('[aria-current="page"]')).toHaveText(t('shell:nav.groups'));
  await expect(page.getByRole('heading', { level: 1, name: t('groups:list.title') })).toBeVisible();
  await page.getByRole('button', { name: t('groups:list.create.open') }).click();
  await page.getByLabel(new RegExp(t('groups:list.create.name'))).fill(scenario.groupName);
  await page.getByRole('button', { name: t('groups:list.create.submit') }).click();
  await expect(page).toHaveURL(/\/courses\/groups\/[A-Za-z0-9_-]+$/);
  scenario.groupId = new URL(page.url()).pathname.split('/').pop()!;
  await expect(page.getByRole('heading', { level: 1, name: scenario.groupName })).toBeVisible();
});

When('přidá do skupiny studenta {string}', async ({ page }, login: string) => {
  await page.getByLabel(t('groups:detail.add.label')).fill(login);
  const hit = page
    .getByRole('list', { name: t('groups:detail.add.results') })
    .getByRole('listitem')
    .filter({
      hasText: formatText(t('groups:detail.members.login'), { login }),
    });
  await hit.getByRole('button', { name: /^Přidat do skupiny/ }).click();
  const members = page.getByRole('list', { name: t('groups:detail.members.list') });
  await expect(members).toContainText(formatText(t('groups:detail.members.login'), { login }));
});

When(
  'v detailu kapitoly odebere zpřístupnění všem přihlášeným a zpřístupní ji jen té skupině',
  async ({ page, scenario }) => {
    await open(page, `/chapters/${scenario.chapter.id}`);
    const panel = page.getByRole('region', { name: t('access:title') });
    await panel
      .getByRole('button', { name: /^Odebrat zpřístupnění: / })
      .first()
      .click();
    const dialog = page.getByRole('alertdialog', { name: t('access:remove.title') });
    await expect(dialog).toContainText(t('access:remove.text'));
    await dialog.getByRole('button', { name: t('access:remove.confirm') }).click();
    await expect(dialog).toBeHidden();
    // Nobody can read it now: the panel warns.
    await expect(panel.getByText(t('access:warning.title'))).toBeVisible();

    await panel.getByRole('button', { name: t('access:add.title') }).click();
    await choose(page, t('access:add.kind'), t('access:add.kinds.group'));
    await choose(page, t('access:add.group.label'), scenario.groupName);
    await panel.getByRole('button', { name: t('access:add.submit') }).click();
    await expect(panel.getByRole('list', { name: t('access:list') })).toContainText(
      t('access:target.group').replace('{name}', scenario.groupName),
    );
    await expect(panel.getByText(t('access:warning.title'))).toBeHidden();
  },
);

Then('student {string} kapitolu vidí', async ({ page, context, scenario }, user: TestUser) => {
  await switchTo(context, user);
  await open(page, `/chapters/${scenario.chapter.id}`);
  await expect(page.getByRole('heading', { level: 1, name: scenario.chapter.name })).toBeVisible();
  // A student never gets the panel.
  await expect(page.getByRole('heading', { name: t('access:title') })).toHaveCount(0);
});

Then('student {string} kapitolu nevidí', async ({ page, context, scenario }, user: TestUser) => {
  await switchTo(context, user);
  await open(page, `/chapters/${scenario.chapter.id}`);
  await expect(page.getByRole('heading', { level: 1, name: t('common:unavailable.title') })).toBeVisible();
  await expect(page.getByText(t('common:unavailable.text'))).toBeVisible();
});

When('učitel {string} vygeneruje skupině kód pro zápis', async ({ page, context, scenario }, user: TestUser) => {
  await switchTo(context, user);
  await open(page, `/courses/groups/${scenario.groupId}`);
  await page.getByRole('button', { name: t('groups:detail.code.generate') }).click();
  const shown = page.getByRole('alertdialog').getByText(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  await expect(shown).toBeVisible();
  scenario.code = ((await shown.textContent()) ?? '').trim();
  expect(scenario.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
});

// #457, #863: "Zapsat se kódem" is a button of the course listing that opens a dialog over it.
When(
  'student {string} se v Kurzech zapíše tím kódem v okně Zapsat se kódem',
  async ({ page, context, scenario }, user: TestUser) => {
    await switchTo(context, user);
    await open(page, '/courses');
    // The page's action; an empty listing offers the same button in its empty state as well (#663).
    await page
      .getByRole('button', { name: t('courses:list.joinByCode'), exact: true })
      .first()
      .click();
    const dialog = page.getByRole('dialog', { name: t('groups:join.title') });
    await expect(dialog).toBeVisible();
    // As a student types it: lower case, with the hyphen.
    await page.getByLabel(new RegExp(t('groups:join.label'))).fill(scenario.code!.toLowerCase());
    await page.getByRole('button', { name: t('groups:join.submit'), exact: true }).click();
    await expect(page.getByText(t('groups:join.done').replace('{name}', scenario.groupName))).toBeVisible();
    await dialog.getByRole('button', { name: t('groups:join.toCourses') }).click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/\/courses(\?.*)?$/);
  },
);

Given(
  'učitel {string} má vlastní publikovaný kurz, jehož kapitolu žádný student sám číst nesmí',
  async ({ context, scenario }, user: TestUser) => {
    const api = await apiAs(user);
    try {
      // The chapter's own grant goes to an empty group: a student reads it only through the course (CRS-027).
      const empty = await seedGroup(api, `Prázdná ${scenario.groupName}`);
      scenario.emptyGroupId = empty.id;
      await grantOnlyToGroup(api, scenario.chapter.id, empty.id);
      const name = `Kurz ${scenario.groupName}`;
      const course = await createPublishedCourse(api, name, [scenario.chapter.id]);
      scenario.course = { id: course.id, name };
    } finally {
      await api.dispose();
    }
    await switchTo(context, user);
  },
);

When('v editoru kurzu zpřístupní kurz té skupině', async ({ page, scenario }) => {
  await open(page, `/courses/${scenario.course!.id}/edit`);
  await page.getByRole('button', { name: t('courses:access.add') }).click();
  await choose(page, t('access:add.kind'), t('access:add.kinds.group'));
  await choose(page, t('access:add.group.label'), scenario.groupName, true);
  await page.getByRole('button', { name: t('access:add.submit') }).click();
  await expect(page.getByRole('list', { name: t('courses:access.list') })).toContainText(
    t('courses:access.target.group').replace('{name}', scenario.groupName),
  );
});

/** The student's course listing ("Moje kurzy", CRS-030) after a fresh load. */
async function myCourses(page: Page) {
  await open(page, '/courses');
  const list = page.getByRole('list', { name: t('courses:list.mine') });
  const empty = page.getByRole('heading', { name: t('courses:list.empty.studentTitle') });
  await expect(list.or(empty).first()).toBeVisible();
  return list;
}

Then('student {string} ten kurz v Kurzech má', async ({ page, context, scenario }, user: TestUser) => {
  await switchTo(context, user);
  // The course's grant reaches its chapter through a consumer (CRS-027): visible within moments.
  await expect(async () => {
    const list = await myCourses(page);
    await expect(list.getByText(scenario.course!.name, { exact: true })).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 20_000, intervals: [500, 1_000, 2_000] });
});

Then('student {string} ten kurz v Kurzech nemá', async ({ page, context, scenario }, user: TestUser) => {
  await switchTo(context, user);
  await myCourses(page);
  await expect(page.getByText(scenario.course!.name, { exact: true })).toHaveCount(0);
});

// Playwright's Firefox build crashes the page ("Page crashed") while axe-core runs on these screens (Full CI of PR #225,
// 2. 12. 2026), the same browser bug as FIX-firefox-crash in M3. Chromium and WebKit keep the axe checks; Firefox still runs
// the rest of the groups scenarios.
Then(
  'na stránkách Skupiny, detailu skupiny a Zapsat se kódem není vážný problém přístupnosti',
  async ({ page, scenario, browserName }) => {
    if (browserName === 'firefox') return;
    await open(page, '/courses/groups');
    await expect(page.getByRole('list', { name: t('groups:list.listLabel') })).toBeVisible();
    await axeClean(page);
    await open(page, `/courses/groups/${scenario.groupId}`);
    await expect(page.getByRole('heading', { level: 1, name: scenario.groupName })).toBeVisible();
    await axeClean(page);
    await open(page, '/courses/join');
    await expect(page.getByRole('button', { name: t('groups:join.submit'), exact: true })).toBeVisible();
    await axeClean(page);
  },
);

Then(
  'v detailu kapitoly není vážný problém přístupnosti panelu Zpřístupnění',
  async ({ page, scenario, browserName }) => {
    if (browserName === 'firefox') return;
    await open(page, `/chapters/${scenario.chapter.id}`);
    const panel = page.getByRole('region', { name: t('access:title') });
    await expect(panel.getByRole('list', { name: t('access:list') })).toBeVisible();
    await panel.getByRole('button', { name: t('access:add.title') }).click();
    await expect(panel.getByRole('button', { name: t('access:add.submit') })).toBeVisible();
    await axeClean(page);
  },
);
