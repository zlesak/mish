// Steps of features/kvizy-vysledky.feature (M3-10): the fixture of lib/quiz-results.ts, built once per worker through
// the API (alice's quiz in a published chapter, bart's submitted attempt, a chapter without quizzes) and deleted after.
import { expect, type Page } from '@playwright/test';
import { createBdd, test as base } from 'playwright-bdd';
import { apiAs } from '../lib/api';
import type { TestUser } from '../lib/keycloak';
import { seedGroup, studentId } from '../lib/groups';
import { createResultsFixture, RESULT_OF_BART, type ResultsFixture } from '../lib/quiz-results';
import { settle } from '../lib/routes';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';

/** PV-5: the groups and the course one scenario makes (by persona), deleted after it. */
interface Scopes {
  groups: { owner: TestUser; id: string; name: string; role: 'withBart' | 'empty' | 'foreign' }[];
  courses: { owner: TestUser; id: string }[];
}

const test = base.extend<{ scopes: Scopes }, { results: ResultsFixture }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies by destructuring
  scopes: async ({}, use) => {
    const scopes: Scopes = { groups: [], courses: [] };
    try {
      await use(scopes);
    } finally {
      for (const { owner, id } of scopes.courses) {
        const api = await apiAs(owner);
        await api.delete(`/api/courses/${id}`).catch(() => undefined);
        await api.dispose();
      }
      for (const { owner, id } of scopes.groups) {
        const api = await apiAs(owner);
        await api.delete(`/api/groups/${id}`).catch(() => undefined);
        await api.dispose();
      }
    }
  },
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
      `/quizzes/results?quiz=${results.quiz.id}`,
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
      `/quizzes/results/${results.resultId}`,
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
  await page.goto(`/quizzes/${results.quiz.id}/results`);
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
    await open(page, '/quizzes/results', t('quiz-results:results.title'));
    await page.getByRole('button', { name: new RegExp(`^${t('quiz-results:results.filters.panel')}`) }).click();
    // #283: Kapitola is a combobox with search (several chapters at once).
    await page
      .getByRole('combobox', { name: new RegExp(`^${t('quiz-results:results.filters.chapter')}`) })
      .fill(results.chapter.name);
    // Until the server's answer to the typed name arrives the list still offers every chapter, and the answer moves the
    // row under a press (#873): pick once it is the only one left.
    await expect(page.getByRole('option')).toHaveCount(1);
    await page.getByRole('option', { name: results.chapter.name, exact: true }).click();
    await expect(
      page.getByText(t('quiz-results:results.filters.chip.chapter').replace('{name}', results.chapter.name)),
    ).toBeVisible();
  },
);

Then('adresa nese filtr kapitoly', async ({ page, results }) => {
  await expect.poll(() => new URL(page.url()).searchParams.get('chapter')).toBe(results.chapter.id);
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
    await expect(latest).toHaveAttribute('href', `/quizzes/results/${results.resultId}`);
  },
);

Then('kapitola nemá sekci {string}', async ({ page }, title: string) => {
  // The section arrives after the text; the chapter's own content is there, so wait for the quizzes request to settle.
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading', { level: 2, name: title })).toHaveCount(0);
});

// ------------------------------------------------------------------------------------------- PV-5 Skupina / Kurz

const runToken = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
const group = (scopes: Scopes, role: Scopes['groups'][number]['role']) => {
  const found = scopes.groups.find((g) => g.role === role);
  if (!found) throw new Error(`no ${role} group in this scenario`);
  return found;
};

async function seedScopeGroup(
  scopes: Scopes,
  owner: TestUser,
  role: Scopes['groups'][number]['role'],
  members: string[],
) {
  const api = await apiAs(owner);
  try {
    const name = `${role === 'empty' ? 'Prázdná' : 'Výsledková'} skupina ${runToken()} (e2e)`;
    const made = await seedGroup(api, name, members);
    scopes.groups.push({ owner, id: made.id, name, role });
  } finally {
    await api.dispose();
  }
}

Given(
  'učitelka {string} má skupinu se studentem {string}, prázdnou skupinu a kurz zpřístupněný skupině se studentem',
  async ({ scopes }, teacher: TestUser, student: TestUser) => {
    const api = await apiAs(teacher);
    try {
      const bart = await studentId(api, student);
      await seedScopeGroup(scopes, teacher, 'withBart', [bart]);
      await seedScopeGroup(scopes, teacher, 'empty', []);
      const course = await api.post('/api/courses', {
        data: { name: `Kurz výsledků ${runToken()} (e2e)`, chapterIds: [] },
      });
      expect(course.status()).toBe(201);
      const { id } = (await course.json()) as { id: string };
      scopes.courses.push({ owner: teacher, id });
      const grant = await api.post(`/api/courses/${id}/access-grants`, {
        data: { target: { type: 'group', groupId: group(scopes, 'withBart').id } },
      });
      expect(grant.status()).toBe(201);
    } finally {
      await api.dispose();
    }
  },
);

Given(
  'učitelka {string} má skupinu se studentem {string}',
  async ({ scopes }, teacher: TestUser, student: TestUser) => {
    const api = await apiAs(teacher);
    try {
      await seedScopeGroup(scopes, teacher, 'foreign', [await studentId(api, student)]);
    } finally {
      await api.dispose();
    }
  },
);

When(
  'uživatel {string} otevře výsledky testovacího kvízu a ve Filtrech zvolí skupinu se studentem',
  async ({ page, context, results, scopes }, user: TestUser) => {
    await useSession(context, user);
    await open(page, `/quizzes/results?quiz=${results.quiz.id}`, t('quiz-results:results.titleTeacher'));
    await page.getByRole('button', { name: new RegExp(`^${t('quiz-results:results.filters.panel')}`) }).click();
    // Skupina is a single select (react-aria): its button opens the list of the teacher's own groups.
    await page.getByRole('button', { name: new RegExp(t('quiz-results:results.filters.group')) }).click();
    const name = group(scopes, 'withBart').name;
    await page.getByRole('option', { name, exact: true }).click();
    await expect(page.getByText(t('quiz-results:results.filters.chip.group').replace('{name}', name))).toBeVisible();
  },
);

Then('adresa nese filtr skupiny se studentem', async ({ page, scopes }) => {
  await expect.poll(() => new URL(page.url()).searchParams.get('group')).toBe(group(scopes, 'withBart').id);
});

async function openNarrowed(page: Page, path: string) {
  await page.goto(path);
  await settle(page);
}

When('otevře výsledky testovacího kvízu zúžené na prázdnou skupinu', async ({ page, results, scopes }) => {
  await openNarrowed(page, `/quizzes/results?quiz=${results.quiz.id}&group=${group(scopes, 'empty').id}`);
});

When('otevře výsledky testovacího kvízu zúžené na svůj kurz', async ({ page, results, scopes }) => {
  await openNarrowed(page, `/quizzes/results?quiz=${results.quiz.id}&course=${scopes.courses[0]!.id}`);
  await expect(rows(page).first()).toBeVisible();
});

When(
  'uživatel {string} otevře výsledky testovacího kvízu zúžené na skupinu učitelky {string}',
  async ({ page, context, results, scopes }, user: TestUser, _owner: string) => {
    await useSession(context, user);
    await openNarrowed(page, `/quizzes/results?quiz=${results.quiz.id}&group=${group(scopes, 'foreign').id}`);
  },
);

When('otevře přehled testovacího kvízu zúžený na skupinu se studentem', async ({ page, results, scopes }) => {
  await openNarrowed(page, `/quizzes/${results.quiz.id}/results?group=${group(scopes, 'withBart').id}`);
});

When('otevře přehled testovacího kvízu zúžený na svůj kurz', async ({ page, results, scopes }) => {
  const courseId = scopes.courses[0]!.id;
  // The overview asks the API with the course (R87, CRS-032) and the API accepts it: the numbers that follow are the
  // narrowed ones, not the whole quiz's (bart is the only student, so they could not tell the difference alone).
  const narrowed = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/results/overview' && url.searchParams.get('courseId') === courseId;
  });
  await openNarrowed(page, `/quizzes/${results.quiz.id}/results?course=${courseId}`);
  expect((await narrowed).status()).toBe(200);
});

When('otevře přehled testovacího kvízu zúžený na prázdnou skupinu', async ({ page, results, scopes }) => {
  await openNarrowed(page, `/quizzes/${results.quiz.id}/results?group=${group(scopes, 'empty').id}`);
});

Then('výsledky říkají, že studenti skupiny nebo kurzu zatím nic neodevzdali', async ({ page }) => {
  await expect(rows(page)).toHaveCount(0);
  await expect(page.getByText(t('quiz-results:results.noScopeMatch.title'))).toBeVisible();
});

Then('výsledky říkají, že skupinu nebo kurz z filtru nelze použít', async ({ page }) => {
  await expect(rows(page)).toHaveCount(0);
  await expect(page.getByText(t('quiz-results:results.scopeGone.title'))).toBeVisible();
});

Then('přehled říká, že studenti skupiny nebo kurzu kvíz zatím nevyplnili', async ({ page }) => {
  await expect(page.getByText(t('quiz-results:overview.scopeEmpty.title'))).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
});

Then(
  'učitelka {string} s filtrem skupiny učitelky {string} dostane přes API 404 u výsledků i přehledu a dopad studia je za celý kvíz',
  async ({ results, scopes }, teacher: TestUser, _owner: string) => {
    const api = await apiAs(teacher);
    const foreign = group(scopes, 'foreign');
    try {
      const member = await studentId(api, 'bart');
      for (const url of [
        `/api/results?groupId=${foreign.id}`,
        `/api/results/overview?quizId=${results.quiz.id}&groupId=${foreign.id}`,
      ]) {
        const res = await api.get(url);
        expect(res.status(), url).toBe(404);
        // Q14 B: neither the group's name nor its member (bart's id) shows in the refusal.
        const text = await res.text();
        expect(text, url).not.toContain(member);
        expect(text, url).not.toContain(foreign.name);
      }
      // ADR 0009 R87 amendment: study impact has no filter – the parameter is ignored, the answer is the whole quiz.
      const impact = `/api/analytics/quizzes/${results.quiz.id}/study-impact`;
      const whole = await api.get(impact);
      const asked = await api.get(`${impact}?groupId=${foreign.id}`);
      expect([asked.status(), await asked.json()]).toEqual([whole.status(), await whole.json()]);
    } finally {
      await api.dispose();
    }
  },
);

Then(
  'učitelka {string} s filtrem své skupiny nevidí výsledek kvízu učitelky {string} a přehled dostane 403',
  async ({ results, scopes }, teacher: TestUser, _quizOwner: string) => {
    const api = await apiAs(teacher);
    const own = group(scopes, 'foreign').id;
    try {
      // ASM-067: bart is in dana's group, but the results are alice's quiz's – the filter narrows, never widens.
      const list = await api.get(`/api/results?quizId=${results.quiz.id}&groupId=${own}`);
      expect(list.status()).toBe(200);
      expect(((await list.json()) as { total: number }).total).toBe(0);
      expect((await api.get(`/api/results/overview?quizId=${results.quiz.id}&groupId=${own}`)).status()).toBe(403);
    } finally {
      await api.dispose();
    }
  },
);
