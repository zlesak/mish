// Steps of features/kvizy-offline.feature (V11-3: #137, R65). The network drops with `context.setOffline` (the page
// gets its `offline`/`online` events); the offline queue is read straight from the page's IndexedDB
// (lib/quiz-player-fixture.ts) and what the server holds through the API as the student. Waits on states, never sleeps.
import { expect, type Page } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { apiAs } from '../lib/api';
import {
  attemptPath,
  pressStart,
  createQuizViaApi,
  hasLocalQueueDatabase,
  localQueue,
  questionCard,
  type QuizFixture,
} from '../lib/quiz-player-fixture';
import { expectSignedIn, signInFromShell } from '../lib/session';
import { texts } from '../lib/texts';
import type { TestUser } from '../lib/keycloak';
import { test } from './vyplneni.steps';

const { Given, When, Then } = createBdd(test);
const p = texts['quiz-player'].player;
const r = texts['quiz-player'].result;
const fill = (template: string, values: Record<string, string | number>) =>
  Object.entries(values).reduce((text, [k, v]) => text.replace(`{${k}}`, String(v)), template);

/** Texts of the questions of createQuizViaApi, in order (the same quiz as kvizy-vyplneni). */
const QUESTION = [
  'Která kost je nejdelší v lidském těle?',
  'Které kosti jsou v dolní končetině?',
  'Napište heslo kanárku.',
  'Přiřaďte k části kosti sval.',
  'Seřaďte části stehenní kosti od hlavy.',
] as const;

interface ServerAttempt {
  attemptId: string;
  state: string;
  questions: { questionId: string; number: number }[];
  savedAnswers: { questionId: string; savedSeq: number }[];
}

async function goToQuestion(page: Page, n: number) {
  await page
    .getByRole('navigation', { name: p.nav.label })
    .getByRole('button', { name: new RegExp(`^${fill(p.nav.questionUnanswered, { n }).split(',')[0]},`) })
    .click();
  await expect(questionCard(page, QUESTION[n - 1]!)).toBeVisible();
}

/** Answers question 1, 2 or 4 (choice, choices, matching); waits for nothing (offline it cannot be saved). */
async function answer(page: Page, n: 1 | 2 | 4) {
  await goToQuestion(page, n);
  const card = questionCard(page, QUESTION[n - 1]!);
  if (n === 1) await card.getByRole('radio', { name: 'Stehenní kost' }).check();
  if (n === 2) {
    await card.getByRole('checkbox', { name: 'Stehenní kost' }).check();
    await card.getByRole('checkbox', { name: 'Lýtková kost' }).check();
  }
  if (n === 4) {
    await card
      .getByRole('combobox', { name: fill(p.matching.select, { item: 'Velký chocholík' }) })
      .selectOption({ label: 'Střední hýžďový sval' });
    await card
      .getByRole('combobox', { name: fill(p.matching.select, { item: 'Malý chocholík' }) })
      .selectOption({ label: 'Bedrokyčlostehenní sval' });
  }
}

/** The student's running (or last) attempt of the quiz, as the server holds it. */
async function serverAttempt(user: TestUser, quiz: QuizFixture, attemptId?: string): Promise<ServerAttempt> {
  const api = await apiAs(user);
  try {
    let id = attemptId;
    if (!id) {
      const state = (await (await api.get(`/api/attempts?quizId=${quiz.id}`)).json()) as {
        running: { attemptId: string } | null;
      };
      id = state.running?.attemptId;
    }
    if (!id) throw new Error('no running attempt');
    return (await (await api.get(`/api/attempts/${id}`)).json()) as ServerAttempt;
  } finally {
    await api.dispose();
  }
}

/** The attempt the page works on (the scenario's only one), kept for the steps after the window was closed. */
const attempts = new WeakMap<object, string>();

Given('učitelka {string} publikovala minutový kvíz bez otázky na model', async ({ quiz }, user: TestUser) => {
  const api = await apiAs(user);
  try {
    quiz.current = await createQuizViaApi(api, { texture: false, timeLimit: 1 });
  } finally {
    await api.dispose();
  }
});

Given(
  'student {string} se přihlásí vlastní relací a otevře vyplňování toho kvízu',
  async ({ page, quiz }, user: TestUser) => {
    quiz.user = user;
    await signInFromShell(page, user, attemptPath(quiz.current!));
    await pressStart(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(quiz.current!.name);
  },
);

When('zodpoví otázku {int} a počká na uložení', async ({ page }, n: number) => {
  await answer(page, n as 1);
  await expect(questionCard(page, QUESTION[n - 1]!).getByText(p.save.saved, { exact: true })).toBeVisible();
});

When('spojení vypadne', async ({ context, page, quiz }) => {
  attempts.set(quiz, (await serverAttempt(quiz.user, quiz.current!)).attemptId);
  await context.setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
});

When('spojení se obnoví', async ({ context }) => {
  await context.setOffline(false);
});

/**
 * The browser holds that many answers. It writes them beside the screen, so a window closed in the same instant as the
 * last click could leave without it; a student reads the leaving question first.
 */
const keptInBrowser = (page: Page, count: number) =>
  expect.poll(async () => (await localQueue(page)).flatMap((rec) => rec.questionIds).length).toBe(count);

When('bez spojení zodpoví otázky 2 a 4', async ({ page }) => {
  for (const n of [2, 4] as const) {
    await answer(page, n);
    await expect(questionCard(page, QUESTION[n - 1]!).getByText(p.save.retrying, { exact: true })).toBeVisible();
  }
  await keptInBrowser(page, 2);
});

When('bez spojení zodpoví otázku 2', async ({ page }) => {
  await answer(page, 2);
  await expect(questionCard(page, QUESTION[1]).getByText(p.save.retrying, { exact: true })).toBeVisible();
  await keptInBrowser(page, 1);
});

Then('vidí hlášku o výpadku spojení se {int} odpověďmi na odeslání', async ({ page }, count: number) => {
  const banner = page.getByText(p.offline.title, { exact: true }).locator('xpath=ancestor::*[@aria-live][1]');
  // A real browser has IndexedDB: the banner says the answers are kept here (DEVCR NIT-2).
  await expect(banner).toContainText(p.offline.kept);
  await expect(banner).toContainText(`${count} odpověd`);
});

Then('v prohlížeči čekají {int} odpovědi pod jeho účtem a tímto pokusem', async ({ page, quiz }, count: number) => {
  const attemptId = attempts.get(quiz)!;
  await expect
    .poll(async () =>
      (await localQueue(page)).map((rec) => [rec.key.includes(`:${attemptId}:`), rec.questionIds.length]),
    )
    .toEqual([[true, count]]);
  // The key is the user's id (sub), the attempt and the tab (#234): never the user name, never a token.
  const [record] = await localQueue(page);
  expect(record!.key).toMatch(new RegExp(`^[0-9a-f-]{36}:${attemptId}:[0-9a-f-]{36}$`));
});

When('bez spojení zavře okno', async ({ page }) => {
  // The page asks before leaving with answers not on the server (beforeunload): the student leaves anyway.
  page.once('dialog', (dialog) => void dialog.accept());
  await page.goto('about:blank');
});

When('otevře seznam kvízů a počká na obnovení přihlášení', async ({ page, quiz }) => {
  // The shell restores the session in a hidden frame after load and then re-renders the account button; a menu opened
  // before that is replaced under the click (Firefox: no menu, WebKit: an item never stable – Full CI of PR #216).
  await page.goto('/quizzes');
  await expectSignedIn(page, quiz.user);
});

When('kvíz otevře znovu', async ({ page, quiz }) => {
  await page.goto(attemptPath(quiz.current!));
});

Then('server má uložené odpovědi na otázky 1, 2 a 4', async ({ page, quiz }) => {
  const attemptId = attempts.get(quiz)!;
  await expect
    .poll(async () => {
      const attempt = await serverAttempt(quiz.user, quiz.current!, attemptId);
      const numbers = new Map(attempt.questions.map((q) => [q.questionId, q.number]));
      return attempt.savedAnswers.map((s) => numbers.get(s.questionId)).sort();
    })
    .toEqual([1, 2, 4]);
  await goToQuestion(page, 2);
  await expect(questionCard(page, QUESTION[1]).getByRole('checkbox', { name: 'Lýtková kost' })).toBeChecked();
  await expect(questionCard(page, QUESTION[1]).getByText(p.save.saved, { exact: true })).toBeVisible();
});

Then('obě odpovědi jsou uložené bez hlášky o výpadku', async ({ page, quiz }) => {
  await expect(page.getByText(p.offline.title, { exact: true })).toHaveCount(0);
  await expect(questionCard(page, QUESTION[3]).getByText(p.save.saved, { exact: true })).toBeVisible();
  const attempt = await serverAttempt(quiz.user, quiz.current!, attempts.get(quiz));
  expect(attempt.savedAnswers).toHaveLength(2);
});

Then('v prohlížeči nečeká žádná odpověď', async ({ page }) => {
  await expect.poll(() => localQueue(page)).toEqual([]);
});

Then('v prohlížeči nezůstala databáze odpovědí', async ({ page }) => {
  // Back from Keycloak's end-session page on the app's origin.
  await expect.poll(() => new URL(page.url()).pathname).toBe('/');
  // The app waits for the deletion half a second at most before it leaves, and asks for it again on the way back,
  // after the address is already "/": the database goes then at the latest.
  await expect.poll(() => hasLocalQueueDatabase(page)).toBe(false);
});

When('server pokus mezitím uzavře po termínu a toleranci', async ({ quiz }) => {
  test.setTimeout(240_000);
  const attemptId = attempts.get(quiz)!;
  // deadline + 15 s on the server's clock (its close job, or lazily on this read); polled through the API (the API
  // context is not offline), never a fixed sleep.
  await expect
    .poll(async () => (await serverAttempt(quiz.user, quiz.current!, attemptId)).state, {
      timeout: 150_000,
      intervals: [5_000],
    })
    .toBe('closed');
});

Then('vidí dialog konce pokusu s nezapočtenou odpovědí na otázku {int}', async ({ page }, n: number) => {
  // Either end is right (see the feature): a replayed save refused as closed, or the late submission's result.
  const dialog = page.getByRole('alertdialog', { name: new RegExp(`^(${p.expired.title}|${p.closed.title})$`) });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('uncounted')).toHaveText(new RegExp(`otázku ${n}\\.$`));
  await expect(dialog).not.toContainText(p.expired.text);
});

When('otevře výsledek z dialogu konce času', async ({ page }) => {
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: new RegExp(`^(${p.expired.show}|${p.closed.show})$`) })
    .click();
  await expect(page).toHaveURL(/\/quizzes\/results\/[^/]+$/);
});

Then('otázka {int} výsledku má odpověď {string}', async ({ page }, n: number, text: string) => {
  await page.getByRole('button', { name: new RegExp(`^${fill(r.stepCorrect, { n }).split(',')[0]},`) }).click();
  await expect(page.getByRole('article')).toContainText(text);
});

/** One branch of an ICU plural of the catalogue (`one {…}`), with `#` as the count. */
const plural = (template: string, form: 'one' | 'few' | 'other', count: number) =>
  new RegExp(`${form} \\{([^{}]*)\\}`).exec(template)![1]!.replace('#', String(count));
/** The resume question's polite region (#384): the delivery and the end of the time. */
const resumeStatus = (page: Page) => page.getByRole('region', { name: p.resume.title }).getByRole('status');

/** #384: the resume question already sent the answers waiting in this browser (its status says how many). */
async function resumeSent(page: Page, count: number) {
  await expect(page.getByRole('heading', { level: 2, name: p.resume.title })).toBeVisible();
  const form = count === 1 ? 'one' : count < 5 ? 'few' : 'other';
  await expect(resumeStatus(page)).toContainText(plural(p.resume.sent, form, count));
}

Then('nabídka pokračovat řekne, že {int} odpověď z prohlížeče je uložená na serveru', async ({ page }, n: number) =>
  resumeSent(page, n),
);
Then('nabídka pokračovat řekne, že {int} odpovědi z prohlížeče jsou uložené na serveru', async ({ page }, n: number) =>
  resumeSent(page, n),
);

Then('server má před termínem uložené odpovědi na otázky 1 a 2, aniž by student pokračoval', async ({ page, quiz }) => {
  const attemptId = attempts.get(quiz)!;
  const attempt = await serverAttempt(quiz.user, quiz.current!, attemptId);
  expect(attempt.state).toBe('in-progress');
  const numbers = new Map(attempt.questions.map((q) => [q.questionId, q.number]));
  expect(attempt.savedAnswers.map((s) => numbers.get(s.questionId)).sort()).toEqual([1, 2]);
  // Still the question, nothing pressed: the player has not been opened.
  await expect(page.getByRole('button', { name: p.resume.continue })).toBeVisible();
  await expect(page.getByRole('navigation', { name: p.nav.label })).toHaveCount(0);
});

Then('nabídka pokračovat říká, že čas vypršel', async ({ page }) => {
  await expect(resumeStatus(page)).toContainText(p.resume.timeUp);
  // No "Čas běží dál: zbývá …" line any more (#450: the time with seconds).
  await expect(page.getByText(p.resume.time.split('{time}')[0]!)).toHaveCount(0);
});

Then('vidí dialog uzavřeného pokusu bez nezapočtených odpovědí', async ({ page }) => {
  const dialog = page.getByRole('alertdialog', { name: p.closed.title });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(p.closed.text);
  await expect(dialog.getByTestId('uncounted')).toHaveCount(0);
});

Then('pod dialogem nezůstala chyba odeslání kvízu', async ({ page }) => {
  await expect(page.getByText(p.submit.failedTitle, { exact: true })).toHaveCount(0);
  await expect(page.getByText(p.left.submitUnknown, { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: p.submit.again })).toHaveCount(0);
});

Then('otázka {int} výsledku není nezodpovězená', async ({ page }, n: number) => {
  await expect(
    page.getByRole('button', { name: new RegExp(`^${fill(r.stepCorrect, { n }).split(',')[0]},`) }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: fill(r.stepUnanswered, { n }) })).toHaveCount(0);
});
