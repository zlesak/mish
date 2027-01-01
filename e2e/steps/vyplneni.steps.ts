// Steps of features/kvizy-vyplneni.feature (M3-9). Each scenario creates its own published quiz through the API as
// alice (lib/quiz-player-fixture.ts) and fills it in the real UI as the student; texts by "<namespace>:<key>" of the cs
// catalogs (lib/texts.ts). Waits on what the page and the server report (saved state, headings), never fixed sleeps.
import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { apiAs } from '../lib/api';
import type { TestUser } from '../lib/keycloak';
import { attemptPath, createQuizViaApi, pressStart, questionCard, type QuizFixture } from '../lib/quiz-player-fixture';
import { hasWebGL2 } from '../lib/scene';
import { useSession } from '../lib/session';
import { catalogText, texts } from '../lib/texts';
import { test as base } from './prihlaseni.steps';

const test = base.extend<{ quiz: { current: QuizFixture | null; user: TestUser; cannotAnswer: number[] } }>({
  // eslint-disable-next-line no-empty-pattern
  quiz: async ({}, use) => use({ current: null, user: 'bart', cannotAnswer: [] }),
});
export { test };

const { Given, When, Then } = createBdd(test);
const p = texts['quiz-player'].player;
const fill = (template: string, values: Record<string, string | number>) =>
  Object.entries(values).reduce((text, [k, v]) => text.replace(`{${k}}`, String(v)), template);
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

/** Texts of the questions of createQuizViaApi, in order. */
const QUESTION = [
  'Která kost je nejdelší v lidském těle?',
  'Které kosti jsou v dolní končetině?',
  'Napište heslo kanárku.',
  'Přiřaďte k části kosti sval.',
  'Seřaďte části stehenní kosti od hlavy.',
  'Označte na modelu severní pól.',
] as const;

const stepButton = (page: Page, n: number) =>
  page
    .getByRole('navigation', { name: p.nav.label })
    .getByRole('button', { name: new RegExp(`^${fill(p.nav.questionAnswered, { n }).split(',')[0]},`) });
const saved = (page: Page, n: number) =>
  expect(questionCard(page, QUESTION[n - 1]!).getByText(p.save.saved, { exact: true })).toBeVisible();

async function goToQuestion(page: Page, n: number) {
  await stepButton(page, n).click();
  await expect(questionCard(page, QUESTION[n - 1]!)).toBeVisible();
}

async function openAttempt(page: Page, quiz: QuizFixture) {
  await page.goto(attemptPath(quiz));
  await pressStart(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(quiz.name);
}

async function answer(page: Page, n: number) {
  await goToQuestion(page, n);
  const card = questionCard(page, QUESTION[n - 1]!);
  switch (n) {
    case 1:
      await card.getByRole('radio', { name: 'Stehenní kost' }).check();
      break;
    case 2:
      await card.getByRole('checkbox', { name: 'Stehenní kost' }).check();
      // #250: the whole option card is the label – a click on its text ticks it
      await card.getByText('Lýtková kost', { exact: true }).click();
      await expect(card.getByRole('checkbox', { name: 'Lýtková kost' })).toBeChecked();
      break;
    case 3:
      await card.getByRole('textbox').fill('stehenní kost');
      await card.getByRole('textbox').blur();
      break;
    case 4:
      await card
        .getByRole('combobox', { name: fill(p.matching.select, { item: 'Velký chocholík' }) })
        .selectOption({ label: 'Střední hýžďový sval' });
      await saved(page, n);
      await card
        .getByRole('combobox', { name: fill(p.matching.select, { item: 'Malý chocholík' }) })
        .selectOption({ label: 'Bedrokyčlostehenní sval' });
      break;
    case 5:
      // ASM-026 (#1000): the order shown is an answer only after a move or after this button.
      await expect(card.getByText(p.state.unanswered, { exact: true })).toBeVisible();
      await card.getByRole('button', { name: p.ordering.confirm, exact: true }).click();
      break;
  }
  await saved(page, n);
}

const axeClean = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
};

const noHorizontalOverflow = async (page: Page) =>
  expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
    .toBeLessThanOrEqual(0);

Given('učitelka {string} publikovala kvíz se všemi typy otázek', async ({ quiz }, user: TestUser) => {
  const api = await apiAs(user);
  try {
    quiz.current = await createQuizViaApi(api, { texture: true, timeLimit: 20 });
  } finally {
    await api.dispose();
  }
});

Given('student {string} otevře vyplňování toho kvízu', async ({ page, context, quiz }, user: TestUser) => {
  quiz.user = user;
  await useSession(context, user);
  await openAttempt(page, quiz.current!);
});

Given('student {string} na mobilu otevře vyplňování toho kvízu', async ({ page, context, quiz }, user: TestUser) => {
  quiz.user = user;
  await page.setViewportSize({ width: 320, height: 800 });
  await useSession(context, user);
  await openAttempt(page, quiz.current!);
});

Then('vidí otázku {int} z {int} a postup {string}', async ({ page }, n: number, total: number, progress: string) => {
  await expect(questionCard(page, QUESTION[n - 1]!)).toContainText(fill(p.heading, { n, total }));
  await expect(page.getByText(progress, { exact: true })).toBeVisible();
});

Then('stránka nemá závažné chyby přístupnosti', async ({ page }) => {
  await axeClean(page);
});

// Playwright's Firefox build crashes its content process (SIGSEGV, null read from JIT code) when axe-core runs on
// the summary and the quiz is submitted right after: 3/20 runs crashed, 0/20 without this axe run (FIX-firefox-crash,
// 1. 12. 2026). It is a browser bug, not ours (no WebGL involved; production never runs axe). The summary stays
// checked in Chromium and WebKit; Firefox still checks the question and the result pages.
Then('shrnutí nemá závažné chyby přístupnosti', async ({ page, browserName }) => {
  if (browserName === 'firefox') return;
  await axeClean(page);
});

When('zodpoví otázky 1, 2, 4 a 5', async ({ page }) => {
  for (const n of [1, 2, 4, 5]) await answer(page, n);
});

When('zodpoví otázky 1, 3 a 4', async ({ page }) => {
  for (const n of [1, 3, 4]) await answer(page, n);
});

When('u otázky 2 zaškrtne a zase odškrtne možnost kliknutím na její text', async ({ page }) => {
  await goToQuestion(page, 2);
  const card = questionCard(page, QUESTION[1]);
  const option = card.getByText('Lýtková kost', { exact: true });
  await option.click();
  await expect(card.getByRole('checkbox', { name: 'Lýtková kost' })).toBeChecked();
  await expect(card.getByText(p.state.answered, { exact: true })).toBeVisible();
  await saved(page, 2);
  await option.click();
  await expect(card.getByRole('checkbox', { name: 'Lýtková kost' })).not.toBeChecked();
  await saved(page, 2); // the clearing reached the server too
});

Then(
  'otázka {int} je nezodpovězená ve stavu, v číslech i v postupu {string}',
  async ({ page }, n: number, progress: string) => {
    await expect(questionCard(page, QUESTION[n - 1]!).getByText(p.state.unanswered, { exact: true })).toBeVisible();
    await expect(
      page
        .getByRole('navigation', { name: p.nav.label })
        .getByRole('button', { name: fill(p.nav.questionUnanswered, { n }), exact: true }),
    ).toBeVisible();
    await expect(page.getByText(progress, { exact: true })).toBeVisible();
  },
);

When('otevře otázku {int} a bez posunu přejde na další otázku', async ({ page }, n: number) => {
  await goToQuestion(page, n);
  await page.getByRole('button', { name: p.nav.next, exact: true }).click();
  await expect(questionCard(page, QUESTION[n]!)).toBeVisible();
  await expect(
    page
      .getByRole('navigation', { name: p.nav.label })
      .getByRole('button', { name: fill(p.nav.questionUnanswered, { n }), exact: true }),
  ).toBeVisible();
});

/** The summary lists exactly these questions as not answered. */
async function expectMissing(page: Page, numbers: number[]) {
  // "Zbývá zodpovědět 1 otázka", "… 2 otázky", "… 5 otázek".
  await expect(
    page.getByRole('heading', { level: 2, name: new RegExp(`^Zbývá zodpovědět ${numbers.length} otáz`) }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: /^Otázka \d+$/ })).toHaveText(
    [...numbers].sort((a, b) => a - b).map((n) => `Otázka ${n}`),
  );
}

Then('shrnutí vypisuje k doplnění otázky {string}', async ({ page }, list: string) => {
  await expectMissing(
    page,
    list.split(',').map((n) => Number(n.trim())),
  );
});

When('zodpoví otázky 1 a 2', async ({ page }) => {
  for (const n of [1, 2]) await answer(page, n);
});

/**
 * Whether the question about areas can be answered here. Without WebGL 2 it says so and offers no letters (#720). Only
 * Firefox on the runner may lack it: elsewhere a missing WebGL 2 fails, so the branch never hides a broken viewer.
 */
async function areasAnswerable(page: Page, browserName: string): Promise<boolean> {
  const webgl2 = await hasWebGL2(page);
  if (!webgl2) expect(browserName, 'WebGL 2 is missing').toBe('firefox');
  return webgl2;
}

async function expectAreasUnanswerable(card: Locator) {
  await expect(card.getByText(p.texture.noModelTitle, { exact: true })).toBeVisible();
  await expect(card.getByRole('group', { name: p.texture.letters })).toHaveCount(0);
  await expect(card.getByRole('radio')).toHaveCount(0);
}

When(
  'otázku na model zodpoví jen klávesnicí písmenem {string}',
  async ({ page, quiz, browserName }, letter: string) => {
    // To the question by keyboard: focus its number, Enter; then the letters with Tab and arrows (#41).
    await stepButton(page, 6).focus();
    await page.keyboard.press('Enter');
    const card = questionCard(page, QUESTION[5]);
    await expect(card).toBeVisible();
    if (!(await areasAnswerable(page, browserName))) {
      await expectAreasUnanswerable(card);
      await expect(card.getByText(p.state.unanswered, { exact: true })).toBeVisible();
      quiz.cannotAnswer.push(6);
      return;
    }
    const letters = card.getByRole('group', { name: p.texture.letters });
    const first = letters.getByRole('radio').first();
    await first.focus();
    await page.keyboard.press('Space');
    const names = await letters
      .getByRole('radio')
      .evaluateAll((radios) => radios.map((r) => r.getAttribute('aria-label')));
    const target = names.indexOf(fill(p.texture.letter, { letter }));
    expect(target).toBeGreaterThanOrEqual(0);
    for (let i = 0; i < target; i += 1) await page.keyboard.press('ArrowRight');
    await expect(letters.getByRole('radio', { name: fill(p.texture.letter, { letter }) })).toBeChecked();
    await expect(card.getByText(fill(p.texture.selected, { letter }), { exact: true })).toBeVisible();
    await saved(page, 6);
  },
);

Then('čísla otázek ukazují nezodpovězenou jen otázku {int}', async ({ page, quiz }, n: number) => {
  const open = [n, ...quiz.cannotAnswer];
  const nav = page.getByRole('navigation', { name: p.nav.label });
  for (let i = 1; i <= 6; i += 1) {
    const label = fill(open.includes(i) ? p.nav.questionUnanswered : p.nav.questionAnswered, { n: i });
    await expect(nav.getByRole('button', { name: label, exact: true })).toBeVisible();
  }
});

When('přejde na shrnutí', async ({ page }) => {
  await page.getByRole('button', { name: p.nav.summary, exact: true }).click();
});

When('přejde na otázku {int}', async ({ page }, n: number) => {
  await goToQuestion(page, n);
});

Then('shrnutí vypisuje k doplnění jen otázku {int}', async ({ page, quiz }, n: number) => {
  await expectMissing(page, [n, ...quiz.cannotAnswer]);
});

Then('shrnutí vypisuje k doplnění jen otázky {int} a {int}', async ({ page, quiz }, a: number, b: number) => {
  await expectMissing(page, [a, b, ...quiz.cannotAnswer]);
});

When('kvíz opravdu odešle', async ({ page }) => {
  await page.getByRole('button', { name: p.submit.confirm }).click();
});

Then('vidí výsledek kvízu a hlášku {string}', async ({ page, quiz }, ref: string) => {
  await expect(page).toHaveURL(/\/quizzes\/results\/[^/]+$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    fill(texts['quiz-player'].result.heading, { name: quiz.current!.name }),
  );
  await expect(page.getByText(catalogText(ref), { exact: true })).toBeVisible();
});

Then('otázka {int} výsledku je {string}', async ({ page }, n: number, ref: string) => {
  const r = texts['quiz-player'].result;
  await page.getByRole('button', { name: fill(r.stepUnanswered, { n }) }).click();
  await expect(page.getByRole('article')).toContainText(catalogText(ref));
  await expect(page.getByRole('article')).toContainText(r.noAnswer);
});

When('zavře okno a kvíz otevře znovu', async ({ page, quiz }) => {
  // Leaving the app drops everything it held in memory (tokens and answers live in memory only, R16, R48); the session
  // comes back from Keycloak's cookies like in a new window.
  await page.goto('about:blank');
  await page.goto(attemptPath(quiz.current!));
});

Then(
  'vidí nabídku pokračovat se zodpovězenými {int} z {int} otázek',
  async ({ page }, answered: number, total: number) => {
    const tab = page;
    await expect(tab.getByRole('heading', { level: 2, name: p.resume.title })).toBeVisible();
    await expect(tab.getByText(fill(p.resume.text, { answered, total }), { exact: true })).toBeVisible();
  },
);

When('pokračuje v kvízu', async ({ page }) => {
  await page.getByRole('button', { name: p.resume.continue }).click();
});

Then('otázky 1 a 2 mají uložené odpovědi a odpočet pokračuje', async ({ page }) => {
  const tab = page;
  // A continued attempt opens at the first question without an answer (#1057); the saved ones are behind their numbers.
  await expect(questionCard(tab, QUESTION[2])).toBeVisible();
  await tab
    .getByRole('navigation', { name: p.nav.label })
    .getByRole('button', { name: fill(p.nav.questionAnswered, { n: 1 }) })
    .click();
  await expect(questionCard(tab, QUESTION[0]).getByRole('radio', { name: 'Stehenní kost' })).toBeChecked();
  const timer = tab.getByRole('timer');
  // Limit 20 min, part of it spent: the countdown continues from the server's time left (never more than 20:00).
  await expect(timer).toHaveText(/Zbývá (19:[0-5]\d|20:00)(?![:\d])/);
  await tab
    .getByRole('navigation', { name: p.nav.label })
    .getByRole('button', { name: fill(p.nav.questionAnswered, { n: 2 }) })
    .click();
  const q2 = questionCard(tab, QUESTION[1]);
  await expect(q2.getByRole('checkbox', { name: 'Stehenní kost' })).toBeChecked();
  await expect(q2.getByRole('checkbox', { name: 'Lýtková kost' })).toBeChecked();
  await expect(q2.getByRole('checkbox', { name: 'Loketní kost' })).not.toBeChecked();
});

When('pokus mezitím skončí v jiném okně', async ({ quiz }) => {
  // The student's own other window submits the attempt (same account, through the API).
  const api = await apiAs(quiz.user);
  try {
    const state = (await (await api.get(`/api/attempts?quizId=${quiz.current!.id}`)).json()) as {
      running: { attemptId: string } | null;
    };
    const attemptId = state.running?.attemptId;
    if (!attemptId) throw new Error('no running attempt to close');
    const response = await api.post(`/api/attempts/${attemptId}/submit`, {
      headers: { 'Idempotency-Key': `e2e-${attemptId}` },
      data: { answers: [] },
    });
    expect(response.status()).toBe(201);
  } finally {
    await api.dispose();
  }
});

When('student změní odpověď na otázku {int}', async ({ page }, n: number) => {
  await questionCard(page, QUESTION[n - 1]!)
    .getByRole('radio', { name: 'Loketní kost' })
    .check();
});

Then('vidí dialog {string}', async ({ page }, ref: string) => {
  await expect(page.getByRole('alertdialog', { name: catalogText(ref) })).toBeVisible();
});

When('otevře výsledek z dialogu', async ({ page }) => {
  await page.getByRole('alertdialog').getByRole('button', { name: p.closed.show }).click();
});

Then('model je nad volbou písmen a stránka nepřetéká do šířky', async ({ page, browserName }) => {
  const card = questionCard(page, QUESTION[5]);
  if (!(await areasAnswerable(page, browserName))) {
    await expectAreasUnanswerable(card);
    await noHorizontalOverflow(page);
    return;
  }
  const scene = page.getByRole('region', { name: p.texture.scene });
  const letters = card.getByRole('group', { name: p.texture.letters });
  await expect(scene).toBeVisible();
  const sceneBox = await scene.boundingBox();
  const lettersBox = await letters.boundingBox();
  expect(sceneBox && lettersBox && sceneBox.y + sceneBox.height <= lettersBox.y + 1).toBe(true);
  await noHorizontalOverflow(page);
});

Then(
  'na výšku telefonu i tabletu je vidět otázka, model, listování a vybrané písmeno',
  async ({ page, browserName }) => {
    const card = questionCard(page, QUESTION[5]);
    const answerable = await areasAnswerable(page, browserName);
    const question = page.locator('[data-prompt]');
    const previous = page.getByRole('button', { name: p.nav.previous, exact: true });
    const scene = page.getByRole('region', { name: p.texture.scene });
    for (const [width, height] of [
      [768, 1024],
      [390, 844],
      [360, 640],
      [320, 568],
    ] as const) {
      await page.setViewportSize({ width, height });
      if (answerable) await card.getByRole('radio').first().check();
      await page.evaluate(() => window.scrollTo(0, 0));
      await expect(question).toBeInViewport({ ratio: 1 });
      await expect(previous).toBeInViewport({ ratio: 1 });
      await noHorizontalOverflow(page);
      if (!answerable) continue;
      await expect(page.getByText(fill(p.texture.selected, { letter: 'A' }))).toBeInViewport({ ratio: 1 });
      // The model starts above the buttons, so some of it is seen with the question.
      const [sceneBox, footBox] = [await scene.boundingBox(), await previous.boundingBox()];
      expect(sceneBox && footBox && footBox.y - sceneBox.y).toBeGreaterThan(80);
    }
  },
);

Then('stránka nepřetéká do šířky', async ({ page }) => {
  await noHorizontalOverflow(page);
});
