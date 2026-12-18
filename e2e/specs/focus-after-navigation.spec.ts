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
