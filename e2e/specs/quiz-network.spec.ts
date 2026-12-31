// The quiz player over the network (M3-9, PLAN-M3 §4 S1, S3; R47, R51; nfr.md budgets and vitals). Each test creates
// its own published quiz as alice (lib/quiz-player-fixture.ts, canary KANAREK-1 in every key field with text) and
// bart fills it in the real UI:
// - S1/S3: no API response bart gets during the attempt and on its result carries the canary or `csvContent`, and none
//   an area name of the model's CSV, except that the finished result names the area he picked (`answerAreaName`,
//   ASM-071); the player never calls getModel (`GET /api/models/{id}`), only the files;
// - R47: the correct answers appear in the result only once alice allows them;
// - R51: a quiz without a texture question never downloads @mish/3d-viewer or three; budgets of the attempt route with
//   and without the model; LCP/CLS of the start and the first model in a question.
import { expect, test, type Page, type Response } from '@playwright/test';
import { checkRouteBudget } from '@mish/mf-config/checks';
import { apiAs } from '../lib/api';
import { AREAS } from '../lib/models';
import {
  AREA_COLORS,
  attemptPath,
  pressStart,
  CANARY,
  createQuizViaApi,
  questionCard,
  showCorrectAnswersViaApi,
  type QuizFixture,
} from '../lib/quiz-player-fixture';
import { measure, recordJs, texts } from '../lib/release';
import { hasWebGL2, modelRendered, sceneCanvas } from '../lib/scene';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';
import { CLS_LIMIT, FIRST_MODEL_LIMIT_MS, LCP_LIMIT_MS, observeVitals, readVitals } from '../lib/vitals';

const p = texts['quiz-player'].player;
/** The timer in the last minute (#450): "Zbývá 1:00" … "Zbývá 0:00". */
const LAST_MINUTE = /Zbývá (1:00|0:[0-5]\d)(?![:\d])/;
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

/** The two responses that carry a finished result. */
const RESULT_CALL = /^(POST \/api\/attempts\/[^/]+\/submit|GET \/api\/results\/[^/]+)$/;

interface TextureItem {
  answerAreaName?: string;
  question: { type: string; letters?: { letter: string; color: string }[] };
}

/** The name of the area behind `letter` in this attempt, by the colour the attempt's read gives that letter. */
function areaBehind(recorded: Recorded[], letter: string): string {
  const read = recorded.find((c) => c.method === 'GET' && /^\/api\/attempts\/[^/]+$/.test(c.path) && c.body !== '')!;
  const { questions } = JSON.parse(read.body) as { questions: TextureItem['question'][] };
  const color = questions.find((q) => q.type === 'TEXTURE_CLICK')!.letters!.find((l) => l.letter === letter)!.color;
  return AREAS.find((area) => AREA_COLORS[area] === color)!;
}

/** Loads the attempt page and starts the attempt; returns the time from the press to the first question (ms). */
async function openAttempt(page: Page, quiz: QuizFixture): Promise<number> {
  await page.goto(attemptPath(quiz));
  await expect(page.getByRole('button', { name: catalogText('quizzes:detail.start.button') })).toBeVisible();
  const pressed = Date.now();
  await pressStart(page);
  const toQuestion = Date.now() - pressed;
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(quiz.name);
  return toQuestion;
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
    // In full screen the question is read above its letters, without leaving it.
    await page.getByRole('button', { name: catalogText('viewer:controls.fullscreen'), exact: true }).click();
    const full = page.locator('[data-fullscreen-root][data-fullscreen]');
    await expect(full.getByText(TEXTURE_QUESTION, { exact: true })).toBeInViewport({ ratio: 1 });
    await expect(full.getByRole('radio', { name: fill(p.texture.letter, { letter: 'A' }) })).toBeChecked();
    await full.getByRole('button', { name: catalogText('viewer:controls.exitFullscreen'), exact: true }).click();
    await expect(full).toHaveCount(0);
    await page.reload();
    await page.getByRole('button', { name: p.resume.continue }).click();
    await page.getByRole('button', { name: p.nav.summary, exact: true }).click();
    await page.getByRole('button', { name: p.submit.confirm }).click();
    await expect(page).toHaveURL(/\/quizzes\/results\/[^/]+$/);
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
    const picked = areaBehind(recorded, 'A');
    let named = 0;
    for (const response of recorded) {
      const where = `${response.method} ${response.path}`;
      expect(response.body, `${where} carries the key`).not.toContain(CANARY);
      expect(response.body, `${where} carries csvContent`).not.toContain('csvContent');
      // ASM-071: a result names the picked area, only as `answerAreaName` of its item; the rest names none.
      let rest = response.body;
      if (RESULT_CALL.test(where) && rest !== '') {
        const result = JSON.parse(rest) as { items: TextureItem[] };
        for (const item of result.items.filter((i) => i.question.type === 'TEXTURE_CLICK')) {
          expect(item.answerAreaName, `${where} names the picked area`).toBe(picked);
          delete item.answerAreaName;
          named += 1;
        }
        rest = JSON.stringify(result);
      }
      for (const area of AREAS) expect(rest, `${where} names the area ${area}`).not.toContain(area);
    }
    expect(named).toBeGreaterThan(0);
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
    await expect(page).toHaveURL(/\/quizzes\/results\/[^/]+$/);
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
    const toQuestion = await openAttempt(page, quiz);
    // The LCP ends with the press: it is the load of the page. The start itself is timed to its first question.
    const vitals = await readVitals(page);
    // Every question and the summary: nothing on the way may pull the scene in.
    for (let n = 2; n <= 5; n += 1) await stepButton(page, n).click();
    await page.getByRole('button', { name: p.nav.summary, exact: true }).click();
    await page.waitForLoadState('networkidle');
    const files = measure(requested);
    expect(files.filter((f) => f.kind === 'scene').map((f) => f.path)).toEqual([]);
    const result = checkRouteBudget('/quizzes/:quizId/attempt (bez modelu)', files);
    console.log(`attempt without model: ${(result.totals.total / 1000).toFixed(1)} kB`, result.totals);
    expect(result.violations).toEqual([]);
    console.log(`attempt start: LCP ${vitals.lcp} ms, first question ${toQuestion} ms, CLS ${vitals.cls}`);
    expect(toQuestion).toBeLessThan(LCP_LIMIT_MS);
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
    const result = checkRouteBudget('/quizzes/:quizId/attempt (s modelem)', files);
    console.log(
      `attempt with model: ${(result.totals.total / 1000).toFixed(1)} kB, first model ${firstModel} ms`,
      result.totals,
    );
    expect(result.totals.scene).toBeGreaterThan(0);
    expect(result.violations).toEqual([]);
    expect(firstModel).toBeLessThan(FIRST_MODEL_LIMIT_MS);
  });

  // #876: the minute comes up while the model covers the screen; the jump on Playwright's clock is its student's wait.
  test('ASM-011: a minute before the end the student is warned in full screen too', async ({ page, context }) => {
    test.setTimeout(120_000);
    const quiz = await quizOfAlice({ texture: true, timeLimit: 2 });
    await useSession(context, 'bart');
    await page.clock.install();
    await openAttempt(page, quiz);
    test.skip(!(await hasWebGL2(page)), 'no WebGL 2 here: no model to show in full screen');
    await stepButton(page, 6).click();
    // Not the viewer's performance mark: the installed clock replaces `performance` and keeps no marks.
    await expect(sceneCanvas(page)).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: catalogText('viewer:controls.fullscreen'), exact: true }).click();
    const full = page.locator('[data-fullscreen-root][data-fullscreen]');
    const title = full.getByText(p.timer.warningTitle, { exact: true });
    await expect(full.getByText(TEXTURE_QUESTION, { exact: true })).toBeVisible();
    await expect(title).toHaveCount(0);
    await page.clock.fastForward('01:05');
    await expect(title).toBeInViewport({ ratio: 1 });
    await expect(full.getByText(TEXTURE_QUESTION, { exact: true })).toBeInViewport({ ratio: 1 });
    await expect(
      full.getByRole('button', { name: catalogText('viewer:controls.exitFullscreen'), exact: true }),
    ).toBeInViewport({ ratio: 1 });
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
    await expect(page.getByRole('timer')).toHaveText(LAST_MINUTE); // 60 s and less
    await stepButton(page, 3).click();
    const card = questionCard(page, 'Napište heslo kanárku.');
    const field = card.getByRole('textbox');
    await field.click();
    await field.pressSequentially('rozepsáno');
    // The typed answer is saved after the typing pause (800 ms) before the jump, as in the real minute (where it was
    // saved ~55 s before the end). Jumping while that save is pending fires it together with the expiry: the
    // submission closes the attempt, the save gets 409 and the page shows "Pokus už je uzavřený" instead of "Čas
    // vypršel" (#336 CI run 49170764645; fixed in #338, whose variant below jumps without waiting).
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
    await expect(page).toHaveURL(/\/quizzes\/results\/[^/]+$/);
    await page.getByRole('button', { name: new RegExp(`^Otázka 3, `) }).click();
    await expect(page.getByRole('article')).toContainText('rozepsáno');
    await expect(page.getByRole('article')).not.toContainText(r.noAnswer);
  });

  // #338: the order of CI run 49170764645, forced at the client: the automatic submission commits on the server, the
  // save of the typed answer then reaches the closed attempt and its 409 is handled by the page first, then the
  // submission's 201 arrives, and only after it the answer of any attempt read. Before the fix the 409 read the attempt
  // for the "closed" dialog and that late read replaced "Čas vypršel" with "Pokus už je uzavřený"; with it the page's own
  // submission decides the end. The typed answer went with the submission.
  test('ASM-013, ASM-014, #338: a save refused as closed during the automatic submission leaves the end to it', async ({
    page,
    context,
  }) => {
    const quiz = await quizOfAlice({ texture: false, timeLimit: 1 });
    await useSession(context, 'bart');
    const isSubmit = (url: string) => /^\/api\/attempts\/[^/]+\/submit$/.test(new URL(url).pathname);
    const isSave = (url: string) => /^\/api\/attempts\/[^/]+\/answers\/[^/]+$/.test(new URL(url).pathname);
    const isAttemptRead = (url: string) => /^\/api\/attempts\/[^/]+$/.test(new URL(url).pathname);
    const signal = () => {
      let resolve: () => void = () => undefined;
      const promise = new Promise<void>((r) => (resolve = r));
      return { promise, resolve };
    };
    const submitCommitted = signal();
    const saveRefused = signal();
    const submitDelivered = signal();
    const attemptRead = signal(); // the page asked for the attempt after the 409 (only without the fix)
    let readAsked = false;
    const readDelivered = signal();
    const submits: string[] = [];
    let opened = false; // reads of the page's start are not held
    page.on('request', (request) => {
      if (request.method() === 'POST' && isSubmit(request.url()))
        submits.push(request.headers()['idempotency-key'] ?? '');
      if (opened && request.method() === 'GET' && isAttemptRead(request.url())) {
        readAsked = true;
        attemptRead.resolve();
      }
    });
    page.on('response', (response) => {
      const method = response.request().method();
      if (method === 'PUT' && isSave(response.url()) && response.status() === 409) saveRefused.resolve();
      if (opened && method === 'GET' && isAttemptRead(response.url())) readDelivered.resolve();
    });
    // The submission commits on the server at once; its response waits until the page has handled the save's 409.
    await page.route(
      (url) => isSubmit(url.href),
      async (route) => {
        const response = await route.fetch();
        submitCommitted.resolve();
        await saveRefused.promise;
        // Handled: without the fix it asks for the attempt right away; with it nothing follows (bounded pause).
        await Promise.race([attemptRead.promise, page.waitForTimeout(1_000)]);
        await route.fulfill({ response });
        submitDelivered.resolve();
      },
    );
    // The save reaches the server only after the submission closed the attempt: 409.
    await page.route(
      (url) => isSave(url.href),
      async (route) => {
        if (route.request().method() === 'PUT') await submitCommitted.promise;
        await route.continue();
      },
    );
    // An attempt read during the end is answered only after the submission's 201.
    await page.route(
      (url) => isAttemptRead(url.href),
      async (route) => {
        if (!opened || route.request().method() !== 'GET') return route.continue();
        const response = await route.fetch();
        await submitDelivered.promise;
        await route.fulfill({ response });
      },
    );
    await page.clock.install();
    await openAttempt(page, quiz);
    opened = true;
    await expect(page.getByRole('timer')).toHaveText(LAST_MINUTE);
    await stepButton(page, 3).click();
    const field = questionCard(page, 'Napište heslo kanárku.').getByRole('textbox');
    await field.click();
    await field.pressSequentially('rozepsáno');
    const expired = page.getByRole('alertdialog', { name: p.expired.title });
    const closed = page.getByRole('alertdialog', { name: p.closed.title });
    await expect(expired).toHaveCount(0);
    expect(submits).toEqual([]);
    await page.clock.fastForward('01:00'); // the save's 800 ms pause and the minute run out
    await submitDelivered.promise;
    // A read the page made is delivered after the 201; give its answer time to render (it replaced the dialog). The
    // end is checked only then: "Čas vypršel" shows briefly without the fix too.
    if (readAsked) await readDelivered.promise;
    await page.waitForTimeout(500);
    await expect(expired).toBeVisible();
    await expect(closed).toHaveCount(0);
    expect(submits).toHaveLength(1);
    await expired.getByRole('button', { name: p.expired.show }).click();
    await expect(page).toHaveURL(/\/quizzes\/results\/[^/]+$/);
    await page.getByRole('button', { name: new RegExp(`^Otázka 3, `) }).click();
    await expect(page.getByRole('article')).toContainText('rozepsáno');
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
      await page.goto(`/quizzes/results/${results.elements[0]!.id}`);
    } finally {
      await api.dispose();
    }
    await expect(page.getByText(r.expiredNote, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: fill(r.stepCorrect, { n: 1 }) }).click();
    await expect(page.getByRole('article')).toContainText('Stehenní kost'); // the saved answer was graded
  });
});
