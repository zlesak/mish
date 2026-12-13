// The quiz player over the network (M3-9, PLAN-M3 §4 S1, S3; R47, R51; nfr.md budgets and vitals). Each test creates
// its own published quiz as alice (lib/quiz-player-fixture.ts, canary KANAREK-1 in every key field with text) and
// bart fills it in the real UI:
// - S1/S3: no API response bart gets during the attempt and on its result carries the canary, an area name of the
//   model's CSV or `csvContent`; the player never calls getModel (`GET /api/models/{id}`), only the files;
// - R47: the correct answers appear in the result only once alice allows them;
// - R51: a quiz without a texture question never downloads @mish/3d-viewer or three; budgets of the attempt route with
//   and without the model; LCP/CLS of the start and the first model in a question.
import { expect, test, type Page, type Response } from '@playwright/test';
import { checkRouteBudget } from '@mish/mf-config/checks';
import { apiAs } from '../lib/api';
import { AREAS } from '../lib/models';
import {
  attemptPath,
  CANARY,
  createQuizViaApi,
  questionCard,
  showCorrectAnswersViaApi,
  type QuizFixture,
} from '../lib/quiz-player-fixture';
import { measure, recordJs, texts } from '../lib/release';
import { modelRendered } from '../lib/scene';
import { useSession } from '../lib/session';
import { CLS_LIMIT, FIRST_MODEL_LIMIT_MS, LCP_LIMIT_MS, observeVitals, readVitals } from '../lib/vitals';

const p = texts['quiz-player'].player;
const r = texts['quiz-player'].result;
const fill = (template: string, values: Record<string, string | number>) =>
  Object.entries(values).reduce((text, [k, v]) => text.replace(`{${k}}`, String(v)), template);
const TEXTURE_QUESTION = 'Označte na modelu severní pól.';

async function quizOfAlice(options: Parameters<typeof createQuizViaApi>[1] = {}): Promise<QuizFixture> {
  const api = await apiAs('alice');
  try {
    return await createQuizViaApi(api, options);
  } finally {
    await api.dispose();
  }
}

interface Recorded {
  method: string;
  path: string;
  status: number;
  body: string;
}

/** Every API response of the page with its body (JSON or text; file downloads only by path). */
function recordApi(page: Page): Recorded[] {
  const recorded: Recorded[] = [];
  const pending: Promise<void>[] = [];
  page.on('response', (response: Response) => {
    const { pathname } = new URL(response.url());
    if (!pathname.startsWith('/api/')) return;
    const type = response.headers()['content-type'] ?? '';
    const textual = type.includes('json') || type.startsWith('text/');
    pending.push(
      (textual ? response.text().catch(() => '') : Promise.resolve('')).then((body) => {
        recorded.push({ method: response.request().method(), path: pathname, status: response.status(), body });
      }),
    );
  });
  Object.defineProperty(recorded, 'settled', { value: () => Promise.all(pending) });
  return recorded;
}
const settled = (recorded: Recorded[]) => (recorded as unknown as { settled: () => Promise<unknown> }).settled();

async function openAttempt(page: Page, quiz: QuizFixture) {
  await page.goto(attemptPath(quiz));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(quiz.name);
}

const stepButton = (page: Page, n: number) =>
  page.getByRole('navigation', { name: p.nav.label }).getByRole('button', { name: new RegExp(`^Otázka ${n},`) });

test.describe('quiz player over the network (M3-9)', { tag: ['@quizzes', '@stack'] }, () => {
  test('S1, S3: nothing of the key, no area name, no CSV and no getModel during the attempt and on its result', async ({
    page,
    context,
  }) => {
    test.setTimeout(180_000);
    const quiz = await quizOfAlice({ texture: true });
    await useSession(context, 'bart');
    const recorded = recordApi(page);
    await openAttempt(page, quiz);

    // Answer something, go to the model and pick a letter, reload (the closed window), continue, submit.
    await questionCard(page, 'Která kost je nejdelší v lidském těle?')
      .getByRole('radio', { name: 'Stehenní kost' })
      .check();
    await expect(page.getByText(p.save.saved, { exact: true })).toBeVisible();
    await stepButton(page, 6).click();
    const card = questionCard(page, TEXTURE_QUESTION);
    await modelRendered(page);
    await card.getByRole('radio', { name: fill(p.texture.letter, { letter: 'A' }) }).check();
    await expect(card.getByText(p.save.saved, { exact: true })).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: p.resume.continue }).click();
    await page.getByRole('button', { name: p.nav.summary, exact: true }).click();
    await page.getByRole('button', { name: p.submit.confirm }).click();
    await expect(page).toHaveURL(/\/quizzes\/vysledky\/[^/]+$/);
    await expect(page.getByText(r.hiddenTitle, { exact: true })).toBeVisible();
    await page
      .getByRole('button', { name: fill(r.stepIncorrect, { n: 6 }) })
      .or(page.getByRole('button', { name: fill(r.stepCorrect, { n: 6 }) }))
      .click();
    await modelRendered(page, 1);
    await page.waitForLoadState('networkidle');
    await settled(recorded);

    // Positive controls: the path really ran (attempt read, saves, model files, submission, result).
    const calls = recorded.map((c) => `${c.method} ${c.path}`);
    expect(calls).toEqual(expect.arrayContaining([expect.stringMatching(/^GET \/api\/attempts\/[^/]+$/)]));
    expect(calls).toEqual(expect.arrayContaining([expect.stringMatching(/^PUT \/api\/attempts\/[^/]+\/answers\//)]));
    expect(calls).toEqual(expect.arrayContaining([expect.stringMatching(/^POST \/api\/attempts\/[^/]+\/submit$/)]));
    expect(calls).toEqual(expect.arrayContaining([expect.stringMatching(/^GET \/api\/results\/[^/]+$/)]));
    expect(calls.filter((c) => c.startsWith(`GET /api/models/${quiz.modelId}/files/`)).length).toBeGreaterThan(0);

    // S3: the player loads the model's files, never its detail (getModel carries the CSV and the area names).
    expect(calls.filter((c) => c === `GET /api/models/${quiz.modelId}`)).toEqual([]);
    expect(calls.filter((c) => /^GET \/api\/quizzes\/[^/]+\/with-answers$/.test(c))).toEqual([]);
    for (const response of recorded) {
      const where = `${response.method} ${response.path}`;
      expect(response.body, `${where} carries the key`).not.toContain(CANARY);
      expect(response.body, `${where} carries csvContent`).not.toContain('csvContent');
      for (const area of AREAS) expect(response.body, `${where} names the area ${area}`).not.toContain(area);
    }
    // And the page never showed any of it.
    await expect(page.locator('body')).not.toContainText(CANARY);
  });

  test('R47: the correct answers show only once the teacher allows them (canary in the result)', async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);
    const quiz = await quizOfAlice({ texture: false, showCorrectAnswers: false });
    await useSession(context, 'bart');
    const recorded = recordApi(page);
    await openAttempt(page, quiz);
    await page.getByRole('button', { name: p.nav.summary, exact: true }).click();
    await page.getByRole('button', { name: p.submit.confirm }).click();
    await expect(page).toHaveURL(/\/quizzes\/vysledky\/[^/]+$/);
    await expect(page.getByText(r.hiddenTitle, { exact: true })).toBeVisible();
    await page.waitForLoadState('networkidle');
    await settled(recorded);
    for (const response of recorded) expect(response.body, `${response.method} ${response.path}`).not.toContain(CANARY);

    const api = await apiAs('alice');
    try {
      await showCorrectAnswersViaApi(api, quiz);
    } finally {
      await api.dispose();
    }
    await page.reload();
    await page.getByRole('button', { name: fill(r.stepUnanswered, { n: 3 }) }).click();
    await expect(page.getByRole('article')).toContainText(CANARY);
    await expect(page.getByText(r.hiddenTitle, { exact: true })).toHaveCount(0);
  });

  test('R51: a quiz without a texture question downloads no viewer and no three; within the route budget', async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);
    const quiz = await quizOfAlice({ texture: false });
    await useSession(context, 'bart');
    await page.addInitScript(observeVitals);
    const requested = recordJs(page);
    await openAttempt(page, quiz);
    const vitals = await readVitals(page);
    // Every question and the summary: nothing on the way may pull the scene in.
    for (let n = 2; n <= 5; n += 1) await stepButton(page, n).click();
    await page.getByRole('button', { name: p.nav.summary, exact: true }).click();
    await page.waitForLoadState('networkidle');
    const files = measure(requested);
    expect(files.filter((f) => f.kind === 'scene').map((f) => f.path)).toEqual([]);
    const result = checkRouteBudget('/quizzes/:quizId/pokus (bez modelu)', files);
    console.log(`attempt without model: ${(result.totals.total / 1000).toFixed(1)} kB`, result.totals);
    expect(result.violations).toEqual([]);
    console.log(`attempt start: LCP ${vitals.lcp} ms, CLS ${vitals.cls}`);
    expect(vitals.lcp).not.toBeNull();
    expect(vitals.lcp!).toBeLessThan(LCP_LIMIT_MS);
    expect(vitals.cls).toBeLessThanOrEqual(CLS_LIMIT);
  });

  test('R51: the model loads only with the texture question; route with the scene within 600 kB, first model < 5 s', async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);
    const quiz = await quizOfAlice({ texture: true });
    await useSession(context, 'bart');
    const requested = recordJs(page);
    await openAttempt(page, quiz);
    await page.waitForLoadState('networkidle');
    expect(measure(requested).filter((f) => f.kind === 'scene')).toEqual([]); // not before the question is shown
    const started = Date.now();
    await stepButton(page, 6).click();
    await modelRendered(page);
    const firstModel = Date.now() - started;
    await page.waitForLoadState('networkidle');
    const files = measure(requested);
    const result = checkRouteBudget('/quizzes/:quizId/pokus (s modelem)', files);
    console.log(
      `attempt with model: ${(result.totals.total / 1000).toFixed(1)} kB, first model ${firstModel} ms`,
      result.totals,
    );
    expect(result.totals.scene).toBeGreaterThan(0);
    expect(result.violations).toEqual([]);
    expect(firstModel).toBeLessThan(FIRST_MODEL_LIMIT_MS);
  });

  // The page's side of the end of a 1-minute limit on Playwright's clock (#336): the countdown runs on the page's
  // monotonic clock (`performance.now`, apps/quizzes countdown.ts) and the page submits by itself when its own count
  // reaches the margin (ASM-013, ASM-015), so jumping the page's clock past the minute is the student's minute without
  // waiting for it (~60 s before). The server keeps its real clock: the submission arrives before its deadline, as a
  // client one always does. The server's own end of a limit (deadline + 15 s on its clock) is ASM-048 below and the
  // fourth scenario of kvizy-offline.feature, which wait for the real minute (DEVCR MAJOR-2). Chromium only.
  test('ASM-013, ASM-014: at the end of a 1-minute limit the page submits once, with the answer being typed', async ({
    page,
    context,
  }) => {
    const quiz = await quizOfAlice({ texture: false, timeLimit: 1 });
    await useSession(context, 'bart');
    const submits: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && /\/api\/attempts\/[^/]+\/submit$/.test(new URL(request.url()).pathname))
        submits.push(request.headers()['idempotency-key'] ?? '');
    });
    // Fake timers from the first page on; time flows as usual until the jump.
    await page.clock.install();
    await openAttempt(page, quiz);
    await expect(page.getByRole('timer')).toHaveText(p.timer.underMinute); // 60 s and less
    await stepButton(page, 3).click();
    const card = questionCard(page, 'Napište heslo kanárku.');
    const field = card.getByRole('textbox');
    await field.click();
    await field.pressSequentially('rozepsáno');
    // The typed answer is saved after the typing pause (800 ms) before the jump, as in the real minute (where it was
    // saved ~55 s before the end). Jumping while that save is pending fires it together with the expiry: the
    // submission closes the attempt, the save gets 409 and the page shows "Pokus už je uzavřený" instead of "Čas
    // vypršel" (#336 CI run 49170764645; a race of the page, reported on its own, not what this test is about).
    await expect(card.getByText(p.save.saved, { exact: true })).toBeVisible();
    // The cursor stays in the field; the warning came once and the dialog comes by itself when the time is up.
    await expect(page.getByText(p.timer.warningTitle, { exact: true })).toHaveCount(1);
    const dialog = page.getByRole('alertdialog', { name: p.expired.title });
    await expect(dialog).toHaveCount(0); // not before the time is up
    expect(submits).toEqual([]);
    await page.clock.fastForward('01:00');
    await expect(dialog).toBeVisible();
    await page.waitForLoadState('networkidle');
    expect(submits).toHaveLength(1);
    await dialog.getByRole('button', { name: p.expired.show }).click();
    await expect(page).toHaveURL(/\/quizzes\/vysledky\/[^/]+$/);
    await page.getByRole('button', { name: new RegExp(`^Otázka 3, `) }).click();
    await expect(page.getByRole('article')).toContainText('rozepsáno');
    await expect(page.getByRole('article')).not.toContainText(r.noAnswer);
  });

  test('ASM-048: an attempt left alone is closed by the server after the limit; its result says "po vypršení času"', async ({
    page,
    context,
  }) => {
    test.setTimeout(240_000);
    const quiz = await quizOfAlice({ texture: false, timeLimit: 1 });
    await useSession(context, 'bart');
    await openAttempt(page, quiz);
    await questionCard(page, 'Která kost je nejdelší v lidském těle?')
      .getByRole('radio', { name: 'Stehenní kost' })
      .check();
    await expect(page.getByText(p.save.saved, { exact: true })).toBeVisible();
    await page.goto('about:blank'); // the student closes the window; nothing is submitted by the page
    const api = await apiAs('bart');
    try {
      // The server closes it at deadline + 15 s (its job, or lazily on this read): wait for that state, no fixed sleep.
      await expect
        .poll(
          async () => {
            const state = (await (await api.get(`/api/attempts?quizId=${quiz.id}`)).json()) as { running: unknown };
            return state.running;
          },
          { timeout: 150_000, intervals: [5_000] },
        )
        .toBeNull();
      const results = (await (await api.get(`/api/results?quizId=${quiz.id}`)).json()) as {
        elements: { id: string; completion: string }[];
      };
      expect(results.elements.map((e) => e.completion)).toEqual(['expired']);
      await page.goto(`/quizzes/vysledky/${results.elements[0]!.id}`);
    } finally {
      await api.dispose();
    }
    await expect(page.getByText(r.expiredNote, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: fill(r.stepCorrect, { n: 1 }) }).click();
    await expect(page.getByRole('article')).toContainText('Stehenní kost'); // the saved answer was graded
  });
});
