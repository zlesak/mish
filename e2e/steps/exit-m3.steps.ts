// Steps of features/exit-m3.feature (M3-13, #22): the M3 acceptance path on the staging-like stack with the seed data of
// scripts/seed. One scenario, in order, as docs/history/m3-exit.md describes it; every user acts in a browser context of
// their own, through the real UI. Texts come from the cs catalogs (lib/texts.ts). The quiz the path creates is deleted
// at the end (by the scenario itself, and again here if it stopped halfway); the students' results stay (they outlive a
// quiz, ASM-043), which is why nothing asserts exact counts of the seed quiz's results. The one-minute attempt is real:
// the scenario waits for the server to close it, no clock is shifted (a deployed image has no way to).
import { expect, type Browser, type Page } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { apiAs } from '../lib/api';
import type { TestUser } from '../lib/keycloak';
import {
  addQuestion,
  card,
  chooseCorrectArea,
  descriptionField,
  fill,
  nameField,
  openQuestion,
  openQuizEditor,
  pickChapter,
  pickModel,
  startsWith,
  t,
} from '../lib/quiz-editor';
import { quizName } from '../lib/quiz-editor-fixture';
import { settle } from '../lib/routes';
import { useSession } from '../lib/session';
import { texts } from '../lib/texts';
import { test as base } from './prihlaseni.steps';

const SEED_CHAPTER = 'Základní tvary (ukázka)';
const SEED_MODEL = 'Koule (ukázka)';
const SEED_TIMED_QUIZ = 'Krátký kvíz na čas (ukázka)';
const p = texts['quiz-player'];
const r = texts['quiz-results'];
const q = texts.quizzes;

/** The questions the scenario writes (the key is in the editor steps; the student sees these texts). */
const QUESTION = [
  'Která část stehenní kosti se kloubí s jamkou?',
  'Které kosti tvoří kolenní kloub?',
  'Jak se latinsky jmenuje drsná čára stehenní kosti?',
  'Přiřaďte sval k části kosti.',
  'Seřaďte od proximálního konce.',
  'Označte oblast na modelu.',
] as const;

interface ExitPath {
  name: string;
  id: string;
  /** bart's result of the quiz written here, and of the timed seed quiz. */
  resultId: string;
  timedQuizId: string;
  timedResultId: string;
  deleted: boolean;
}

const test = base.extend<{ exit: ExitPath }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies by destructuring
  exit: async ({}, use) => {
    const path: ExitPath = {
      name: quizName('Exit M3 kvíz'),
      id: '',
      resultId: '',
      timedQuizId: '',
      timedResultId: '',
      deleted: false,
    };
    test.setTimeout(600_000);
    await use(path);
    await cleanUp(path);
  },
});
export { test };

const { Given, When, Then } = createBdd(test);
const h1 = (page: Page) => page.getByRole('heading', { level: 1 });
const pattern = (text: string) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

async function withPage(browser: Browser, user: TestUser, body: (page: Page) => Promise<void>) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    await useSession(context, user);
    await body(await context.newPage());
  } finally {
    await context.close();
  }
}

/** alice deletes the quiz the path wrote (a no-op once the scenario did it); results stay readable. */
async function cleanUp(path: ExitPath) {
  if (!path.id || path.deleted) return;
  const alice = await apiAs('alice');
  try {
    const current = await alice.get(`/api/quizzes/${path.id}/summary`);
    if (!current.ok()) return;
    const { version } = (await current.json()) as { version: number };
    await alice.delete(`/api/quizzes/${path.id}?version=${version}`);
  } finally {
    await alice.dispose();
  }
}

async function findByName(
  user: TestUser,
  resource: 'quizzes' | 'models' | 'chapters',
  name: string,
): Promise<{ id: string }> {
  const api = await apiAs(user);
  try {
    const response = await api.get(`/api/${resource}?name=${encodeURIComponent(name)}&size=50`);
    expect(response.ok(), `${resource}?name=${name}: ${response.status()}`).toBe(true);
    const { elements } = (await response.json()) as { elements: { id: string; name: string }[] };
    const found = elements.find((e) => e.name === name);
    expect(
      found,
      `${name} is not in ${resource}: run SEED=1 deploy.sh or node scripts/seed/seed.ts (docs/history/m3-exit.md)`,
    ).toBeDefined();
    return found!;
  } finally {
    await api.dispose();
  }
}

/** The card of a quiz in the listing of quizzes, found by search (as a student would) and opened. */
async function openQuizFromList(page: Page, name: string) {
  await page.goto(`/quizzes?q=${encodeURIComponent(name)}`);
  await settle(page);
  await page
    .getByRole('link', { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) })
    .first()
    .click();
  await expect(h1(page)).toHaveText(name);
}

const attemptNav = (page: Page) => page.getByRole('navigation', { name: p.player.nav.label });
const questionNumber = (page: Page, n: number) =>
  attemptNav(page).getByRole('button', { name: new RegExp(`^Otázka ${n}, `) });
const questionCard = (page: Page, n: number) =>
  page.getByRole('group', { name: new RegExp(QUESTION[n - 1]!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) });
const savedIn = (page: Page, card = page.locator('fieldset')) =>
  expect(card.getByText(p.player.save.saved, { exact: true })).toBeVisible();

async function startAttempt(page: Page) {
  await page.getByRole('link', { name: q.detail.start.button }).click();
}

async function goToQuestion(page: Page, n: number) {
  await questionNumber(page, n).click();
  await expect(questionCard(page, n)).toBeVisible();
}

Given('staging-like stack má seed data kvízů', async ({ exit }) => {
  const timed = await findByName('bart', 'quizzes', SEED_TIMED_QUIZ);
  exit.timedQuizId = timed.id;
  const api = await apiAs('bart');
  try {
    const summary = (await (await api.get(`/api/quizzes/${timed.id}/summary`)).json()) as { timeLimit: number };
    expect(summary.timeLimit, 'the seed quiz on time has a limit of one minute').toBe(1);
  } finally {
    await api.dispose();
  }
  await findByName('alice', 'models', SEED_MODEL);
});

When(
  'učitelka {string} napíše kvíz se všemi šesti typy otázek, vazbou na kapitolu a modelem koule, a publikuje ho',
  async ({ page, context, exit }, user: TestUser) => {
    await useSession(context, user);
    await openQuizEditor(page, '/quizzes/new', t.create.title);
    await nameField(page).fill(exit.name);
    await descriptionField(page).fill('Kvíz, který napsal exit M3 v editoru.');
    await page.getByRole('textbox', { name: startsWith(t.basics.timeLimit) }).fill('20');
    await pickChapter(page, SEED_CHAPTER);

    await openQuestion(page, 1);
    const one = card(page, 1);
    await one.getByRole('textbox', { name: t.card.text }).fill(QUESTION[0]);
    await one.getByRole('textbox', { name: fill(t.choice.option, { n: 1 }) }).fill('Hlavice');
    await one.getByRole('textbox', { name: fill(t.choice.option, { n: 2 }) }).fill('Chocholík');
    await one.getByRole('radio', { name: fill(t.choice.correctSingle, { n: 1 }) }).check();

    await addQuestion(page, t.questions.types.MULTIPLE_CHOICE);
    const two = card(page, 2);
    await two.getByRole('textbox', { name: t.card.text }).fill(QUESTION[1]);
    await two.getByRole('textbox', { name: fill(t.choice.option, { n: 1 }) }).fill('Stehenní');
    await two.getByRole('textbox', { name: fill(t.choice.option, { n: 2 }) }).fill('Lýtková');
    await two.getByRole('button', { name: t.rows.add.option }).click();
    await two.getByRole('textbox', { name: fill(t.choice.option, { n: 3 }) }).fill('Holenní');
    await two.getByRole('checkbox', { name: fill(t.choice.correctMultiple, { n: 1 }) }).check();
    await two.getByRole('checkbox', { name: fill(t.choice.correctMultiple, { n: 3 }) }).check();

    await addQuestion(page, t.questions.types.OPEN_TEXT);
    const three = card(page, 3);
    await three.getByRole('textbox', { name: t.card.text }).fill(QUESTION[2]);
    await three.getByRole('textbox', { name: fill(t.open.answer, { n: 1 }) }).fill('linea aspera');

    await addQuestion(page, t.questions.types.MATCHING);
    const four = card(page, 4);
    await four.getByRole('textbox', { name: t.card.text }).fill(QUESTION[3]);
    for (const [i, [left, right]] of [
      ['Velký chocholík', 'm. gluteus medius'],
      ['Linea aspera', 'm. adductor magnus'],
    ].entries()) {
      await four.getByRole('textbox', { name: fill(t.matching.left, { n: i + 1 }) }).fill(left!);
      await four.getByRole('textbox', { name: fill(t.matching.right, { n: i + 1 }) }).fill(right!);
    }

    await addQuestion(page, t.questions.types.ORDERING);
    const five = card(page, 5);
    await five.getByRole('textbox', { name: t.card.text }).fill(QUESTION[4]);
    await five.getByRole('textbox', { name: fill(t.ordering.item, { n: 1 }) }).fill('Hlavice');
    await five.getByRole('textbox', { name: fill(t.ordering.item, { n: 2 }) }).fill('Tělo kosti');

    // The model question: the seed sphere, published, with the area "Rovník" of its areas texture.
    await addQuestion(page, t.questions.types.TEXTURE_CLICK);
    const six = card(page, 6);
    await six.getByRole('textbox', { name: t.card.text }).fill(QUESTION[5]);
    await pickModel(page, six, SEED_MODEL);
    await expect(six.getByText(SEED_MODEL)).toBeVisible();
    await chooseCorrectArea(six, 'Rovník');

    await expect(page.getByRole('region', { name: t.check.title }).getByRole('status')).toContainText('Bez chyb');
    await page.getByRole('button', { name: t.bar.publish }).click();
    await expect(page).toHaveURL(/\/quizzes\/(?!new$)[^/]+$/, { timeout: 30_000 });
    exit.id = new URL(page.url()).pathname.split('/')[2]!;
    await expect(h1(page)).toHaveText(exit.name);
    const alice = await apiAs(user);
    try {
      const stored = (await (await alice.get(`/api/quizzes/${exit.id}/with-answers`)).json()) as {
        state: string;
        chapterId: string | null;
        questions: { type: string }[];
      };
      expect(stored.state).toBe('published');
      expect(stored.chapterId).not.toBeNull();
      expect(stored.questions.map((x) => x.type)).toEqual([
        'SINGLE_CHOICE',
        'MULTIPLE_CHOICE',
        'OPEN_TEXT',
        'MATCHING',
        'ORDERING',
        'TEXTURE_CLICK',
      ]);
    } finally {
      await alice.dispose();
    }
  },
);

Then(
  'student {string} kvíz najde ve výpisu kvízů i v kapitole v sekci {string}',
  async ({ browser, exit }, user: TestUser, section: string) => {
    await withPage(browser, user, async (page) => {
      await openQuizFromList(page, exit.name);
      await expect(page).toHaveURL(new RegExp(`/quizzes/${exit.id}$`));
      // The chapter shows its published quizzes under the text (#48), with the quiz's own address.
      const chapter = (await findByName('bart', 'chapters', SEED_CHAPTER)).id;
      await page.goto(`/chapters/${chapter}`);
      await settle(page);
      const heading = page.getByRole('heading', { level: 2, name: section });
      await expect(heading).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('section', { has: heading }).getByRole('link', { name: exit.name })).toHaveAttribute(
        'href',
        `/quizzes/${exit.id}`,
      );
    });
  },
);

When(
  'student {string} zodpoví první dvě otázky, zavře okno a pokračuje',
  async ({ page, context, exit }, user: TestUser) => {
    await useSession(context, user);
    await openQuizFromList(page, exit.name);
    await startAttempt(page);
    await expect(questionCard(page, 1)).toBeVisible();
    await expect(
      page.getByText(p.player.progress.replace('{answered}', '0').replace('{total}', '6'), { exact: true }),
    ).toBeVisible();
    await questionCard(page, 1).getByRole('radio', { name: 'Chocholík' }).check();
    await savedIn(page, questionCard(page, 1));
    await goToQuestion(page, 2);
    await questionCard(page, 2).getByRole('checkbox', { name: 'Stehenní' }).check();
    await questionCard(page, 2).getByRole('checkbox', { name: 'Holenní' }).check();
    await savedIn(page, questionCard(page, 2));
    // Leaving the app drops everything it held in memory (tokens, answers: R16, R48); the quiz offers to continue.
    await page.goto('about:blank');
    await page.goto(`/quizzes/${exit.id}/attempt`);
    await expect(page.getByRole('heading', { level: 2, name: p.player.resume.title })).toBeVisible();
    await expect(
      page.getByText(p.player.resume.text.replace('{answered}', '2').replace('{total}', '6'), { exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: p.player.resume.continue }).click();
    // It continues at the first question without an answer (#1057).
    await expect(questionCard(page, 3)).toBeVisible();
    await goToQuestion(page, 1);
    await expect(questionCard(page, 1).getByRole('radio', { name: 'Chocholík' })).toBeChecked();
    await expect(page.getByRole('timer')).toHaveText(/Zbývá (19:[0-5]\d|20:00)(?![:\d])/);
  },
);

When('otázku na model zodpoví jen písmenem a klávesnicí a zbylé otázky kromě otevřené', async ({ page }) => {
  await goToQuestion(page, 4);
  const matching = questionCard(page, 4);
  for (const [left, right] of [
    ['Velký chocholík', 'm. gluteus medius'],
    ['Linea aspera', 'm. adductor magnus'],
  ] as const)
    await matching
      .getByRole('combobox', { name: p.player.matching.select.replace('{item}', left) })
      .selectOption({ label: right });
  await savedIn(page, matching);
  // ASM-026 (#1000): the order shown is an answer after "Pořadí je správně".
  await goToQuestion(page, 5);
  await questionCard(page, 5).getByRole('button', { name: p.player.ordering.confirm, exact: true }).click();
  await savedIn(page, questionCard(page, 5));
  // The model question by keyboard only: focus the number, Enter, then the letters with Tab/Space and arrows (#41).
  await questionNumber(page, 6).focus();
  await page.keyboard.press('Enter');
  const model = questionCard(page, 6);
  await expect(model).toBeVisible();
  const letters = model.getByRole('group', { name: p.player.texture.letters });
  await letters.getByRole('radio').first().focus();
  await page.keyboard.press('Space');
  const checked = letters.getByRole('radio', { checked: true });
  await expect(checked).toHaveCount(1);
  const label = (await checked.getAttribute('aria-label'))!;
  const letter = label.replace(p.player.texture.letter.replace('{letter}', ''), '');
  await expect(model.getByText(p.player.texture.selected.replace('{letter}', letter), { exact: true })).toBeVisible();
  await savedIn(page, model);
});

When('kvíz odešle s jednou nezodpovězenou otázkou', async ({ page }) => {
  await attemptNav(page).getByRole('button', { name: p.player.nav.summary, exact: true }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Zbývá zodpovědět 1 otázka' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Otázka \d+$/ })).toHaveText(['Otázka 3']);
  await page.getByRole('button', { name: p.player.submit.confirm }).click();
});

Then('vidí výsledek s nezodpovězenou otázkou {int} a bez správných odpovědí', async ({ page, exit }, n: number) => {
  await expect(page).toHaveURL(/\/quizzes\/results\/[^/]+$/);
  exit.resultId = new URL(page.url()).pathname.split('/').pop()!;
  await expect(h1(page)).toHaveText(p.result.heading.replace('{name}', exit.name));
  await expect(page.getByText(p.result.hiddenTitle, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: p.result.stepUnanswered.replace('{n}', String(n)) }).click();
  await expect(page.getByRole('article')).toContainText(p.result.outcome.unanswered);
  await expect(page.getByRole('article')).toContainText(p.result.noAnswer);
  // R47: the key is not on the page, nor in the response (the field is missing, not hidden).
  await page.getByRole('button', { name: new RegExp(`^Otázka 1, `) }).click();
  await expect(page.getByRole('article').getByText(p.result.correctAnswer, { exact: true })).toHaveCount(0);
  const student = await apiAs('bart');
  try {
    const body = await (await student.get(`/api/results/${exit.resultId}`)).text();
    expect(body).not.toContain('correctAnswer');
    expect(body).not.toContain('linea aspera');
  } finally {
    await student.dispose();
  }
});

When('učitelka {string} povolí studentům správné odpovědi', async ({ page, context, exit }, user: TestUser) => {
  await useSession(context, user);
  await openQuizEditor(page, `/quizzes/${exit.id}/edit`, t.edit.title);
  await page.getByRole('checkbox', { name: t.basics.show.label }).check();
  await page.getByRole('button', { name: t.bar.savePublished }).click();
  await expect(page).toHaveURL(new RegExp(`/quizzes/${exit.id}$`));
  const alice = await apiAs(user);
  try {
    const stored = (await (await alice.get(`/api/quizzes/${exit.id}/with-answers`)).json()) as {
      showCorrectAnswers: boolean;
      state: string;
    };
    expect([stored.showCorrectAnswers, stored.state]).toEqual([true, 'published']);
  } finally {
    await alice.dispose();
  }
});

Then('student {string} ve výsledku vidí správné odpovědi', async ({ browser, exit }, user: TestUser) => {
  await withPage(browser, user, async (page) => {
    await page.goto(`/quizzes/results/${exit.resultId}`);
    await settle(page);
    await expect(h1(page)).toHaveText(p.result.heading.replace('{name}', exit.name));
    // The setting decides when the result is shown (R47), so the finished attempt shows the key now.
    await expect(page.getByText(p.result.hiddenTitle, { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: new RegExp(`^Otázka 1, `) }).click();
    await expect(page.getByRole('article').getByText(p.result.correctAnswer, { exact: true })).toBeVisible();
    await expect(page.getByRole('article')).toContainText('Chocholík');
  });
});

When(
  'student {string} spustí kvíz na čas, zodpoví otázku a zavře okno',
  async ({ page, context, exit }, user: TestUser) => {
    await useSession(context, user);
    const api = await apiAs(user);
    try {
      // A window left open by an earlier run is closed by the server first; nothing starts on top of it.
      await expect
        .poll(
          async () =>
            ((await (await api.get(`/api/attempts?quizId=${exit.timedQuizId}`)).json()) as { running: unknown })
              .running,
          {
            timeout: 150_000,
            intervals: [5_000],
          },
        )
        .toBeNull();
    } finally {
      await api.dispose();
    }
    await openQuizFromList(page, SEED_TIMED_QUIZ);
    await startAttempt(page);
    await expect(page.getByRole('timer')).toHaveText(/Zbývá (1:00|0:[0-5]\d)(?![:\d])/); // the last minute (#450)
    await page.getByRole('radio', { name: 'Ano', exact: true }).check();
    await savedIn(page);
    await page.goto('about:blank'); // the student closes the window; nothing is submitted by the page
  },
);

Then(
  'server pokus po vypršení minutového limitu uzavře a výsledek ho označí jako odeslaný po vypršení času',
  async ({ page, exit }) => {
    const api = await apiAs('bart');
    try {
      // The server closes it at the deadline + 15 s (its job, or lazily on this read): wait for that state, no sleep.
      await expect
        .poll(
          async () =>
            ((await (await api.get(`/api/attempts?quizId=${exit.timedQuizId}`)).json()) as { running: unknown })
              .running,
          {
            timeout: 150_000,
            intervals: [5_000],
          },
        )
        .toBeNull();
      const results = (await (
        await api.get(`/api/results?quizId=${exit.timedQuizId}&sortBy=created&sortDir=desc&size=1`)
      ).json()) as {
        elements: { id: string; completion: string }[];
      };
      expect(results.elements[0]?.completion).toBe('expired');
      exit.timedResultId = results.elements[0]!.id;
    } finally {
      await api.dispose();
    }
    await useSession(page.context(), 'bart');
    await page.goto(`/quizzes/results/${exit.timedResultId}`);
    await settle(page);
    await expect(page.getByText(p.result.expiredNote, { exact: true })).toBeVisible();
  },
);

Then('uložená odpověď je ve výsledku vyhodnocená', async ({ page }) => {
  await page.getByRole('button', { name: p.result.stepCorrect.replace('{n}', '1') }).click();
  await expect(page.getByRole('article')).toContainText('Ano');
});

When('učitelka {string} otevře výsledky svého kvízu', async ({ page, context, exit }, user: TestUser) => {
  await useSession(context, user);
  await page.goto(`/quizzes/results?quiz=${exit.id}`);
  await settle(page);
  await expect(h1(page)).toHaveText(r.results.titleTeacher);
});

Then(
  'vidí výsledek studenta {string} a v přehledu kvízu úspěšnost všech šesti otázek',
  async ({ page, exit }, student: string) => {
    const rows = page.getByRole('listitem').filter({ has: page.getByRole('heading', { level: 2 }) });
    const row = rows.filter({ hasText: exit.name });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(pattern(student));
    await row.getByRole('link', { name: r.results.overviewLink }).click();
    await settle(page);
    await expect(h1(page)).toHaveText(r.overview.heading.replace('{name}', exit.name));
    const stat = (label: string) => page.getByText(label, { exact: true }).locator('xpath=..');
    await expect(stat(r.overview.summary.attempts)).toContainText('1');
    await expect(stat(r.overview.summary.students)).toContainText('1');
    const table = page.getByRole('table', { name: r.overview.questions.caption });
    await expect(table.getByRole('row')).toHaveCount(7); // heading + six questions
    // The open question was left unanswered by the student.
    await expect(table.getByRole('row').nth(3)).toContainText(/0\s?%/);
  },
);

Then(
  'výsledek kvízu na čas je mezi výsledky učitelky {string} označený jako po vypršení času',
  async ({ page, context, exit }, user: TestUser) => {
    await useSession(context, user);
    await page.goto(`/quizzes/results?quiz=${exit.timedQuizId}`);
    await settle(page);
    const rows = page.getByRole('listitem').filter({ has: page.getByRole('heading', { level: 2 }) });
    await expect(rows.first()).toBeVisible();
    await expect(rows.filter({ hasText: r.results.meta.expired }).first()).toContainText(SEED_TIMED_QUIZ);
  },
);

Then(
  'učitelka {string} výsledky cizího kvízu nevidí a jeho přehled se nenačte',
  async ({ browser, exit }, user: TestUser) => {
    await withPage(browser, user, async (page) => {
      await page.goto(`/quizzes/results?quiz=${exit.id}`);
      await settle(page);
      await expect(h1(page)).toHaveText(r.results.titleTeacher);
      await expect(page.getByText(r.results.empty.title).or(page.getByText(r.results.noMatch.title))).toBeVisible();
      // No result is listed and none is linked. The chip of her filter may name the quiz: every teacher sees every
      // quiz (QZ-039).
      await expect(page.getByRole('listitem').filter({ has: page.getByRole('heading', { level: 2 }) })).toHaveCount(0);
      await expect(page.locator(`a[href*="${exit.resultId}"]`)).toHaveCount(0);
      await page.goto(`/quizzes/${exit.id}/results`);
      await settle(page);
      await expect(page.getByText(texts.common.unavailable.title)).toBeVisible();
      await expect(page.getByRole('table')).toHaveCount(0);
    });
    const other = await apiAs(user);
    try {
      // NOT_PERMITTED (R49): another teacher reads neither the result nor the overview of a quiz that is not theirs.
      expect((await other.get(`/api/results/${exit.resultId}`)).status()).toBe(403);
    } finally {
      await other.dispose();
    }
  },
);

Then('model koule nejde smazat, protože ho používá kvíz', async ({ exit }) => {
  const alice = await apiAs('alice');
  try {
    const model = await findByName('alice', 'models', SEED_MODEL);
    // The usage projection follows the quiz's event shortly (an outbox consumer): wait for it, then try to delete.
    await expect
      .poll(
        async () => {
          const usage = (await (await alice.get(`/api/models/${model.id}/usage`)).json()) as {
            quizzes: { id: string }[];
          };
          return usage.quizzes.map((x) => x.id);
        },
        { timeout: 60_000 },
      )
      .toContain(exit.id);
    const current = (await (await alice.get(`/api/models/${model.id}`)).json()) as { version: number };
    const refused = await alice.delete(`/api/models/${model.id}?version=${current.version}`);
    expect(refused.status()).toBe(409);
    const problem = (await refused.json()) as { code: string; params: { quizzes: { id: string }[] } };
    expect(problem.code).toBe('MODEL_IN_USE');
    expect(problem.params.quizzes.map((x) => x.id)).toContain(exit.id);
  } finally {
    await alice.dispose();
  }
});

When('učitelka {string} kvíz smaže', async ({ page, context, exit }, user: TestUser) => {
  await useSession(context, user);
  await page.goto(`/quizzes/${exit.id}`);
  await settle(page);
  await expect(h1(page)).toHaveText(exit.name);
  await page.getByRole('button', { name: q.detail.teacher.delete, exact: true }).click();
  const dialog = page.getByRole('alertdialog', {
    name: q.detail.teacher.deleteDialog.title.replace('{name}', exit.name),
  });
  await dialog.getByRole('button', { name: q.detail.teacher.deleteDialog.confirm, exact: true }).click();
  await expect(dialog).toBeHidden();
  exit.deleted = true;
  const alice = await apiAs(user);
  try {
    expect((await alice.get(`/api/quizzes/${exit.id}/summary`)).status()).toBe(404);
  } finally {
    await alice.dispose();
  }
});

Then('výsledek studenta {string} zůstane čitelný', async ({ browser, exit }, user: TestUser) => {
  await withPage(browser, user, async (page) => {
    await page.goto(`/quizzes/results/${exit.resultId}`);
    await settle(page);
    await expect(h1(page)).toHaveText(p.result.heading.replace('{name}', exit.name));
    await page.getByRole('button', { name: p.result.stepUnanswered.replace('{n}', '3') }).click();
    await expect(page.getByRole('article')).toContainText(QUESTION[2]);
  });
});

Then(
  'dokumentace ukáže návody ke kvízům učitelce {string} i studentovi {string} podle rolí',
  async ({ browser }, teacher: TestUser, student: TestUser) => {
    const studentGuides = ['quiz-view'];
    const teacherGuides = ['quiz-view', 'quiz-create', 'quiz-edit', 'quiz-delete', 'quiz-results'];
    for (const [user, ids] of [
      [teacher, teacherGuides],
      [student, studentGuides],
    ] as const) {
      const api = await apiAs(user);
      try {
        const listed = ((await (await api.get('/api/docs/guides')).json()) as { id: string; status: string }[]).filter(
          (g) => g.id.startsWith('quiz-'),
        );
        expect(listed.map((g) => g.id).sort(), user).toEqual([...ids].sort());
        expect(
          listed.every((g) => g.status === 'ready'),
          `${user}: every quiz guide is written`,
        ).toBe(true);
        if (user === student)
          for (const id of teacherGuides.filter((g) => !ids.includes(g)))
            expect((await api.get(`/api/docs/guides/${id}`)).status(), `${user} ${id}`).toBe(404);
      } finally {
        await api.dispose();
      }
    }
    await withPage(browser, teacher, async (page) => {
      await page.goto('/help/quiz-create');
      await settle(page);
      await expect(h1(page)).toHaveText('Nový kvíz');
      await expect(page.locator('ol li').first()).toBeVisible();
      for (const picture of await page.locator('figure img').all()) {
        await picture.scrollIntoViewIfNeeded();
        await expect
          .poll(() => picture.evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : 0)))
          .toBeGreaterThan(0);
      }
    });
  },
);
