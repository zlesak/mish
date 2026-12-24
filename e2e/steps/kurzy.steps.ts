// Steps of features/kurzy.feature (PV-4, #228; NAV-009, CRS-004, CRS-006, CRS-030): each scenario makes its course,
// chapters and group through the API as alice (lib/courses.ts) and deletes them afterwards; the personas then use the
// real UI in one page, one after another. Texts by "<namespace>:<key>" of the cs catalogs (lib/texts.ts).
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { createBdd, test as base } from 'playwright-bdd';
import { apiAs } from '../lib/api';
import {
  cleanUpCourseScenario,
  courseForSeededGroup,
  courseOfOneSubchapter,
  courseReadOnlyThroughCourse,
  courseWithHiddenMiddle,
  removeFromCourse,
  type CourseScenario,
} from '../lib/courses';
import { signInViaApi } from '../lib/groups';
import type { TestUser } from '../lib/keycloak';
import { settle } from '../lib/routes';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

/** The scenario's data; `make` is called by its Given step (which course the scenario needs). */
interface Fixture {
  data?: CourseScenario;
  make: (kind: 'hidden-middle' | 'group-only' | 'through-course' | 'one-subchapter') => Promise<CourseScenario>;
  /** #389: takes the chapter at `index` out of the course and waits until bart has lost it. */
  removeChapter: (index: number) => Promise<void>;
  /** #430: `user` has opened the chapter at `index` (its first subchapter, not read): it is in their reading in progress. */
  openedBy: (user: TestUser, index: number) => Promise<void>;
}

const test = base.extend<{ courses: Fixture }>({
  courses: [
    // eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies by destructuring
    async ({}, use) => {
      const run = randomUUID().slice(0, 8);
      const alice = await apiAs('alice');
      // bart's API, for the #389 scenarios only: made on first use, disposed in `finally` with alice's.
      let bart: Awaited<ReturnType<typeof apiAs>> | undefined;
      const bartApi = async () => (bart ??= await apiAs('bart'));
      const fixture: Fixture = {
        make: async (kind) => {
          fixture.data =
            kind === 'hidden-middle'
              ? await courseWithHiddenMiddle(alice, run)
              : kind === 'group-only'
                ? await courseForSeededGroup(alice, run)
                : kind === 'through-course'
                  ? await courseReadOnlyThroughCourse(alice, await bartApi(), run)
                  : await courseOfOneSubchapter(alice, run);
          return fixture.data;
        },
        removeChapter: async (index) => {
          const { course, chapters } = data(fixture);
          await removeFromCourse(alice, await bartApi(), course.id, chapters[index]!.id);
        },
        openedBy: async (user, index) => {
          const chapter = data(fixture).chapters[index]!;
          const subchapterId = chapter.subchapterIds?.[0];
          if (!subchapterId) throw new Error(`the scenario does not know the subchapters of ${chapter.id}`);
          const api = await apiAs(user);
          try {
            const res = await api.put(`/api/chapters/${chapter.id}/reading-progress`, {
              data: { subchapterId, read: false },
            });
            if (!res.ok()) throw new Error(`reading progress of ${chapter.id}: ${res.status()} ${await res.text()}`);
          } finally {
            await api.dispose();
          }
        },
      };
      try {
        // The students are known to the API once they have made a request (a group grant names known users, R61).
        for (const student of ['bart', 'erik'] as const) {
          const api = await apiAs(student);
          try {
            await signInViaApi(api);
          } finally {
            await api.dispose();
          }
        }
        await use(fixture);
      } finally {
        if (fixture.data) await cleanUpCourseScenario(alice, fixture.data);
        await alice.dispose();
        await bart?.dispose();
      }
    },
    { timeout: 120_000 },
  ],
});
export { test };

const { Given, When, Then } = createBdd(test);
const t = (ref: string) => catalogText(ref);
const fill = (template: string, values: Record<string, string | number>) =>
  Object.entries(values).reduce((text, [k, v]) => text.replace(`{${k}}`, String(v)), template);
const data = (fixture: Fixture): CourseScenario => {
  if (!fixture.data) throw new Error('the scenario has no course: its Given step makes one');
  return fixture.data;
};

/** Signs `user` in on this page: their warm-up session replaces the previous persona's cookies. */
async function switchTo(context: BrowserContext, user: TestUser) {
  await context.clearCookies();
  await useSession(context, user);
}
async function open(page: Page, path: string) {
  await page.goto(path);
  await settle(page);
}
async function axeClean(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
}
const mainNav = (page: Page) => page.getByRole('navigation', { name: t('shell:nav.label') });
const myCourses = (page: Page) => page.getByRole('region', { name: t('dashboard:courses.title') });
async function openOverview(page: Page) {
  await open(page, '/dashboard');
  await expect(page.getByText(/^Načítám blok/)).toHaveCount(0);
}

Given(
  'učitelka {string} má publikovaný kurz, jehož prostřední kapitolu žádný student číst nesmí',
  async ({ courses }, _teacher: string) => {
    await courses.make('hidden-middle');
  },
);

Given(
  'učitelka {string} má publikovaný kurz s jedinou kapitolou zpřístupněnou jen skupině studenta {string}',
  async ({ courses }, _teacher: string, _student: string) => {
    await courses.make('group-only');
  },
);

When(
  'student {string} otevře ten kurz z bloku Moje kurzy na přehledu',
  async ({ page, context, courses }, user: TestUser) => {
    const { course } = data(courses);
    await switchTo(context, user);
    await openOverview(page);
    const action = fill(t('dashboard:linkLabel'), { action: t('dashboard:courses.open'), name: course.name });
    await myCourses(page).getByRole('link', { name: action }).click();
    await expect(page).toHaveURL(new RegExp(`/courses/${course.id}$`));
    await expect(page.getByRole('heading', { level: 1, name: course.name })).toBeVisible();
  },
);

When('otevře z kurzu jeho první kapitolu', async ({ page, courses }) => {
  const { chapters, course } = data(courses);
  const list = page.getByRole('list', { name: t('courses:page.chapters') });
  // CRS-006: the middle chapter is not readable for the student, so the course page does not list it.
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(list.getByRole('link', { name: chapters[1]!.name })).toHaveCount(0);
  await list.getByRole('link', { name: chapters[0]!.name }).click();
  await expect(page).toHaveURL(new RegExp(`/chapters/${chapters[0]!.id}\\?.*course=${course.id}`));
  await expect(page.getByRole('heading', { level: 1, name: chapters[0]!.name })).toBeVisible();
});

When('na konci kapitoly zvolí Další kapitola', async ({ page, courses }) => {
  const { chapters } = data(courses);
  const next = page.getByRole('link', { name: fill(t('chapters:reader.course.next'), { name: chapters[2]!.name }) });
  await expect(next).toBeVisible();
  await next.click();
});

Then('je na třetí kapitole kurzu a nabízí se mu Zpět na kurz', async ({ page, courses }) => {
  const { chapters, course } = data(courses);
  await expect(page).toHaveURL(new RegExp(`/chapters/${chapters[2]!.id}\\?.*course=${course.id}`));
  await expect(page.getByRole('heading', { level: 1, name: chapters[2]!.name })).toBeVisible();
  const back = page.getByRole('link', { name: t('chapters:reader.course.back') });
  await expect(back).toBeVisible();
  await expect(back).toHaveAttribute('href', `/courses/${course.id}`);
});

Then('student {string} ten kurz v Moje kurzy má', async ({ page, context, courses }, user: TestUser) => {
  const { course } = data(courses);
  await switchTo(context, user);
  await openOverview(page);
  await expect(myCourses(page).getByText(course.name, { exact: true })).toBeVisible();
});

Then(
  'student {string} ten kurz v Moje kurzy nemá a jeho stránka je pro něj 404',
  async ({ page, context, courses }, user: TestUser) => {
    const { course } = data(courses);
    await switchTo(context, user);
    await openOverview(page);
    await expect(myCourses(page)).toBeVisible();
    await expect(myCourses(page).getByText(course.name, { exact: true })).toHaveCount(0);
    // The API: not in his visible courses, and the course itself is a 404 (D7, CRS-025).
    const api = await apiAs(user);
    try {
      const listed = (await (await api.get('/api/courses?visible=true&size=100')).json()) as {
        elements: { id: string }[];
      };
      expect(listed.elements.map((c) => c.id)).not.toContain(course.id);
      expect((await api.get(`/api/courses/${course.id}`)).status()).toBe(404);
    } finally {
      await api.dispose();
    }
    await open(page, `/courses/${course.id}`);
    await expect(page.getByRole('heading', { level: 1, name: t('courses:page.errorTitle') })).toBeVisible();
    await expect(page.getByText(t('courses:page.missing'))).toBeVisible();
  },
);

// #389 (NAV-009, CRS-027, D7): a chapter removed from the course while the student has the one before it open.
Given(
  'učitelka {string} má publikovaný kurz tří kapitol, které student {string} čte jen díky zpřístupnění kurzu',
  async ({ courses }, _teacher: string, _student: string) => {
    await courses.make('through-course');
  },
);

When(
  'student {string} otevře v kurzu jeho první kapitolu a vidí Další kapitola na druhou',
  async ({ page, context, courses }, user: TestUser) => {
    const { chapters, course } = data(courses);
    await switchTo(context, user);
    await open(page, `/chapters/${chapters[0]!.id}?course=${course.id}`);
    await expect(page.getByRole('heading', { level: 1, name: chapters[0]!.name })).toBeVisible();
    const next = page.getByRole('link', { name: fill(t('chapters:reader.course.next'), { name: chapters[1]!.name }) });
    await expect(next).toBeVisible();
    await expect(next).toHaveAttribute('href', `/chapters/${chapters[1]!.id}?course=${course.id}`);
  },
);

When('učitelka mezitím druhou kapitolu z kurzu odebere', async ({ courses }) => {
  await courses.removeChapter(1);
});

When('student ve stejném okně zvolí Další kapitola na druhou kapitolu', async ({ page, courses }) => {
  const { chapters } = data(courses);
  // The link on screen is the one loaded with the chapter (stale): it still names the removed chapter.
  await page.getByRole('link', { name: fill(t('chapters:reader.course.next'), { name: chapters[1]!.name }) }).click();
});

Then('je na třetí kapitole kurzu, ne na stránce chyby', async ({ page, courses }) => {
  const { chapters, course } = data(courses);
  await expect(page).toHaveURL(new RegExp(`/chapters/${chapters[2]!.id}\\?.*course=${course.id}`));
  await expect(page.getByRole('heading', { level: 1, name: chapters[2]!.name })).toBeVisible();
  await expect(page.getByText(t('chapters:reader.error.title'))).toHaveCount(0);
});

Then(
  'odkaz na odebranou kapitolu v kurzu vede zpět na kurz a neříká, že je odkaz neúplný',
  async ({ page, courses }) => {
    const { chapters, course } = data(courses);
    await open(page, `/chapters/${chapters[1]!.id}?course=${course.id}`);
    await expect(page.getByRole('heading', { level: 1, name: t('chapters:reader.error.title') })).toBeVisible();
    await expect(page.getByText(t('chapters:reader.error.inCourse'))).toBeVisible();
    await expect(page.getByText(t('chapters:reader.error.missing'))).toHaveCount(0);
    const back = page.getByRole('link', { name: t('chapters:reader.course.back') });
    await expect(back).toHaveAttribute('href', `/courses/${course.id}`);
    await back.click();
    await expect(page).toHaveURL(new RegExp(`/courses/${course.id}$`));
    await expect(page.getByRole('heading', { level: 1, name: course.name })).toBeVisible();
  },
);

// #389 (CH-030): "Zpět na kurz" shows what the reader has just read, without a reload.
Given(
  'učitelka {string} má publikovaný kurz s jedinou kapitolou o jedné podkapitole',
  async ({ courses }, _teacher: string) => {
    await courses.make('one-subchapter');
  },
);

When('student {string} otevře z kurzu jeho kapitolu a dočte ji', async ({ page, context, courses }, user: TestUser) => {
  const { chapters, course } = data(courses);
  await switchTo(context, user);
  await open(page, `/courses/${course.id}`);
  await page
    .getByRole('list', { name: t('courses:page.chapters') })
    .getByRole('link', { name: chapters[0]!.name })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: chapters[0]!.name })).toBeVisible();
  // The subchapter is short: its end is on screen, so it is read at once ("Přečteno 1 z 1").
  await page.getByText('Krátký text jediné podkapitoly.').scrollIntoViewIfNeeded();
  await expect(
    // The same text the reader shows (kapitoly.steps.ts "pruh postupu hlásí přečteno"): its ICU numbers filled in.
    page.getByText(
      catalogText('chapters:reader.progress.count')
        .replace('{read, number}', String(1))
        .replace('{total, number}', String(1)),
    ),
  ).toBeVisible();
});

When('zvolí Zpět na kurz', async ({ page, courses }) => {
  const { course } = data(courses);
  await page.getByRole('link', { name: t('chapters:reader.course.back') }).click();
  await expect(page).toHaveURL(new RegExp(`/courses/${course.id}$`));
});

Then('stránka kurzu bez znovunačtení ukazuje kapitolu jako přečtenou', async ({ page, courses }) => {
  const { chapters } = data(courses);
  const row = page
    .getByRole('list', { name: t('courses:page.chapters') })
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name: chapters[0]!.name }) });
  await expect(row.getByText(t('common:reading.read'), { exact: true })).toBeVisible();
  await expect(row.getByText(/^Rozečteno/)).toHaveCount(0);
  await expect(page.getByText(fill(t('courses:page.progress'), { read: 1, total: 1 }))).toBeVisible();
});

// #430 (CH-030): the overview's "Pokračovat ve čtení" after the chapter was read to the end, without a reload. A cheap
// smoke check of the whole path: the race it guards against (the list read answered before the reader's last write) is
// rare on a fast stack, so this passes most of the time even without the fix. The guard is the reader's unit test
// (ChapterReader.test.tsx "#430 CH-030").
const readingBlock = (page: Page) => page.getByRole('region', { name: t('dashboard:reading.title') });

Given('student {string} jeho kapitolu otevřel a nedočetl', async ({ courses }, user: TestUser) => {
  await courses.openedBy(user, 0);
});

When(
  'student {string} ji otevře z bloku Pokračovat ve čtení na přehledu a dočte ji',
  async ({ page, context, courses }, user: TestUser) => {
    const { chapters } = data(courses);
    await switchTo(context, user);
    await openOverview(page);
    const action = fill(t('dashboard:linkLabel'), { action: t('dashboard:reading.continue'), name: chapters[0]!.name });
    await readingBlock(page).getByRole('link', { name: action }).click();
    await expect(page.getByRole('heading', { level: 1, name: chapters[0]!.name })).toBeVisible();
    await page.getByText('Krátký text jediné podkapitoly.').scrollIntoViewIfNeeded();
    await expect(
      page.getByText(
        catalogText('chapters:reader.progress.count')
          .replace('{read, number}', String(1))
          .replace('{total, number}', String(1)),
      ),
    ).toBeVisible();
    // A page that is not loaded again keeps this mark (the next steps check there was no reload).
    await page.evaluate(() => ((window as unknown as { e2eNoReload?: boolean }).e2eNoReload = true));
  },
);

When('zvolí v hlavní navigaci Přehled', async ({ page }) => {
  await mainNav(page)
    .getByRole('link', { name: t('shell:nav.dashboard'), exact: true })
    .click();
  await expect(page).toHaveURL(/\/dashboard$/);
});

Then('přehled bez znovunačtení tu kapitolu mezi rozečtenými nemá', async ({ page, courses }) => {
  const { chapters } = data(courses);
  const block = readingBlock(page);
  // The block in its normal state (its items, or the empty text), not loading or failed: "not listed" means something.
  await expect(
    block
      .getByRole('listitem')
      .or(block.getByText(t('dashboard:reading.empty')))
      .first(),
  ).toBeVisible();
  await expect(page.getByText(/^Načítám blok/)).toHaveCount(0);
  await expect(page.getByText(fill(t('dashboard:error.title'), { title: t('dashboard:reading.title') }))).toHaveCount(
    0,
  );
  await expect(block.getByText(chapters[0]!.name, { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { e2eNoReload?: boolean }).e2eNoReload)).toBe(true);
});

// #381: "Kurzy" is a main navigation item of its own (the remote courses at /courses), not a link of the chapters.
When('student {string} na přehledu zvolí v hlavní navigaci Kurzy', async ({ page, context }, user: TestUser) => {
  await switchTo(context, user);
  await openOverview(page);
  await mainNav(page)
    .getByRole('link', { name: t('shell:nav.courses'), exact: true })
    .click();
});

Then(
  'je na výpisu kurzů, kde ten kurz má, a položka Kurzy je v hlavní navigaci aktuální',
  async ({ page, courses }) => {
    const { course } = data(courses);
    await expect(page).toHaveURL(/\/courses$/);
    const list = page.getByRole('list', { name: t('courses:list.title') });
    await expect(list.getByText(course.name, { exact: true })).toBeVisible();
    const nav = mainNav(page);
    await expect(nav.getByRole('link', { name: t('shell:nav.courses'), exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(nav.getByRole('link', { name: t('shell:nav.chapters'), exact: true })).not.toHaveAttribute(
      'aria-current',
      'page',
    );
  },
);

// #457: the order in which a teacher builds content, the same for every role; Kurzy last.
Then('hlavní navigace má pořadí Přehled, Modely, Kapitoly, Kvízy, Kurzy', async ({ page }) => {
  await expect(mainNav(page).getByRole('link')).toHaveText(
    ['dashboard', 'models', 'chapters', 'quizzes', 'courses'].map((item) => t(`shell:nav.${item}`)),
  );
});

/** A save without a change sends nothing, so the description gets a new text first. */
const changeCourse = (page: Page) =>
  page.getByRole('textbox', { name: t('courses:editor.description') }).fill(`Popis ${Date.now()}`);

// #385: an own save keeps the form (and the page) mounted, so the keyboard stays on "Uložit kurz", not on <body>.
/** Enter on the focused "Uložit kurz": resolves once its PUT answered and the course was read again after it. */
async function saveByEnter(page: Page, courseId: string) {
  const path = `/api/courses/${courseId}`;
  const answered = page.waitForResponse((r) => r.request().method() === 'PUT' && new URL(r.url()).pathname === path);
  // The editor reads the course only once and then after a save (no background refetch), so the next GET is the save's.
  const reread = page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === path);
  await page.keyboard.press('Enter');
  expect((await answered).status()).toBe(200);
  await reread;
}

When(
  'učitelka {string} v editoru kurzu uloží kurz klávesou Enter',
  async ({ page, context, courses }, who: TestUser) => {
    const { course } = data(courses);
    await switchTo(context, who);
    await open(page, `/courses/${course.id}/edit`);
    await expect(page.getByRole('list', { name: t('courses:editor.chapters.list') })).toBeVisible();
    await changeCourse(page);
    await page.getByRole('button', { name: t('courses:editor.save') }).focus();
    await saveByEnter(page, course.id);
  },
);

Then('se kurz uloží a fokus zůstane na Uložit kurz', async ({ page, courses }) => {
  const { course } = data(courses);
  const toasts = page.getByRole('region', { name: t('shell:toast.region') });
  await expect(toasts.getByRole('alertdialog', { name: t('courses:editor.saved') })).toBeVisible();
  const save = page.getByRole('button', { name: t('courses:editor.save') });
  await expect(save).not.toHaveAttribute('data-pending');
  // The course was read again after the save (the listings and this course): the button that had the focus has it.
  await expect(save).toBeFocused();
  // A second Enter saves again: 200 with the version the first save got (a stale one would be the 409).
  await changeCourse(page);
  await save.focus();
  await saveByEnter(page, course.id);
  await expect(save).not.toHaveAttribute('data-pending');
  await expect(page.getByRole('alertdialog', { name: t('courses:editor.conflict.title') })).toHaveCount(0);
  await expect(save).toBeFocused();
});

// Playwright's Firefox build crashes the page while axe-core runs (skupiny.steps.ts, prehled.steps.ts); this suite runs
// on chromium, and Firefox would still run the rest.
Then(
  'na výpisu kurzů, stránce kurzu a v editoru kurzu, i s oznámením po uložení, není vážný problém přístupnosti',
  async ({ page, context, courses, browserName }) => {
    if (browserName === 'firefox') return;
    const { course } = data(courses);
    await switchTo(context, 'alice');
    await open(page, '/courses?scope=all');
    await expect(page.getByRole('list', { name: t('courses:list.title') })).toBeVisible();
    await axeClean(page);
    await open(page, `/courses/${course.id}`);
    await expect(page.getByRole('list', { name: t('courses:page.chapters') })).toBeVisible();
    await axeClean(page);
    await open(page, `/courses/${course.id}/edit`);
    await expect(page.getByRole('list', { name: t('courses:editor.chapters.list') })).toBeVisible();
    // #386: axe while the save's toast is on screen. The save makes the button pending (React Aria announces that
    // by reference to the button, its first announcement 100 ms late) and the course is read again (the form stays,
    // #385). Once the save is over, no announcement may name a missing element: on the bug one does for 7 s, with
    // the fix it is dropped within 150 ms. The toast (6 s) is still shown when axe runs.
    const save = page.getByRole('button', { name: t('courses:editor.save') });
    await changeCourse(page);
    await save.click();
    const toasts = page.getByRole('region', { name: t('shell:toast.region') });
    await expect(toasts.getByRole('alertdialog', { name: t('courses:editor.saved') })).toBeVisible();
    await expect(save).not.toHaveAttribute('data-pending');
    // Shorter than the announcer's 7 s, after which the bug's node would be gone by itself.
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            [...document.querySelectorAll('[data-live-announcer] [aria-labelledby]')].flatMap((node) =>
              (node.getAttribute('aria-labelledby') ?? '')
                .split(/\s+/)
                .filter((id) => id && !document.getElementById(id)),
            ),
          ),
        { timeout: 3_000 },
      )
      .toEqual([]);
    await expect(toasts.getByRole('alertdialog', { name: t('courses:editor.saved') })).toBeVisible();
    await axeClean(page);
    await expect(page.getByRole('list', { name: t('courses:editor.chapters.list') })).toBeVisible();
    await page.getByRole('button', { name: t('courses:access.add') }).click();
    await expect(page.getByRole('button', { name: t('access:add.submit') })).toBeVisible();
    await axeClean(page);
    await switchTo(context, 'bart');
    await open(page, `/courses/${course.id}`);
    await expect(page.getByRole('heading', { level: 1, name: course.name })).toBeVisible();
    await axeClean(page);
  },
);
