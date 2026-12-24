// #385 A: after a client-side navigation to a remote's page that has its own loading state, the focus ends on the new
// page's main content (the skip link target, navigationFocus.ts), not on <body>. The loading page used to take the
// focus and then be replaced by the loaded page (another component, so a new <main>), which dropped it. A student opens
// a course, a chapter and a quiz from the overview by keyboard (Enter on a focused link), as in the issue.
import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { apiAs, createChapterViaApi, deleteChapterViaApi } from '../lib/api';
import { createPublishedCourse, deleteCourseViaApi } from '../lib/courses';
import { createQuizViaApi, type QuizFixture } from '../lib/quiz-player-fixture';
import { deleteQuiz } from '../lib/quiz-results';
import { settle } from '../lib/routes';
import { readSeed } from '../lib/seed';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';

/**
 * bart, not erik: the overview's empty-state scenario (prehled.feature) needs erik to have read nothing, and opening a
 * chapter in the reader records reading progress. bart has progress and attempts from other specs anyway; everything
 * this spec reads or starts is on a chapter, course and quiz of its own, deleted afterwards.
 */
const STUDENT = 'bart' as const;
const GREETING = catalogText('dashboard:greeting').split('{name}')[0]!;
const linkLabel = (action: string, name: string) =>
  catalogText('dashboard:linkLabel').replace('{action}', action).replace('{name}', name);
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

let alice: APIRequestContext;
let course: { id: string; name: string };
let chapter: { id: string; name: string };
let quiz: QuizFixture;

test.beforeAll(async () => {
  alice = await apiAs('alice');
  const modelId = readSeed().model;
  if (!modelId) throw new Error('no seeded model: run the warm-up project first (lib/seed.ts)');
  const run = randomUUID().slice(0, 8);
  // Published, so granted to all signed-in users (lib/courses.ts); bart's reading progress on it goes with it.
  const name = `Kapitola fokusu ${run} (e2e)`;
  const created = await createChapterViaApi(alice, { name, modelId });
  const published = await alice.post(`/api/chapters/${created.id}/publish`, { data: { version: created.version } });
  if (!published.ok()) throw new Error(`publish chapter ${created.id}: ${published.status()}`);
  chapter = { id: created.id, name };
  // "Moje kurzy" shows the first five by name: "0 0 …" sorts before the other specs' "0 Kurz …" courses.
  const courseName = `0 0 Kurz fokusu ${run} (e2e)`;
  course = { id: (await createPublishedCourse(alice, courseName, [chapter.id])).id, name: courseName };
  // The newest published quiz is in "Nově publikováno" (bart's "Kvízy k vyplnění" may be full of running attempts).
  quiz = await createQuizViaApi(alice, { texture: false, timeLimit: 0 });
});

test.afterAll(async () => {
  try {
    if (course) await deleteCourseViaApi(alice, course.id);
    if (quiz) await deleteQuiz(alice, quiz.id);
    if (chapter) {
      const current = await alice.get(`/api/chapters/${chapter.id}`);
      if (current.ok())
        await deleteChapterViaApi(alice, {
          id: chapter.id,
          version: ((await current.json()) as { version: number }).version,
        });
    }
  } finally {
    await alice.dispose();
  }
});

async function openOverview(page: Page) {
  await page.goto('/dashboard');
  await settle(page);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(GREETING);
  await expect(page.getByText(/^Načítám blok/)).toHaveCount(0);
}

/** Enter on a focused link: the keyboard way into the page. */
async function enter(page: Page, link: Locator) {
  await link.focus();
  await expect(link).toBeFocused();
  await page.keyboard.press('Enter');
}

/** The page has loaded (its h1, no request in flight) and the focus stayed on its main content. */
async function expectFocusOnMain(page: Page, path: string | RegExp, heading: string | RegExp) {
  await expect(page).toHaveURL(typeof path === 'string' ? new RegExp(`${escape(path)}$`) : path);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
  await settle(page);
  // One read after the page settled (not a retrying assertion): a focus that reached <main> and dropped to <body> with
  // the loading page's remount must fail here.
  expect(await page.evaluate(() => document.activeElement?.id ?? null)).toBe('main-content');
}

test.describe('#385 A: focus after a navigation into a remote page with a loading state', () => {
  test.beforeEach(async ({ context }) => {
    await useSession(context, STUDENT);
  });

  test(
    'overview → course → chapter: the focus is on the main content of each page',
    { tag: ['@shell', '@stack'] },
    async ({ page }) => {
      await openOverview(page);
      await enter(
        page,
        page.getByRole('link', { name: linkLabel(catalogText('dashboard:courses.open'), course.name) }),
      );
      await expectFocusOnMain(page, `/courses/${course.id}`, course.name);

      // A chapter of its own: bart has not started it, so the course offers "Začít: <chapter>".
      const start = page
        .getByRole('main')
        .getByRole('link', { name: catalogText('courses:page.start').replace('{name}', chapter.name) });
      await enter(page, start);
      // The reader's text exists only on the loaded reader, not on its loading page.
      await expect(page.locator('#chapter-text')).toBeVisible();
      await expectFocusOnMain(page, new RegExp(`/chapters/${chapter.id}`), chapter.name);
    },
  );

  test(
    'overview → quiz → "Spustit kvíz": the focus is on the main content of each page',
    { tag: ['@shell', '@stack'] },
    async ({ page }) => {
      await openOverview(page);
      await enter(
        page,
        page.getByRole('link', {
          name: linkLabel(
            catalogText('dashboard:news.openQuiz'),
            catalogText('dashboard:news.quiz').replace('{name}', quiz.name),
          ),
        }),
      );
      await expectFocusOnMain(page, `/quizzes/${quiz.id}`, quiz.name);

      await enter(page, page.getByRole('link', { name: catalogText('quizzes:detail.start.button') }));
      await expect(page.locator('#quiz-step')).toBeVisible();
      await expectFocusOnMain(page, `/quizzes/${quiz.id}/attempt`, quiz.name);
    },
  );
});

// #762: the header and the account menu, which the flows above never press. The menu loaded the whole application anew
// (React Aria keeps the press to itself), so the focus stayed on <body>. A slow answer is a part that arrives late:
// past a second the shell's loading page stands in for the old one (#763).
test.describe('#762: focus after a navigation from the header, the account menu, Back and a link in the page', () => {
  test.beforeEach(async ({ context }) => {
    await useSession(context, STUDENT);
  });

  const header = (page: Page) =>
    page.getByRole('banner').getByRole('link', { name: catalogText('shell:nav.chapters') });
  const profile = (page: Page) => page.getByRole('menuitem', { name: catalogText('shell:account.profile') });
  const account = (page: Page) =>
    page.getByRole('banner').getByRole('button', {
      name: new RegExp(`^${escape(catalogText('shell:account.signedInAs').split('{name}')[0]!)}`),
    });

  for (const [speed, delay] of [
    ['a fast answer', 0],
    ['a slow answer', 2000],
  ] as const) {
    test(`with ${speed}`, { tag: ['@shell', '@stack'] }, async ({ page }) => {
      await openOverview(page);
      // A mark that a new load of the application would drop.
      await page.evaluate(() => Object.assign(window, { sameDocument: true }));
      if (delay > 0)
        await page.route(/\/static\/js\/async\/|\/remotes\/|\/api\//, async (route) => {
          await new Promise((resolve) => setTimeout(resolve, delay));
          await route.continue();
        });
      const arrived = async (path: string | RegExp, heading: string | RegExp) => {
        await expectFocusOnMain(page, path, heading);
        expect(await page.evaluate(() => 'sameDocument' in window)).toBe(true);
      };

      await account(page).click();
      await profile(page).click();
      await arrived('/profile', catalogText('shell:profile.title'));

      await enter(page, header(page));
      await arrived('/chapters', catalogText('chapters:page.title'));

      await page.getByRole('main').getByRole('link', { name: chapter.name }).click();
      // #763: a slow step inside a part of the application shows the loading page (its h1 is read, not shown).
      if (delay > 0)
        await expect(page.getByRole('heading', { level: 1, name: catalogText('shell:remote.loading') })).toBeAttached();
      await expect(page.locator('#chapter-text')).toBeVisible();
      await arrived(new RegExp(`/chapters/${chapter.id}`), chapter.name);

      await page.goBack();
      await arrived('/chapters', catalogText('chapters:page.title'));

      // #763: after such a step a change of the query alone leaves the focus, so typed text stays whole.
      const search = page.getByRole('main').getByRole('searchbox');
      await search.pressSequentially('abcdef', { delay: 100 });
      await expect(search).toHaveValue('abcdef');
      await expect(search).toBeFocused();
      await expect(page).toHaveURL(/\?q=abcdef$/);

      // The menu by keyboard: it gives the focus back to its button, which the next page must not keep.
      await account(page).focus();
      await page.keyboard.press('Enter');
      await expect(profile(page)).toBeVisible();
      await enter(page, profile(page));
      await arrived('/profile', catalogText('shell:profile.title'));
    });
  }
});
