// Steps of features/kvizy-vysledky.feature (M3-10): the fixture of lib/quiz-results.ts, built once per worker through
// the API (alice's quiz in a published chapter, bart's submitted attempt, a chapter without quizzes) and deleted after.
import { expect, type Page } from '@playwright/test';
import { createBdd, test as base } from 'playwright-bdd';
import { apiAs } from '../lib/api';
import type { TestUser } from '../lib/keycloak';
import { createResultsFixture, RESULT_OF_BART, type ResultsFixture } from '../lib/quiz-results';
import { settle } from '../lib/routes';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';

const test = base.extend<object, { results: ResultsFixture }>({
  results: [
    // eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies by destructuring
    async ({}, use) => {
      const results = await createResultsFixture();
      try {
        await use(results);
      } finally {
        await results.cleanup();
      }
    },
    { scope: 'worker', timeout: 240_000 },
  ],
});
export { test };

const { Given, When, Then } = createBdd(test);
const t = (ref: string) => catalogText(ref);

/** A row of a results listing: a list item with the result's own h2. */
const rows = (page: Page) => page.getByRole('listitem').filter({ has: page.getByRole('heading', { level: 2 }) });

async function open(page: Page, path: string, h1: string) {
  await page.goto(path);
  await settle(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(h1);
}

// The step text names bart and alice as in the other quizzes features; the fixture is made by the first step that
// needs it (worker fixture), so the Given only has to ask for it.
Given(
  'student {string} odevzdal kvíz učitelky {string} s jednou správnou odpovědí ze dvou',
  async ({ results }, _student: string, _teacher: string) => {
    expect(results.resultId).toBeTruthy();
  },
);

When(
  'uživatel {string} otevře výsledky svého testovacího kvízu',
  async ({ page, context, results }, user: TestUser) => {
    await useSession(context, user);
    const student = user === 'bart';
    await open(
      page,
      `/quizzes/vysledky?kviz=${results.quiz.id}`,
      t(student ? 'quiz-results:results.title' : 'quiz-results:results.titleTeacher'),
    );
    // The listing answered: a row, or the empty state (a filter, not an error).
    await expect(
      rows(page)
        .first()
        .or(page.getByText(t('quiz-results:results.empty.title')))
        .or(page.getByText(t('quiz-results:results.noMatch.title'))),
    ).toBeVisible();
  },
);

Then(
  've výsledcích vidí výsledek studenta {string} s {int} %',
  async ({ page, results }, student: string, percent: number) => {
    const row = rows(page).filter({ hasText: results.quiz.name });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(new RegExp(student, 'i'));
    await expect(row).toContainText(new RegExp(`${percent}\\s?%`));
    await expect(row).toContainText(
      t('quiz-results:results.meta.scoreValue')
        .replace('{score, number}', String(RESULT_OF_BART.totalScore))
        .replace('{max, number}', String(RESULT_OF_BART.maxScore)),
    );
    // The row opens the result on its own address.
    await expect(row.getByRole('link', { name: t('quiz-results:results.open') })).toHaveAttribute(
      'href',
      `/quizzes/vysledky/${results.resultId}`,
    );
  },
);

Then('ve výsledcích vidí výsledek bez sloupce Student s {int} %', async ({ page, results }, percent: number) => {
  const row = rows(page).filter({ hasText: results.quiz.name });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(new RegExp(`${percent}\\s?%`));
  await expect(row.getByText(t('quiz-results:results.meta.student'))).toHaveCount(0);
});

Then('ve výsledcích není žádný výsledek', async ({ page }) => {
  await expect(rows(page)).toHaveCount(0);
  await expect(
    page.getByText(t('quiz-results:results.empty.title')).or(page.getByText(t('quiz-results:results.noMatch.title'))),
  ).toBeVisible();
});

When('otevře přehled kvízu z výsledku', async ({ page, results }) => {
  await rows(page)
    .filter({ hasText: results.quiz.name })
    .getByRole('link', { name: t('quiz-results:results.overviewLink') })
    .click();
  await settle(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    t('quiz-results:overview.heading').replace('{name}', results.quiz.name),
  );
});

When('otevře přehled testovacího kvízu přes adresu', async ({ page, results }) => {
  await page.goto(`/quizzes/${results.quiz.id}/vysledky`);
  await settle(page);
});

Then(
  'přehled ukazuje {int} pokus, {int} studenta a průměr {int} %',
  async ({ page }, attempts: number, students: number, average: number) => {
    const stat = (label: string) => page.getByText(label, { exact: true }).locator('xpath=..');
    await expect(stat(t('quiz-results:overview.summary.attempts'))).toContainText(String(attempts));
    await expect(stat(t('quiz-results:overview.summary.students'))).toContainText(String(students));
    await expect(stat(t('quiz-results:overview.summary.average'))).toContainText(new RegExp(`${average}\\s?%`));
    await expect(page.getByRole('table', { name: t('quiz-results:overview.distribution.caption') })).toBeVisible();
  },
);

Then(
  'přehled uvádí obě otázky s úspěšností {int} % a {int} %',
  async ({ page, results }, first: number, second: number) => {
    void results;
    const table = page.getByRole('table', { name: t('quiz-results:overview.questions.caption') });
    const rowsOf = table.getByRole('row');
    await expect(rowsOf).toHaveCount(3);
    await expect(rowsOf.nth(1)).toContainText(new RegExp(`${first}\\s?%`));
    await expect(rowsOf.nth(2)).toContainText(new RegExp(`${second}\\s?%`));
  },
);

Then('přehled se nepodařilo načíst', async ({ page }) => {
  await expect(page.getByText(t('quiz-results:overview.error'))).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
});

Then(
  'student {string} může číst svůj výsledek přes API a student {string} ne',
  async ({ results }, owner: TestUser, other: TestUser) => {
    const own = await apiAs(owner);
    const foreign = await apiAs(other);
    try {
      expect((await own.get(`/api/results/${results.resultId}`)).status()).toBe(200);
      // NOT_PERMITTED (AUTH-014): nobody but the student, the quiz's owner and an admin reads a result.
      expect((await foreign.get(`/api/results/${results.resultId}`)).status()).toBe(403);
    } finally {
      await own.dispose();
      await foreign.dispose();
    }
  },
);

Then(
  'učitelka {string} čte přehled kvízu přes API s analýzou z prvního pokusu bez detailů a bez osobních údajů',
  async ({ results }, owner: TestUser) => {
    const api = await apiAs(owner);
    try {
      const res = await api.get(`/api/results/overview?quizId=${results.quiz.id}`);
      expect(res.status()).toBe(200);
      const body = (await res.json()) as {
        analysisBasis?: string;
        questions: { discrimination?: number | null; timedOutShare?: number; wrongAnswers?: unknown[] }[];
      };
      expect(body.analysisBasis).toBe('first-attempt');
      expect(body.questions).toHaveLength(2);
      for (const q of body.questions) {
        // AN-020: fewer than 10 students -> null. AN-022: fewer than 5 first attempts -> no wrong-answer detail.
        expect(q.discrimination).toBeNull();
        expect(q.wrongAnswers).toEqual([]);
        // AN-021: a plain share, given even for one student.
        expect(q.timedOutShare).toBe(0);
      }
      // R77: no student identity in the aggregate.
      expect(JSON.stringify(body)).not.toMatch(/bart/i);
    } finally {
      await api.dispose();
    }
  },
);

Then('jiná učitelka {string} čte přehled téhož kvízu přes API a dostane 403', async ({ results }, other: TestUser) => {
  const api = await apiAs(other);
  try {
    // AN-025: the same permission as the overview (result.read-overview): another teacher is refused, not hidden.
    expect((await api.get(`/api/results/overview?quizId=${results.quiz.id}`)).status()).toBe(403);
  } finally {
    await api.dispose();
  }
});

When(
  'uživatel {string} otevře své výsledky filtrované podle kapitoly kvízu',
  async ({ page, context, results }, user: TestUser) => {
    await useSession(context, user);
    await open(page, '/quizzes/vysledky', t('quiz-results:results.title'));
    await page.getByRole('button', { name: new RegExp(`^${t('quiz-results:results.filters.panel')}`) }).click();
    // #283: Kapitola is a combobox with search (several chapters at once).
    await page
      .getByRole('combobox', { name: new RegExp(`^${t('quiz-results:results.filters.chapter')}`) })
      .fill(results.chapter.name);
    await page.getByRole('option', { name: results.chapter.name, exact: true }).click();
    await expect(
      page.getByText(t('quiz-results:results.filters.chip.chapter').replace('{name}', results.chapter.name)),
    ).toBeVisible();
  },
);

Then('adresa nese filtr kapitoly', async ({ page, results }) => {
  await expect.poll(() => new URL(page.url()).searchParams.get('kapitola')).toBe(results.chapter.id);
});

When('uživatel {string} otevře testovací kapitolu s kvízem', async ({ page, context, results }, user: TestUser) => {
  await useSession(context, user);
  await open(page, `/chapters/${results.chapter.id}`, results.chapter.name);
});

When('uživatel {string} otevře testovací kapitolu bez kvízů', async ({ page, context, results }, user: TestUser) => {
  await useSession(context, user);
  await open(page, `/chapters/${results.bareChapter.id}`, results.bareChapter.name);
});

Then(
  'kapitola nabízí v sekci {string} testovací kvíz s posledním výsledkem {int} %',
  async ({ page, results }, title: string, percent: number) => {
    const heading = page.getByRole('heading', { level: 2, name: title });
    await expect(heading).toBeVisible();
    const section = page.locator('section', { has: heading });
    await expect(section.getByRole('link', { name: results.quiz.name })).toHaveAttribute(
      'href',
      `/quizzes/${results.quiz.id}`,
    );
    const latest = section.getByRole('link', { name: new RegExp(`${percent}\\s?%`) });
    await expect(latest).toHaveAttribute('href', `/quizzes/vysledky/${results.resultId}`);
  },
);

Then('kapitola nemá sekci {string}', async ({ page }, title: string) => {
  // The section arrives after the text; the chapter's own content is there, so wait for the quizzes request to settle.
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading', { level: 2, name: title })).toHaveCount(0);
});
