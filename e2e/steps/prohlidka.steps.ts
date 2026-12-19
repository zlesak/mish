// Steps of features/prohlidka.feature (#456): the guided tour in the real UI. Texts by "<namespace>:<key>" of the cs
// catalogs (lib/texts.ts); waits on what the page shows, never on fixed sleeps. The tour writes no data, so the
// scenarios need no seed of their own (the teacher's last step points at her chapters: the seeded chapter is hers).
import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { settle } from '../lib/routes';
import { catalogText, texts } from '../lib/texts';
import { test } from './prihlaseni.steps';

const { When, Then } = createBdd(test);
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const t = (key: string) => catalogText(`shell:${key}`);
const tour = texts.shell.tour;

const offer = (page: Page): Locator => page.getByRole('region', { name: tour.offer.title });
const step = (page: Page, title: string): Locator => page.getByRole('dialog', { name: title });
const ACCOUNT = texts.shell.account.signedInAs.split('{name}')[0]!;
const accountButton = (page: Page): Locator => page.getByRole('banner').getByRole('button', { name: ACCOUNT });

/** The teacher's tour (apps/shell/src/tour/definitions.ts): the intro, then the main navigation from left to right. */
const TEACHER_STEPS: { id: keyof typeof tour.steps; path: string; target?: string }[] = [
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

type TourStepCheck = { id: keyof typeof tour.steps; path: string; target?: string };

/**
 * The student's tour (an administrator without `teacher` gets it too): the intro, then the student's pages. No step may
 * be skipped: the seed publishes three models (a student lists every published model) and two chapters and two quizzes
 * readable by everyone, so none of the listings the steps point at is empty for erik (in no group) or carol (admin).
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
/** The administrator's extras on top of the student's tour. */
const ADMIN_STEPS: TourStepCheck[] = [
  ...STUDENT_STEPS,
  { id: 'adminContent', path: '/chapters', target: 'chapters-list' },
  { id: 'adminGroups', path: '/courses/groups' },
];
const TOURS: Record<string, TourStepCheck[]> = { studenta: STUDENT_STEPS, administrátorky: ADMIN_STEPS };

/**
 * Playwright's Firefox build crashes the page ("Page crashed") while axe-core runs on the overview, with or without the
 * tour (the bug prehled.steps.ts and acceptance-v11.md record; reproduced for #456 in the Linux Firefox of CI: axe on
 * /dashboard crashed with the tour's offer, its stylesheet and every `data-tour` element removed, and ran on every other
 * page of the tour). There Firefox skips axe; Chromium and WebKit check every step, and Firefox checks the steps on the
 * other pages.
 */
const FIREFOX_AXE_CRASHES = new Set(['/dashboard']);

async function expectNoAxeViolations(page: Page, what: string) {
  const engine = page.context().browser()?.browserType().name();
  if (engine === 'firefox' && FIREFOX_AXE_CRASHES.has(new URL(page.url()).pathname)) return;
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
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

When('na přehledu prohlídku spustí', async ({ page }) => {
  await offer(page).getByRole('button', { name: tour.offer.start }).click();
});

Then(
  'projde všechny kroky prohlídky učitele po hlavní navigaci a každý krok je bez porušení přístupnosti',
  async ({ page }) => {
    for (const [index, { id, path, target }] of TEACHER_STEPS.entries()) {
      const dialog = step(page, tour.steps[id].title);
      await expect(dialog, id).toBeVisible();
      await expect.poll(() => new URL(page.url()).pathname, id).toBe(path);
      // A non-modal dialog with the focus in it (announced), its text as the description.
      await expect(dialog).not.toHaveAttribute('aria-modal', 'true');
      await expect(dialog).toBeFocused();
      await expect(dialog).toHaveAccessibleDescription(tour.steps[id].body);
      await expect(dialog).toContainText(
        catalogText('shell:tour.progress')
          .replace('{current}', String(index + 1))
          .replace('{total}', String(TEACHER_STEPS.length)),
      );
      if (target) await expect(page.locator(`[data-tour="${target}"][data-tour-active]`), id).toHaveCount(1);
      else await expect(page.locator('[data-tour-active]'), id).toHaveCount(0);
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
  await accountButton(page).click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.getByRole('menuitem', { name: t('account.tour') }).click();
});

Then('prohlídka začne uvítáním na přehledu a uvítání je bez porušení přístupnosti', async ({ page }) => {
  const dialog = step(page, tour.steps.welcome.title);
  await expect(dialog).toBeVisible();
  await expect.poll(() => new URL(page.url()).pathname).toBe('/dashboard');
  await expect(dialog).toBeFocused();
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
  for (const [index, { id, path, target }] of steps.entries()) {
    const dialog = step(page, tour.steps[id].title);
    await expect(dialog, id).toBeVisible();
    await expect.poll(() => new URL(page.url()).pathname, id).toBe(path);
    await expect(dialog).not.toHaveAttribute('aria-modal', 'true');
    await expect(dialog).toBeFocused();
    await expect(dialog).toHaveAccessibleDescription(tour.steps[id].body);
    await expect(dialog).toContainText(
      catalogText('shell:tour.progress')
        .replace('{current}', String(index + 1))
        .replace('{total}', String(steps.length)),
    );
    if (target) await expect(page.locator(`[data-tour="${target}"][data-tour-active]`), id).toHaveCount(1);
    else await expect(page.locator('[data-tour-active]'), id).toHaveCount(0);
    await expectNoAxeViolations(page, `step ${id}`);
    const last = index === steps.length - 1;
    await dialog.getByRole('button', { name: last ? tour.finish : tour.next }).click();
  }
});
