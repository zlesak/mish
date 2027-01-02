// Steps of features/prohlidka.feature (#456): the guided tour in the real UI. Texts by "<namespace>:<key>" of the cs
// catalogs (lib/texts.ts); waits on what the page shows, never on fixed sleeps. The tour writes no data, so the
// scenarios need no seed of their own (the teacher's last step points at her chapters: the seeded chapter is hers).
import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { settle } from '../lib/routes';
import { accountItem, openAccountMenu } from '../lib/session';
import { catalogText, texts } from '../lib/texts';
import { test } from './prihlaseni.steps';

const { Given, When, Then } = createBdd(test);
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const t = (key: string) => catalogText(`shell:${key}`);
const tour = texts.tour;

const offer = (page: Page): Locator => page.getByRole('region', { name: tour.offer.title });
const step = (page: Page, title: string): Locator => page.getByRole('dialog', { name: title });
const ACCOUNT = texts.shell.account.signedInAs.split('{name}')[0]!;
const accountButton = (page: Page): Locator => page.getByRole('banner').getByRole('button', { name: ACCOUNT });
/** The scenarios that start the tour from the menu sign in as one of these. */
const ACCOUNT_OF = 'alice|bart|carol|erik';

type TourStepCheck = { id: keyof typeof tour.steps; path: string; target?: string };

/** The teacher's tour (apps/shell/src/tour/definitions.ts): the intro, then the main navigation from left to right. */
const TEACHER_STEPS: TourStepCheck[] = [
  { id: 'welcome', path: '/dashboard' },
  { id: 'nav', path: '/dashboard', target: 'nav' },
  { id: 'account', path: '/dashboard', target: 'account' },
  { id: 'models', path: '/models', target: 'models-create' },
  { id: 'search', path: '/models', target: 'search' },
  { id: 'chapters', path: '/chapters', target: 'chapters-create' },
  { id: 'quizzes', path: '/quizzes', target: 'quizzes-create' },
  { id: 'groups', path: '/courses/groups', target: 'groups-create' },
  { id: 'courses', path: '/courses', target: 'courses-create' },
  { id: 'sharing', path: '/chapters', target: 'chapters-list' },
];

/**
 * The student's tour: the intro, then the student's pages. No step may be skipped: the seed publishes three models (a student lists every published model) and two chapters and two quizzes
 * readable by everyone, so none of the listings the steps point at is empty for erik (in no group).
 */
const STUDENT_STEPS: TourStepCheck[] = [
  { id: 'welcome', path: '/dashboard' },
  { id: 'nav', path: '/dashboard', target: 'nav' },
  { id: 'account', path: '/dashboard', target: 'account' },
  { id: 'myCourses', path: '/courses', target: 'courses-join' },
  { id: 'reading', path: '/chapters', target: 'chapters-list' },
  { id: 'model3d', path: '/models', target: 'models-list' },
  { id: 'quizStart', path: '/quizzes', target: 'quizzes-list' },
  { id: 'myResults', path: '/quizzes/results' },
];
/** The tour of an administrator without `teacher`: the intro, then "Správa", all chapters and all groups. */
const ADMIN_STEPS: TourStepCheck[] = [
  ...STUDENT_STEPS.slice(0, 3),
  { id: 'adminTasks', path: '/dashboard', target: 'admin-tasks' },
  { id: 'adminContent', path: '/chapters', target: 'chapters-list' },
  { id: 'adminGroups', path: '/courses/groups' },
];
const TOURS: Record<string, TourStepCheck[]> = { studenta: STUDENT_STEPS, administrátorky: ADMIN_STEPS };

/** "Krok X z Y" of the catalogue. */
const progressText = (current: number, total: number) =>
  catalogText('tour:progress').replace('{current}', String(current)).replace('{total}', String(total));

/**
 * The step is shown as it should be: a non-modal dialog with the focus in it (announced), "Krok X z Y" and its text as
 * the description (the progress is announced with every step, #474), and the right target highlighted.
 */
async function expectStep(page: Page, dialog: Locator, step: TourStepCheck, current: number, total: number) {
  const { id, path, target } = step;
  await expect(dialog, id).toBeVisible();
  await expect.poll(() => new URL(page.url()).pathname, id).toBe(path);
  await expect(dialog).not.toHaveAttribute('aria-modal', 'true');
  await expect(dialog).toBeFocused();
  await expect(dialog).toContainText(progressText(current, total));
  await expect(dialog).toHaveAccessibleDescription(`${progressText(current, total)} ${tour.steps[id].body}`);
  if (target) await expect(page.locator(`[data-tour="${target}"][data-tour-active]`), id).toHaveCount(1);
  else await expect(page.locator('[data-tour-active]'), id).toHaveCount(0);
}

/**
 * Playwright's Firefox build crashes the page ("Page crashed") while axe-core runs on these screens: the bug
 * prehled.steps.ts, skupiny.steps.ts and acceptance-v11.md record (FIX-firefox-crash in M3). Full CI of #473 crashed it
 * on /dashboard and, after that page was skipped, on the next pages of the walks too. Firefox skips axe in the tour;
 * Chromium and WebKit check every step, and Firefox still walks every step and checks the rest.
 */
async function expectNoAxeViolations(page: Page, what: string) {
  if (page.context().browser()?.browserType().name() === 'firefox') return;
  const { violations } = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(
    violations.map((v) => `${v.impact} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
    what,
  ).toEqual([]);
}

Then('přehled nabízí prohlídku systému a ta se sama nespustila', async ({ page }) => {
  await settle(page);
  await expect(offer(page)).toBeVisible();
  await expect(offer(page).getByRole('button', { name: tour.offer.start })).toBeVisible();
  // #878: the two buttons do not touch, beside each other or one under the other.
  const [first, second] = await Promise.all(
    [tour.offer.dismiss, tour.offer.start].map(
      async (name) => (await offer(page).getByRole('button', { name }).boundingBox())!,
    ),
  );
  // Either may be the first: on a phone the cross that declines stands at the end of the line.
  const gap = (a: NonNullable<typeof first>, b: NonNullable<typeof first>) =>
    Math.max(b.x - (a.x + a.width), b.y - (a.y + a.height));
  expect(Math.max(gap(first!, second!), gap(second!, first!))).toBeGreaterThanOrEqual(4);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

When('na přehledu prohlídku spustí', async ({ page }) => {
  await offer(page).getByRole('button', { name: tour.offer.start }).click();
});

Then(
  'projde všechny kroky prohlídky učitele po hlavní navigaci a každý krok je bez porušení přístupnosti',
  async ({ page }) => {
    for (const [index, check] of TEACHER_STEPS.entries()) {
      const { id } = check;
      const dialog = step(page, tour.steps[id].title);
      await expectStep(page, dialog, check, index + 1, TEACHER_STEPS.length);
      await expectNoAxeViolations(page, `step ${id}`);
      const last = index === TEACHER_STEPS.length - 1;
      await dialog.getByRole('button', { name: last ? tour.finish : tour.next }).click();
    }
  },
);

Then('po dokončení prohlídka zmizí a přehled ji už nenabízí', async ({ page }) => {
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('[data-tour-active]')).toHaveCount(0);
  await page.goto('/dashboard');
  await settle(page);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(offer(page)).toHaveCount(0);
});

When('nabídku prohlídky odmítne', async ({ page }) => {
  await offer(page).getByRole('button', { name: tour.offer.dismiss }).click();
});

Then('přehled prohlídku nenabízí', async ({ page }) => {
  await settle(page);
  // The offer appears only after the tour's code has loaded: wait for that request to be over (networkidle), then check.
  await expect(offer(page)).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

When('v nabídce účtu zvolí prohlídku systému', async ({ page }) => {
  await settle(page);
  const menu = await openAccountMenu(page, new RegExp(ACCOUNT_OF, 'i'));
  await accountItem(menu, t('account.tour')).click();
});

Then('prohlídka začne uvítáním na přehledu a uvítání je bez porušení přístupnosti', async ({ page }) => {
  const dialog = step(page, tour.steps.welcome.title);
  await expect(dialog).toBeVisible();
  await expect.poll(() => new URL(page.url()).pathname).toBe('/dashboard');
  await expect(dialog).toBeFocused();
  // #482: the welcome can come while the overview is still its loading page (PageLoading, an h1 "Načítám…" of its own)
  // or, the router navigating in a transition, while the previous page is still shown. First the overview's h1,
  // then settle() (#483: the shell shows this URL and no placeholder is left, the blocks' Skeletons included), so axe
  // checks the welcome over the loaded overview. Ending the tour on the loading page is covered by
  // apps/shell/tests/tour/TourHost.remount.test.tsx.
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.shell.nav.dashboard);
  await settle(page);
  await expectNoAxeViolations(page, 'welcome');
});

When('v prohlídce stiskne Escape', async ({ page }) => {
  await page.keyboard.press('Escape');
});

Then('prohlídka skončí a fokus je zpátky na tlačítku účtu', async ({ page }) => {
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(accountButton(page)).toBeFocused();
});

Then('projde kroky prohlídky {string} a každý krok je bez porušení přístupnosti', async ({ page }, who: string) => {
  const steps = TOURS[who];
  if (!steps) throw new Error(`no tour for "${who}"`);
  for (const [index, check] of steps.entries()) {
    const { id } = check;
    const dialog = step(page, tour.steps[id].title);
    await expectStep(page, dialog, check, index + 1, steps.length);
    await expectNoAxeViolations(page, `step ${id}`);
    const last = index === steps.length - 1;
    await dialog.getByRole('button', { name: last ? tour.finish : tour.next }).click();
  }
});

// #474: a phone, where the navigation and the account are behind the header's menu button (#655): their steps point at
// it. The cookie notice is up (the warm-up session carries cookies only, nothing in localStorage). 320 × 568 is the
// smallest 320 px phone (iPhone SE 1st gen); 320 × 800 the size the other 320 px scenarios use.
const PHONES = [
  { width: 320, height: 800 },
  { width: 320, height: 568 },
];

Given('na telefonu otevře stránku {string}', async ({ page }, path: string) => {
  await page.setViewportSize(PHONES[0]!);
  await page.goto(path);
});

/** As the page opens, without scrolling: the offer and both its buttons are in view and clear of the fixed notice. */
async function expectOfferClearOfNotice(page: Page, what: string) {
  await settle(page);
  const notice = page.getByRole('region', { name: texts.shell.cookies.label });
  await expect(notice, what).toBeVisible();
  await expect(offer(page), what).toBeVisible();
  expect(await page.evaluate(() => window.scrollY), what).toBe(0);
  const bar = await notice.boundingBox();
  if (!bar) throw new Error('the cookie notice has no box');
  const buttons = [
    offer(page).getByRole('button', { name: tour.offer.start }),
    offer(page).getByRole('button', { name: tour.offer.dismiss }),
  ];
  for (const part of [offer(page), ...buttons]) {
    await expect(part, what).toBeInViewport({ ratio: 1 });
    const box = await part.boundingBox();
    if (!box) throw new Error('the offer has no box');
    expect(box.y + box.height, `${what}: the offer ends above the cookie notice`).toBeLessThanOrEqual(bar.y);
  }
  for (const button of buttons) {
    // The element a press at the button's centre lands on is the button (or inside it), not the notice.
    const hit = await button.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const at = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return at !== null && element.contains(at);
    });
    expect(hit, `${what}: a press on the button reaches it`).toBe(true);
    // Operable: Playwright checks the point it would click is not covered.
    await button.click({ trial: true });
  }
}

Then('nabídku prohlídky nezakrývá informace o cookies a jde ovládat', async ({ page }) => {
  const path = new URL(page.url()).pathname;
  for (const [at, phone] of PHONES.entries()) {
    if (at > 0) {
      await page.setViewportSize(phone);
      await page.goto(path);
    }
    await expectOfferClearOfNotice(page, `${phone.width}×${phone.height}`);
  }
});

Then('projde prohlídku učitele na telefonu a „Krok X z Y“ počítá všechny kroky tam i zpátky', async ({ page }) => {
  const total = TEACHER_STEPS.length;
  for (const [index, check] of TEACHER_STEPS.entries()) {
    const dialog = step(page, tour.steps[check.id].title);
    await expectStep(page, dialog, check, index + 1, total);
    if (index < total - 1) await dialog.getByRole('button', { name: tour.next }).click();
  }
  // The last step says it is the last: Dokončit, no Další.
  const last = step(page, tour.steps[TEACHER_STEPS[total - 1]!.id].title);
  await expect(last.getByRole('button', { name: tour.next })).toHaveCount(0);
  await expect(last.getByRole('button', { name: tour.finish })).toBeVisible();
  // Back over the pages to the welcome: the same numbers on the way back.
  for (let index = total - 2; index >= 0; index -= 1) {
    const from = step(page, tour.steps[TEACHER_STEPS[index + 1]!.id].title);
    await from.getByRole('button', { name: tour.back }).click();
    const check = TEACHER_STEPS[index]!;
    await expectStep(page, step(page, tour.steps[check.id].title), check, index + 1, total);
  }
  const welcome = step(page, tour.steps.welcome.title);
  await expect(welcome.getByRole('button', { name: tour.back })).toHaveCount(0);
  await welcome.getByRole('button', { name: tour.close }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});
