// #983: a question without a model (the last test: one on a model, #873). On a computer it and Previous / Next stand between the edges of the header's row,
// from the logo to the account button; on a phone a short one fills the window, with Previous / Next at its foot.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { apiAs } from '../lib/api';
import { attemptPath, createQuizViaApi, pressStart, type QuizFixture } from '../lib/quiz-player-fixture';
import { deleteQuiz } from '../lib/quiz-results';
import { modelRendered } from '../lib/scene';
import { useSession } from '../lib/session';
import { texts } from '../lib/texts';

const p = texts['quiz-player'].player;

let quiz: QuizFixture;
test.beforeEach(async () => {
  const api = await apiAs('alice');
  quiz = await createQuizViaApi(api, { timeLimit: 20 });
  await api.dispose();
});
test.afterEach(async () => {
  const api = await apiAs('alice');
  await deleteQuiz(api, quiz.id);
  await api.dispose();
});

const box = async (target: Locator) => (await target.boundingBox())!;

async function open(page: Page) {
  await page.goto(attemptPath(quiz));
  await pressStart(page);
  await expect(page.locator('fieldset[data-question]')).toBeVisible();
}

test('on a computer a question lines up with the header', async ({ page, context }) => {
  await useSession(context, 'bart');
  await page.setViewportSize({ width: 1920, height: 1080 });
  await open(page);
  const banner = page.getByRole('banner');
  const logo = await box(banner.getByRole('link', { name: 'MISH' }));
  const account = await box(banner.locator('[data-tour="account"]').getByRole('button').last());
  const card = await box(page.locator('fieldset[data-question]'));
  const previous = await box(page.getByRole('button', { name: p.nav.previous }));
  const next = await box(page.getByRole('button', { name: p.nav.next }));
  expect(card.x).toBeCloseTo(logo.x, 0);
  expect(card.x + card.width).toBeCloseTo(account.x + account.width, 0);
  expect(previous.x).toBeCloseTo(logo.x, 0);
  expect(next.x + next.width).toBeCloseTo(account.x + account.width, 0);
});

test('on a phone the bar with Previous / Next stands at the foot of the window', async ({ page, context }) => {
  await useSession(context, 'bart');
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  const bar = page.locator('[data-foot]');
  // Above the cookie bar, which a first visit shows at the window's foot.
  await expect
    .poll(() =>
      bar.evaluate((element) => {
        const cookies = getComputedStyle(element).getPropertyValue('--mish-cookie-bar-height');
        return Math.round(window.innerHeight - element.getBoundingClientRect().bottom - (parseFloat(cookies) || 0));
      }),
    )
    .toBe(0);
});

// The model of a phone is as tall as the window leaves. "?" does not make it grow: the button would move from under the
// pointer, which closes the panel, which brings the button back, without end.
test('on a short phone the "?" of a question on a model stays under the pointer', async ({ page, context }) => {
  await useSession(context, 'bart');
  await page.setViewportSize({ width: 390, height: 700 });
  await open(page);
  await page
    .getByRole('navigation', { name: p.nav.label })
    .getByRole('button', { name: /^Otázka 6,/ })
    .click();
  await modelRendered(page);
  const help = page.getByRole('button', { name: texts.viewer.controls.help });
  const before = await box(help);
  await help.click();
  await expect(page.locator('[data-toggletip-panel]')).toBeVisible();
  expect(await box(help)).toEqual(before);
  await expect(help).toHaveAttribute('aria-expanded', 'true');
});
