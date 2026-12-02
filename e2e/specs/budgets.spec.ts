// MF-05: first load of every route against the budget rows of docs/nfr.md, measured from the release's chunk maps
// (not from mf-manifest.json, which lists no files for the @mish/ui entries). gzip -9 of each downloaded script.
//
// "First load" = every script requested until the network is idle, plus a settle period: any script requested after
// the network went idle fails the test (code must not slip past the budget by loading late; code that is meant to
// load later must wait for a user action, like the account menu).
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  checkRouteBudget,
  unexpectedListingUiEntries,
  type MeasuredFile,
  type RouteResult,
} from '@mish/mf-config/checks';
import { remoteList, remotes } from '../../apps/shell/src/remotes';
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
  { path: '/', h1: texts.shell.home.title },
  { path: '/informace', h1: texts.shell.info.title },
  { path: '/neexistuje', h1: texts.shell.notFound.title },
  // The overview after sign-in (V11-10, R54): a lazy page of the shell; its h1 greets the user by name. As a student
  // (five calls) and as a teacher (seven): the chunk is the same, the data come after the first load.
  { path: '/prehled', h1: greeting, user: 'bart', as: 'prehled_bart' },
  { path: '/prehled', h1: greeting, user: 'alice', as: 'prehled_alice' },
  ...remoteList.flatMap((name): BudgetRoute[] => [
    // The start page of a remote is its listing (models, chapters): nfr.md 270 kB holds only with lazy extras (M2-3).
    { path: remotes[name].basePath, h1: remoteTexts[name]!.page.title, listing: true },
    // Two segments: one would be a well-formed id of the remote's detail route (M2-7/M2-8).
    { path: `${remotes[name].basePath}/neexistuje/dal`, h1: texts.shell.notFound.title },
  ]),
  // The models listing as a teacher sees it (M2-7): filter bar with the scope switch, rows, pagination – an anonymous
  // visitor gets only the sign-in notice, which would undermeasure the listing.
  { path: '/models', h1: texts.models.page.title, listing: true, user: 'alice', as: 'models_alice' },
  // The upload form (M2-7): its own chunk with the upload components; dialogs only when one opens.
  { path: '/models/novy', h1: texts.models.create.title, user: 'alice', as: 'models_novy' },
  // A route with a scene (@mish/3d-viewer + three): measured once the model is drawn; 250 kB viewer row, 600 kB route.
  { path: seededModel, h1: SEED_MODEL_NAME, scene: true, user: 'alice', as: 'models_seed' },
  // The chapters listing as a teacher sees it (M2-8): filter bar with the scope switch, state badges, rows.
  { path: '/chapters', h1: texts.chapters.page.title, listing: true, user: 'alice', as: 'chapters_alice' },
  // The reader of the seeded chapter as a student (M2-8): content renderer and the scene of its first subchapter.
  // Opened on its first subchapter explicitly: without an anchor the reader resumes on the user's last one, which other
  // specs move (CH-031).
  {
    path: seededChapter,
    query: '?podkapitola=s1',
    h1: SEED_CHAPTER_NAME,
    scene: true,
    user: 'bart',
    as: 'chapters_seed',
  },
  // The chapter editor as a teacher (M2-10): the editor page and the rich-text editor library in its own chunk (nfr.md
  // `editor` row ≤ 160 kB, the route ≤ 600 kB like a route with a scene); no scene until a model preview is asked for.
  { path: '/chapters/novy', h1: texts.chapters.editor.title.create, user: 'alice', as: 'chapters_novy' },
  // The quizzes listing as a teacher sees it (M3-7): filter bar with the scope switch, state badges, rows. Signed in
  // on purpose: an anonymous visitor gets only the sign-in notice, which would undermeasure the listing.
  { path: '/quizzes', h1: texts.quizzes.page.title, listing: true, user: 'alice', as: 'quizzes_alice' },
  // The same as a student sees it: the last-result query of the rows comes on top.
  { path: '/quizzes', h1: texts.quizzes.page.title, listing: true, user: 'bart', as: 'quizzes_bart' },
  // The detail of the seeded quiz as a student (M3-7): parameters, attempts state, last result; no dialogs, no player.
  { path: seededQuiz, h1: SEED_QUIZ_NAME, user: 'bart', as: 'quizzes_seed' },
];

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
    const late = requested.slice(idle);

    const files = measure(requested);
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
