// A question on a model stays in full screen when the window crosses the width where the attempt's layout changes
// (64rem): the browser's own full screen and its replacement (as on an iPhone). The model, the letters, the warning
// about the last minute and the way out work by mouse, touch and keyboard.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { apiAs } from '../lib/api';
import { attemptPath, createQuizViaApi, pressStart, type QuizFixture } from '../lib/quiz-player-fixture';
import { deleteQuiz } from '../lib/quiz-results';
import { sceneCanvas } from '../lib/scene';
import { useSession } from '../lib/session';
import { catalogText, texts } from '../lib/texts';

const p = texts['quiz-player'].player;
const NARROW = { width: 390, height: 844 };
const WIDE = { width: 1280, height: 800 };

let quiz: QuizFixture;
// A quiz each: an attempt left running would be offered again, not started.
test.beforeEach(async () => {
  const api = await apiAs('alice');
  quiz = await createQuizViaApi(api, { timeLimit: 2 });
  await api.dispose();
});
test.afterEach(async () => {
  const api = await apiAs('alice');
  await deleteQuiz(api, quiz.id);
  await api.dispose();
});
test.use({ hasTouch: true });

/** The element is the one under the middle of its box: nothing lies over it and it is not switched off. */
const reachable = (target: Locator) =>
  expect
    .poll(() =>
      target.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return !element.closest('[inert]') && !!hit && (element === hit || element.contains(hit));
      }),
    )
    .toBe(true);

async function openModelQuestion(page: Page) {
  await page.clock.install();
  await page.goto(attemptPath(quiz));
  await pressStart(page);
  await page
    .getByRole('navigation', { name: p.nav.label })
    .getByRole('button', { name: /^Otázka 6,/ })
    .click();
  await expect(sceneCanvas(page)).toBeVisible({ timeout: 30_000 });
}

for (const native of [true, false])
  for (const [from, to] of [
    [NARROW, WIDE],
    [WIDE, NARROW],
  ] as const)
    test(
      `${native ? 'full screen' : 'its replacement'} lasts from ${from.width} to ${to.width} px`,
      { tag: '@cross-browser' },
      async ({ page, context, browserName }) => {
        test.skip(browserName === 'firefox', 'no WebGL 2 in headless Firefox on the runner');
        test.setTimeout(90_000);
        await useSession(context, 'bart');
        if (!native)
          await page.addInitScript(() => {
            for (const key of ['fullscreenEnabled', 'webkitFullscreenEnabled'])
              Object.defineProperty(Document.prototype, key, { get: () => false, configurable: true });
          });
        await page.setViewportSize(from);
        await openModelQuestion(page);
        const enter = page.getByRole('button', { name: catalogText('viewer:controls.fullscreen'), exact: true });
        await enter.click();
        const full = page.locator('[data-fullscreen-root][data-fullscreen]');
        const content = page.locator('[data-fullscreen-content]');
        await page.clock.fastForward('01:05');
        const warning = content.getByText(p.timer.warningTitle, { exact: true });
        await expect(warning).toBeVisible();
        const letters = content.getByRole('radio');
        await letters.first().check();
        await letters.first().focus();

        await page.setViewportSize(to);
        await expect(full).toHaveAttribute('data-fullscreen', native ? 'native' : 'fallback');
        await expect(sceneCanvas(page)).toBeVisible();
        await reachable(sceneCanvas(page));
        await expect(warning).toBeInViewport({ ratio: 1 });
        await expect(letters.first()).toBeChecked();
        await expect(letters.first()).toBeFocused();
        // Keyboard, touch, mouse.
        await page.keyboard.press('ArrowRight');
        await expect(letters.nth(1)).toBeChecked();
        await content.locator('label').nth(2).tap();
        await expect(letters.nth(2)).toBeChecked();
        await content.locator('label').first().click();
        await expect(letters.first()).toBeChecked();

        const exit = full.getByRole('button', { name: catalogText('viewer:controls.exitFullscreen'), exact: true });
        await reachable(exit);
        await exit.focus();
        await page.keyboard.press('Enter');
        await expect(full).toHaveCount(0);
        // The page takes the layout of its width now, with nothing left switched off, and the focus stays on the button.
        await expect(page.locator(to === WIDE ? '[data-stage]' : '[data-scene-slot]').locator('canvas')).toBeVisible();
        await expect(enter).toBeFocused();
        await expect(page.locator('[inert]:not([data-scene-overlay])')).toHaveCount(0);
        await expect(page.locator('fieldset').getByRole('radio').first()).toBeChecked();

        // Across the width again, and out by touch this time.
        await page.setViewportSize(from);
        await enter.click();
        await page.setViewportSize(to);
        await reachable(exit);
        await exit.tap();
        await expect(full).toHaveCount(0);

        // And by mouse.
        await page.setViewportSize(from);
        await enter.click();
        await page.setViewportSize(to);
        await reachable(exit);
        await exit.click();
        await expect(full).toHaveCount(0);
        await page.getByRole('button', { name: p.nav.summary, exact: true }).click();
        await expect(page.locator('#quiz-step')).toBeVisible();
      },
    );
