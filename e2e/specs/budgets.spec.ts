// MF-05: first load of every route against the budget rows of docs/nfr.md, measured from the release's chunk maps
// (not from mf-manifest.json, which lists no files for the @mish/ui entries). gzip -9 of each downloaded script.
//
// "First load" = every script requested until the network is idle, plus a settle period: any script requested after
// the network went idle fails the test (code must not slip past the budget by loading late; code that is meant to
// load later must wait for a user action, like the account menu).
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  checkRouteBudget,
  unexpectedListingUiEntries,
  type MeasuredFile,
  type RouteResult,
} from '@mish/mf-config/checks';
import { remoteList, remotes } from '../../apps/shell/src/remotes';
import { STAGE_ARMED_MARK, STAGE_MARKS } from '../../apps/shell/src/landing/stageGate';
import { measure, recordJs, remoteTexts, texts, uiEntriesIn } from '../lib/release';
import type { TestUser } from '../lib/keycloak';
import { readSeed, SEED_MODEL_NAME } from '../lib/seed';
import { SEED_CHAPTER_NAME } from '../lib/seed-chapter';
import { SEED_QUIZ_NAME } from '../lib/seed-quiz';
import { useSession } from '../lib/session';

const SETTLE_MS = 3000;
/** "Dobrý den, <name>": the name comes from the token, so the test matches the text around it. */
const greeting = new RegExp(`^${texts.dashboard.greeting.replace('{name}', '.+')}$`);
/** performance mark of @mish/3d-viewer after the first frame with the model (MODEL_RENDERED_MARK). */
const MODEL_RENDERED = 'mish:model-rendered';

interface BudgetRoute {
  path: string | (() => string);
  h1: string | RegExp;
  listing?: true;
  scene?: true;
  /** Added to the address the page opens (not to the route measured): e.g. the subchapter whose scene is measured. */
  query?: string;
  /** Measured signed in as this user (on the stack): what a teacher's listing or a real model's scene downloads. */
  user?: TestUser;
  /** File name of the result (a route measured twice, e.g. anonymous and signed in). */
  as?: string;
  /**
   * The route upgrades itself with the scene after its first load (the landing stage, #295). Its first load is what was
   * requested before the gate armed the stage (`mish:stage-armed`, stageGate.ts); the upgrade has its own test below.
   */
  lazyScene?: true;
}

/** The seeded model (lib/seed.ts); read when the test runs, after the warm-up seeded it. */
const seededModel = () => {
  const id = readSeed().model;
  if (!id) throw new Error('no seeded model: run the warm-up project first (lib/seed.ts)');
  return `/models/${id}`;
};

/** The seeded chapter (lib/seed-chapter.ts); read when the test runs, after the warm-up seeded it. */
const seededChapter = () => {
  const id = readSeed().chapter;
  if (!id) throw new Error('no seeded chapter: run the warm-up project first (lib/seed.ts)');
  return `/chapters/${id}`;
};

/** The seeded quiz (lib/seed-quiz.ts); read when the test runs, after the warm-up seeded it. */
const seededQuiz = () => {
  const id = readSeed().quiz;
  if (!id) throw new Error('no seeded quiz: run the warm-up project first (lib/seed.ts)');
  return `/quizzes/${id}`;
};

/** Shell pages, and for every remote of the release its start page and a sub-route (an unknown one: the 404). */
const routes: BudgetRoute[] = [
  { path: '/', h1: texts.shell.home.title, lazyScene: true },
  { path: '/info', h1: texts.shell.info.title },
  { path: '/does-not-exist', h1: texts.shell.notFound.title },
  // The overview after sign-in (V11-10, R54): a lazy page of the shell; its h1 greets the user by name. As a student
  // (five calls) and as a teacher (seven): the chunk is the same, the data come after the first load.
  { path: '/dashboard', h1: greeting, user: 'bart', as: 'dashboard_bart' },
  { path: '/dashboard', h1: greeting, user: 'alice', as: 'dashboard_alice' },
  ...remoteList.flatMap((name): BudgetRoute[] => [
    // The start page of a remote is its listing (models, chapters): nfr.md 270 kB holds only with lazy extras (M2-3).
    { path: remotes[name].basePath, h1: remoteTexts[name]!.page.title, listing: true },
    // Two segments: one would be a well-formed id of the remote's detail route (M2-7/M2-8).
    { path: `${remotes[name].basePath}/does-not-exist/more`, h1: texts.shell.notFound.title },
  ]),
  // The models listing as a teacher sees it (M2-7): filter bar with the scope switch, rows, pagination – an anonymous
  // visitor gets only the sign-in notice, which would undermeasure the listing.
  { path: '/models', h1: texts.models.page.title, listing: true, user: 'alice', as: 'models_alice' },
  // The upload form (M2-7): its own chunk with the upload components; dialogs only when one opens.
  { path: '/models/new', h1: texts.models.create.title, user: 'alice', as: 'models_new' },
  // A route with a scene (@mish/3d-viewer + three): measured once the model is drawn; 250 kB viewer row, 600 kB route.
  { path: seededModel, h1: SEED_MODEL_NAME, scene: true, user: 'alice', as: 'models_seed' },
  // The chapters listing as a teacher sees it (M2-8): filter bar with the scope switch, state badges, rows.
  { path: '/chapters', h1: texts.chapters.page.title, listing: true, user: 'alice', as: 'chapters_alice' },
  // The reader of the seeded chapter as a student (M2-8): content renderer and the scene of its first subchapter.
  // Opened on its first subchapter explicitly: without an anchor the reader resumes on the user's last one, which other
  // specs move (CH-031).
  {
    path: seededChapter,
    query: '?subchapter=s1',
    h1: SEED_CHAPTER_NAME,
    scene: true,
    user: 'bart',
    as: 'chapters_seed',
  },
  // The chapter editor as a teacher (M2-10): the editor page and the rich-text editor library in its own chunk (nfr.md
  // `editor` row ≤ 160 kB, the route ≤ 600 kB like a route with a scene); no scene until a model preview is asked for.
  { path: '/chapters/new', h1: texts.chapters.editor.title.create, user: 'alice', as: 'chapters_new' },
  // The quizzes listing as a teacher sees it (M3-7): filter bar with the scope switch, state badges, rows. Signed in
  // on purpose: an anonymous visitor gets only the sign-in notice, which would undermeasure the listing.
  { path: '/quizzes', h1: texts.quizzes.page.title, listing: true, user: 'alice', as: 'quizzes_alice' },
  // The same as a student sees it: the last-result query of the rows comes on top.
  { path: '/quizzes', h1: texts.quizzes.page.title, listing: true, user: 'bart', as: 'quizzes_bart' },
  // The detail of the seeded quiz as a student (M3-7): parameters, attempts state, last result; no dialogs, no player.
  { path: seededQuiz, h1: SEED_QUIZ_NAME, user: 'bart', as: 'quizzes_seed' },
];

/** `performance.now()` of the stage gate's arming mark, or `null` when it did not arm (no WebGL 2, light connection). */
const stageArmedAt = (page: Page) =>
  page.evaluate((mark) => performance.getEntriesByName(mark)[0]?.startTime ?? null, STAGE_ARMED_MARK);

/** The script requests (in order) that started before `time` (resource timing; the first start of every path counts). */
async function requestedBefore(page: Page, requested: readonly string[], time: number): Promise<string[]> {
  const starts = await page.evaluate(() => {
    const first: Record<string, number> = {};
    for (const entry of performance.getEntriesByType('resource'))
      first[new URL(entry.name).pathname] ??= entry.startTime;
    return first;
  });
  return requested.filter((file) => (starts[file] ?? 0) < time);
}

/** One JSON per route in test-results/route-budgets/ (the numbers for the report and the CI artifact). */
function save(result: RouteResult, files: MeasuredFile[], as?: string): void {
  const dir = path.resolve(import.meta.dirname, '../test-results/route-budgets');
  mkdirSync(dir, { recursive: true });
  const name = as ?? (result.route === '/' ? 'home' : result.route.slice(1).replaceAll('/', '_'));
  writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ ...result, files }, null, 2));
}

for (const route of routes) {
  const label = route.as ?? (typeof route.path === 'string' ? route.path : 'seeded');
  const tag = route.user ? ['@platform', '@stack'] : ['@platform'];
  test(`route ${label} stays within the nfr.md budgets`, { tag }, async ({ page, context }) => {
    if (route.user) await useSession(context, route.user);
    const requested = recordJs(page);
    const routePath = typeof route.path === 'string' ? route.path : route.path();
    await page.goto(`${routePath}${route.query ?? ''}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(route.h1);
    if (route.user) await expect(page.getByRole('button', { name: new RegExp(route.user, 'i') })).toBeVisible();
    if (route.scene)
      await page.waitForFunction((mark) => performance.getEntriesByName(mark).length > 0, MODEL_RENDERED);
    await page.waitForLoadState('networkidle');
    const idle = requested.length;
    await page.waitForTimeout(SETTLE_MS);
    // A route with a lazy scene: what the gate let in after it armed the stage is the upgrade, not the first load.
    const armedAt = route.lazyScene ? await stageArmedAt(page) : null;
    if (armedAt !== null) {
      const loadEnd = await page.evaluate(
        () => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).loadEventEnd,
      );
      expect.soft(armedAt, 'the stage is armed only after the load event').toBeGreaterThan(loadEnd);
    }
    const firstLoad = armedAt === null ? requested : await requestedBefore(page, requested, armedAt);
    const late = firstLoad.slice(Math.min(idle, firstLoad.length));

    const files = measure(firstLoad);
    const result = checkRouteBudget(routePath, files);
    save(result, files, route.as);
    const kB = (n: number) => (n / 1000).toFixed(1);
    console.log(
      `${label}: total ${kB(result.totals.total)} kB = shell ${kB(result.totals.shell)} + shared ${kB(result.totals.shared)}` +
        ` + remoteEntry ${kB(result.totals.remoteEntry)} + remote ${kB(result.totals.remote)} + scene ${kB(result.totals.scene)} + editor ${kB(result.totals.editor)}`,
    );
    expect.soft(late, 'scripts requested after the network went idle').toEqual([]);
    // nfr.md condition of the 225 kB row: the header's user menu (popover stack) is not part of the first load.
    expect.soft(uiEntriesIn(requested).has('menu'), 'menu downloaded on first load').toBe(false);
    // M2-3: a listing downloads only the measured @mish/ui entries on first load; the filter panel's date-field,
    // dialogs and upload components load on demand (listingFirstLoadUiEntries in @mish/mf-config/checks).
    if (route.listing)
      expect
        .soft(unexpectedListingUiEntries(uiEntriesIn(requested)), 'eager @mish/ui entries on a listing')
        .toEqual([]);
    expect.soft(result.violations).toEqual([]);
    // The scene code is counted in its own row only where a scene is shown; every other route has none of it.
    expect.soft(result.totals.scene > 0, 'scene code downloaded').toBe(!!route.scene);
  });
}

// #295: the landing stage's viewer (@mish/3d-viewer + three) is not part of the first load of `/`. The gate (stageGate.ts)
// sets `mish:stage-armed` after load, an idle moment, the WebGL 2 probe and visibility. No scene file may start before
// that mark, the mark must come after the page's load event and largest paint, and after it the upgrade stays within the
// scene row and the route total of a route with a scene. The limits are the ones of nfr.md, unchanged. A stage that
// imports the viewer eagerly (or arms at once) fails the first two checks.
test(
  'route / fetches the stage viewer only after the gate armed it, which is after load and largest paint, within the scene row',
  {
    tag: ['@platform'],
  },
  async ({ page }) => {
    const requested = recordJs(page);
    await page.route('**/api/summary', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ models: 1, chapters: 1, quizzes: 1 }),
      }),
    );
    await page.addInitScript(() => {
      (window as unknown as { lcp: number }).lcp = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) (window as unknown as { lcp: number }).lcp = entry.startTime;
      }).observe({ type: 'largest-contentful-paint', buffered: true });
    });
    await page.goto('/');
    test.skip(
      !(await page.evaluate(() => {
        try {
          return !!document.createElement('canvas').getContext('webgl2');
        } catch {
          return false;
        }
      })),
      'this browser has no WebGL 2: the stage stays at its poster',
    );
    await expect(page.locator('main [data-stage]')).toHaveAttribute('data-stage', 'live', { timeout: 30_000 });
    await page.waitForLoadState('networkidle');
    const files = measure(requested);
    const sceneFiles = files.filter((file) => file.kind === 'scene');
    expect(sceneFiles.length, 'scene files downloaded by the upgrade').toBeGreaterThan(0);
    const timing = await page.evaluate(
      (mark) => ({
        armed: performance.getEntriesByName(mark)[0]?.startTime,
        loadEnd: (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).loadEventEnd,
        lcp: (window as unknown as { lcp: number }).lcp,
        starts: Object.fromEntries(
          performance.getEntriesByType('resource').map((entry) => [new URL(entry.name).pathname, entry.startTime]),
        ),
      }),
      STAGE_ARMED_MARK,
    );
    expect(timing.armed, 'the gate sets mish:stage-armed').toBeDefined();
    // Every step of the gate left its mark, in the order of the steps.
    const marks = await page.evaluate(
      (names) => names.map((name) => performance.getEntriesByName(name)[0]?.startTime),
      Object.values(STAGE_MARKS),
    );
    expect(
      marks.every((time) => time !== undefined),
      `marks ${Object.keys(STAGE_MARKS).join(', ')}: ${marks}`,
    ).toBe(true);
    expect(marks, 'load <= poster <= idle <= visible <= armed').toEqual([...(marks as number[])].sort((a, b) => a - b));
    expect(timing.armed!, 'armed after the load event').toBeGreaterThan(timing.loadEnd);
    expect(timing.armed!, 'armed after the largest contentful paint').toBeGreaterThan(timing.lcp);
    for (const file of sceneFiles) {
      expect(timing.starts[file.path], `${file.path} started before the stage was armed`).toBeGreaterThanOrEqual(
        timing.armed!,
      );
    }
    const result = checkRouteBudget('/', files);
    save(result, files, 'home_stage_live');
    expect.soft(result.violations).toEqual([]);
    expect.soft(result.totals.scene, 'viewer and three, gzip').toBeLessThanOrEqual(250_000);
  },
);

// The gate waits for the poster picture, so the viewer never competes with the paint that is the page's largest: with the
// picture held back, nothing arms and no scene file starts until it has arrived and been painted. An eager gate (one that
// arms at mount, before the page loaded) fails this every time, not only when it loses a race with the load event.
test(
  'route / does not arm the stage nor fetch the viewer before the poster picture has arrived',
  {
    tag: ['@platform'],
  },
  async ({ page }) => {
    const requested = recordJs(page);
    await page.route('**/landing/stage/poster.webp', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      await route.continue();
    });
    await page.route('**/api/summary', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }),
    );
    await page.goto('/');
    test.skip(
      !(await page.evaluate(() => {
        try {
          return !!document.createElement('canvas').getContext('webgl2');
        } catch {
          return false;
        }
      })),
      'this browser has no WebGL 2: the stage stays at its poster',
    );
    await expect(page.locator('main [data-stage]')).toHaveAttribute('data-stage', 'live', { timeout: 30_000 });
    const timing = await page.evaluate(
      (marks) => ({
        armed: performance.getEntriesByName(marks.armed)[0]?.startTime,
        poster: performance.getEntriesByName(marks.poster)[0]?.startTime,
        imageEnd: (
          performance.getEntriesByType('resource').find((e) => e.name.endsWith('/landing/stage/poster.webp')) as
            PerformanceResourceTiming | undefined
        )?.responseEnd,
        starts: Object.fromEntries(
          performance.getEntriesByType('resource').map((entry) => [new URL(entry.name).pathname, entry.startTime]),
        ),
      }),
      STAGE_MARKS,
    );
    expect(timing.imageEnd, 'the held poster picture arrived').toBeGreaterThan(1500);
    expect(timing.armed!, 'armed after the poster picture arrived').toBeGreaterThan(timing.imageEnd!);
    expect(timing.poster!, 'poster step after the picture arrived').toBeGreaterThan(timing.imageEnd!);
    for (const file of measure(requested).filter((f) => f.kind === 'scene'))
      expect(timing.starts[file.path], `${file.path} before the poster picture arrived`).toBeGreaterThan(
        timing.imageEnd!,
      );
  },
);
