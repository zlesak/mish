// Steps of features/prehled.feature (V11-10: #63, R54, R55; NAV-005, QZ-047, ASM-065). The data of each role is made once
// per worker through the API (lib/dashboard.ts) and deleted afterwards; the page is read in the real UI. Texts by
// "<namespace>:<key>" of the cs catalogs (lib/texts.ts), waits on what the page reports, never on fixed sleeps.
import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { apiAs } from '../lib/api';
import {
  STUDENT,
  studentOverviewFixture,
  teacherOverviewFixture,
  type StudentOverview,
  type TeacherOverview,
} from '../lib/dashboard';
import type { TestUser } from '../lib/keycloak';
import { settle } from '../lib/routes';
import { useSession } from '../lib/session';
import { catalogText, texts } from '../lib/texts';
import { test as base } from './prihlaseni.steps';

const test = base.extend<object, { student: StudentOverview; teacher: TeacherOverview }>({
  student: [
    // eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies by destructuring
    async ({}, use) => {
      const student = await studentOverviewFixture();
      try {
        await use(student);
      } finally {
        await student.cleanup();
      }
    },
    { scope: 'worker', timeout: 240_000 },
  ],
  teacher: [
    // eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies by destructuring
    async ({}, use) => {
      const teacher = await teacherOverviewFixture();
      try {
        await use(teacher);
      } finally {
        await teacher.cleanup();
      }
    },
    { scope: 'worker', timeout: 300_000 },
  ],
});
export { test };

const { Given, When, Then } = createBdd(test);
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const t = (key: string) => catalogText(`dashboard:${key}`);
const fill = (template: string, values: Record<string, string | number>) =>
  Object.entries(values).reduce((text, [k, v]) => text.replace(`{${k}}`, String(v)), template);
const block = (page: Page, key: string): Locator => page.getByRole('region', { name: t(`${key}.title`) });
const actionsGroup = (page: Page): Locator => page.getByRole('group', { name: t('actions.title') });
const GREETING = texts.dashboard.greeting.split('{name}')[0]!;

async function openOverview(page: Page) {
  await page.goto('/dashboard');
  await settle(page);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(GREETING);
  // Every block has left its skeleton: it shows its data, its empty state or its error.
  await expect(page.getByText(/^Načítám blok/)).toHaveCount(0);
}

When('uživatel {string} otevře přehled', async ({ page, context }, user: TestUser) => {
  await useSession(context, user);
  await openOverview(page);
});

Then('je na přehledu a vidí pozdrav', async ({ page }) => {
  await expect.poll(() => new URL(page.url()).pathname).toBe('/dashboard');
  await expect(page.getByRole('heading', { level: 1 })).toContainText(GREETING);
});

Then('v hlavní navigaci je odkaz na přehled označený jako aktuální stránka', async ({ page }) => {
  const nav = page.getByRole('navigation', { name: texts.shell.nav.label });
  await expect(nav.getByRole('link', { name: texts.shell.nav.dashboard })).toHaveAttribute('aria-current', 'page');
});

Then('přehled nehlásí žádnou chybu bloku', async ({ page }) => {
  // Only once every block has left its skeleton does "no alert" mean something.
  await expect(page.getByText(/^Načítám blok/)).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

// Playwright's Firefox build crashes the page ("Page crashed") while axe-core runs on this screen (Full CI of PR #225,
// 2. 12. 2026), the same browser bug as FIX-firefox-crash in M3 and the groups steps (skupiny.steps.ts). Chromium and
// WebKit keep the axe check; Firefox still runs the rest of the overview scenarios.
Then('stránka přehledu nemá závažné porušení přístupnosti', async ({ page, browserName }) => {
  if (browserName === 'firefox') return;
  const { violations } = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
});

// ------------------------------------------------------------------------------------------------------- student

Given(
  'student {string} má rozečtenou kapitolu učitelky {string} a rozepsaný pokus jejího kvízu',
  async ({ student }, _student: string, _teacher: string) => {
    expect(student.attemptId).toBeTruthy();
  },
);

Then('vidí čtyři bloky přehledu studenta a žádný blok učitele', async ({ page }) => {
  for (const key of ['reading', 'todo', 'results', 'news']) await expect(block(page, key)).toBeVisible();
  // The student of this scenario is carol, an administrator (lib/dashboard.ts STUDENT): no "Moje kurzy" for her (PV-4;
  // an admin owns no course, D2), as no "Moje studium". A student's block: the scenario of erik below.
  await expect(block(page, 'courses')).toHaveCount(0);
  await expect(actionsGroup(page)).toHaveCount(0);
  for (const key of ['drafts', 'submitted', 'attention'])
    await expect(page.getByRole('region', { name: t(`${key}.title`) })).toHaveCount(0);
});

Then(
  'v bloku „Pokračovat ve čtení“ je jeho kapitola s postupem {int} z {int}',
  async ({ page, student }, read: number, total: number) => {
    const row = block(page, 'reading').getByRole('listitem').filter({ hasText: student.chapter.name });
    await expect(row).toBeVisible();
    await expect(row).toContainText(fill(t('reading.progress'), { read, count: total }));
    await expect(row.getByRole('progressbar')).toHaveAttribute(
      'aria-valuenow',
      String(Math.round((read / total) * 100)),
    );
  },
);

Then('v bloku „Pokračovat ve čtení“ není jeho dočtená kapitola', async ({ page, student }) => {
  await expect(block(page, 'reading').getByRole('listitem').filter({ hasText: student.chapter.name })).toBeVisible();
  await expect(block(page, 'reading').getByText(student.finished.name)).toHaveCount(0);
});

Then('v bloku „Kvízy k vyplnění“ je jeho rozepsaný kvíz', async ({ page, student }) => {
  const row = block(page, 'todo').getByRole('listitem').filter({ hasText: student.quiz.name });
  await expect(row).toBeVisible();
  await expect(row).toContainText(t('todo.noLimit'));
  await expect(row.getByRole('link', { name: new RegExp(`^${t('todo.finish')}`) })).toBeVisible();
});

When('klikne u své kapitoly na Pokračovat', async ({ page, student }) => {
  await block(page, 'reading')
    .getByRole('listitem')
    .filter({ hasText: student.chapter.name })
    .getByRole('link', { name: new RegExp(`^${t('reading.continue')}`) })
    .click();
});

Then('otevře se jeho kapitola na poslední přečtené podkapitole', async ({ page, student }) => {
  await expect.poll(() => new URL(page.url()).pathname).toBe(`/chapters/${student.chapter.id}`);
  await expect.poll(() => new URL(page.url()).searchParams.get('subchapter')).toBe(student.lastSubchapterId);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(student.chapter.name);
});

When('klikne u svého rozepsaného kvízu na Dokončit', async ({ page, student }) => {
  await block(page, 'todo')
    .getByRole('listitem')
    .filter({ hasText: student.quiz.name })
    .getByRole('link', { name: new RegExp(`^${t('todo.finish')}`) })
    .click();
});

Then('otevře se jeho běžící pokus bez zahájení nového', async ({ page, student }) => {
  await expect.poll(() => new URL(page.url()).pathname).toBe(`/quizzes/${student.quiz.id}/attempt`);
  // The player offers to continue the running attempt (its page shows no quiz name until then).
  await expect(
    page.getByRole('heading', { level: 2, name: catalogText('quiz-player:player.resume.title') }),
  ).toBeVisible();
  // The player continued the attempt of the overview (ASM-004), it did not start a second one.
  const me = await apiAs(STUDENT);
  try {
    const state = (await (await me.get(`/api/attempts?quizId=${student.quiz.id}`)).json()) as {
      attemptsUsed: number;
      running: { attemptId: string } | null;
    };
    expect(state.attemptsUsed).toBe(1);
    expect(state.running?.attemptId).toBe(student.attemptId);
  } finally {
    await me.dispose();
  }
});

// PV-4 (CRS-030): a student has "Moje kurzy" – the seeded course (granted to all signed-in users, lib/courses.ts) or the
// empty state, never the block's error.
Then('má blok „Moje kurzy“', async ({ page }) => {
  const courses = block(page, 'courses');
  await expect(courses).toBeVisible();
  await expect(courses.getByRole('alert')).toHaveCount(0);
});

Then('bloky „Pokračovat ve čtení“ a „Poslední výsledky“ ukazují prázdný stav', async ({ page }) => {
  await expect(block(page, 'reading')).toContainText(t('reading.empty'));
  await expect(block(page, 'results')).toContainText(t('results.empty'));
});

// ------------------------------------------------------------------------------------------------------- teacher

Given(
  'učitelka {string} má koncept kvízu, kvíz s nálezem a kvíz, který odevzdal student, a učitelka {string} má vlastní koncept',
  async ({ teacher }, _alice: string, _dana: string) => {
    expect(teacher.ownDraft.id).toBeTruthy();
  },
);

Then('vidí rychlé akce a čtyři bloky přehledu učitele včetně Moje kurzy a žádný blok studenta', async ({ page }) => {
  // "Rychlé akce" are a group of links in the page header (not a block); the four blocks are regions ("Moje kurzy", PV-4).
  await expect(actionsGroup(page)).toBeVisible();
  for (const key of ['drafts', 'submitted', 'attention', 'courses']) await expect(block(page, key)).toBeVisible();
  for (const key of ['reading', 'todo', 'results', 'news'])
    await expect(page.getByRole('region', { name: t(`${key}.title`) })).toHaveCount(0);
});

Then('rychlé akce vedou na tvorbu kapitoly, nahrání modelu a tvorbu kvízu', async ({ page }) => {
  const actions = actionsGroup(page);
  await expect(actions.getByRole('link', { name: t('actions.chapter') })).toHaveAttribute('href', '/chapters/new');
  await expect(actions.getByRole('link', { name: t('actions.model') })).toHaveAttribute('href', '/models/new');
  await expect(actions.getByRole('link', { name: t('actions.quiz') })).toHaveAttribute('href', '/quizzes/new');
});

Then('„Moje koncepty“ ukazují její koncept kvízu a ne koncept {string}', async ({ page, teacher }, _other: string) => {
  const drafts = block(page, 'drafts');
  const row = drafts.getByRole('listitem').filter({ hasText: teacher.ownDraft.name });
  await expect(row).toBeVisible();
  await expect(row).toContainText(t('drafts.badge'));
  await expect(row.getByRole('link', { name: new RegExp(`^${t('drafts.edit')}`) })).toHaveAttribute(
    'href',
    `/quizzes/${teacher.ownDraft.id}/edit`,
  );
  // The other teacher's draft is a quiz she may read (Q10 A), but it is not hers: nowhere on the page.
  await expect(page.getByText(teacher.foreignDraft.name)).toHaveCount(0);
});

Then('„Vyžaduje pozornost“ ukazuje její kvíz s nálezem a odkaz na jeho opravu', async ({ page, teacher }) => {
  const row = block(page, 'attention').getByRole('listitem').filter({ hasText: teacher.broken.name });
  await expect(row).toBeVisible();
  await expect(row).toContainText(fill(t('attention.item'), { name: teacher.broken.name, count: 1 }).split('{')[0]!);
  await expect(row.getByRole('link', { name: new RegExp(`^${t('attention.fix')}`) })).toHaveAttribute(
    'href',
    `/quizzes/${teacher.broken.id}/edit`,
  );
});

// NAV-010 (PV-8, #233): the totals come from the listings (hasIssues=true), the link opens the filtered quiz list.
// Other specs may leave quizzes of alice's with findings on the stack, so the count is only checked to be ≥ 1.
const allQuizzesLink = (page: Page) =>
  block(page, 'attention').getByRole('link', {
    name: new RegExp(`^${t('attention.allQuizzes').split('(')[0]!}\\(\\d+\\)$`),
  });

Then('„Vyžaduje pozornost“ ukazuje celkový počet a odkaz na všechny kvízy s problémy', async ({ page }) => {
  const attention = block(page, 'attention');
  await expect(attention).toContainText(new RegExp(`${t('attention.total').split('{')[0]!}[1-9]\\d*`));
  await expect(allQuizzesLink(page)).toHaveAttribute('href', '/quizzes?issues=1');
});

When('klikne v bloku „Vyžaduje pozornost“ na odkaz na všechny kvízy s problémy', async ({ page }) => {
  await allQuizzesLink(page).click();
  await settle(page);
});

Then('výpis kvízů je filtrovaný na kvízy s problémy a obsahuje její kvíz s nálezem', async ({ page, teacher }) => {
  await expect(page).toHaveURL(/\/quizzes\?issues=1$/);
  await expect(
    page.getByRole('button', {
      name: fill(catalogText('quizzes:list.filters.remove'), {
        label: catalogText('quizzes:list.filters.chip.issues'),
      }),
    }),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: teacher.broken.name })).toHaveAttribute(
    'href',
    `/quizzes/${teacher.broken.id}`,
  );
  // The own draft without a finding is not in the filtered list.
  await expect(page.getByRole('link', { name: teacher.ownDraft.name })).toHaveCount(0);
});

Then(
  '„Nově odevzdané kvízy“ ukazují kvíz, který odevzdal student, s průměrem a nejhorší otázkou',
  async ({ page, teacher }) => {
    const row = block(page, 'submitted').getByRole('listitem').filter({ hasText: teacher.submitted.quiz.name });
    await expect(row).toBeVisible();
    // 1 of 2 answers right: average 50 %, the worst question is the second (0 %).
    // The numbers stand under their names (#662): a term and its value in turn.
    await expect(row.getByRole('term')).toHaveText([
      t('submitted.stats.count'),
      t('submitted.stats.average'),
      t('submitted.stats.worst'),
    ]);
    await expect(row.getByRole('definition')).toHaveText(['1', /^50\s?%$/, /^2\. \(0\s?%\)$/]);
    await expect(row.getByRole('link', { name: new RegExp(`^${t('submitted.results')}`) })).toHaveAttribute(
      'href',
      `/quizzes/${teacher.submitted.quiz.id}/results`,
    );
  },
);
