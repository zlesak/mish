// LCP and CLS per route (docs/nfr.md, TS-06, VO-01): every route the app links to, plus the scene routes, loaded cold
// SAMPLES times on the reference network (10 Mbit/s, 40 ms RTT, Chrome DevTools emulation) and judged at p75.
// M2-14: the M2 routes (models, chapters) also signed in, over the seeded content, and the first display of the
// seeded model (nfr.md "První zobrazení modelu" < 5 s on its own network, 50 Mbit/s and 20 ms). M3-12: the M3 routes
// (quizzes) signed in too, the attempt and the result over a quiz and an attempt made for the run.
// Runs in its own project after the functional suite, one load at a time, so the numbers are not other tests' noise.
// Results: test-results/vitals/<route>.json (CI artifact) and one console line per route.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { remotes } from '../../apps/shell/src/remotes';
import { hrefs as quizHrefs } from '../../apps/quizzes/src/routes';
import { apiAs } from '../lib/api';
import { createQuizViaApi } from '../lib/quiz-player-fixture';
import type { TestUser } from '../lib/keycloak';
import { notSwept, routeList } from '../lib/route-list';
import { settle } from '../lib/routes';
import { expectTexturedModel, MODEL_RENDERED } from '../lib/scene';
import { readSeed } from '../lib/seed';
import { useSession } from '../lib/session';
import {
  CLS_LIMIT,
  FIRST_MODEL_LIMIT_MS,
  MODEL_NETWORK,
  observeVitals,
  p75,
  readVitals,
  REFERENCE_NETWORK,
  SAMPLES,
  vitalsProblems,
  type VitalsSample,
} from '../lib/vitals';

test.describe.configure({ mode: 'serial' });

const VITALS_DIR = path.resolve(import.meta.dirname, '../test-results/vitals');

/** A cold page (fresh context = empty cache, no service worker) on `network`, signed in as `user` when given. */
async function coldPage<T>(
  browser: Browser,
  baseURL: string,
  network: { downloadBitsPerSecond: number; rttMs: number },
  user: TestUser | undefined,
  use: (page: Page, context: BrowserContext) => Promise<T>,
): Promise<T> {
  const context = await browser.newContext({ baseURL, ignoreHTTPSErrors: true, locale: 'cs-CZ' });
  try {
    if (user) await useSession(context, user);
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: network.rttMs,
      downloadThroughput: network.downloadBitsPerSecond / 8,
      uploadThroughput: network.downloadBitsPerSecond / 8,
    });
    return await use(page, context);
  } finally {
    await context.close();
  }
}

/** One cold load on the reference network. */
const sample = (browser: Browser, baseURL: string, route: string, user?: TestUser) =>
  coldPage(browser, baseURL, REFERENCE_NETWORK, user, async (page) => {
    await page.addInitScript(observeVitals);
    await page.goto(route);
    await settle(page);
    // Layout shifts after the content settled still count (e.g. a late remote); read once the network is idle.
    return readVitals(page);
  });

/** SAMPLES cold loads per route, one console line and one JSON file each; returns the routes' problems. */
async function measureRoutes(browser: Browser, baseURL: string, routes: string[], user?: TestUser) {
  mkdirSync(VITALS_DIR, { recursive: true });
  const problems: string[] = [];
  for (const route of routes) {
    const samples: VitalsSample[] = [];
    for (let i = 0; i < SAMPLES; i++) samples.push(await sample(browser, baseURL, route, user));
    const label = user ? `${route} (${user})` : route;
    const lcp = samples.map((s) => (s.lcp === null ? '–' : Math.round(s.lcp))).join(' / ');
    console.log(`${label}: LCP ${lcp} ms, CLS ${samples.map((s) => s.cls.toFixed(3)).join(' / ')}`);
    // Diagnostics for a route close to the limit: which elements moved in the worst load (CI runners differ from
    // local machines, so the log is the only place to see it).
    const worst = samples.reduce((a, b) => (b.cls > a.cls ? b : a));
    if (worst.cls > CLS_LIMIT / 10)
      for (const shift of [...(worst.shifts ?? [])].sort((a, b) => b.value - a.value).slice(0, 5))
        console.log(
          `  shift ${shift.value.toFixed(3)} at ${shift.at} ms: ` +
            shift.sources.map((src) => `${src.node} ${src.from} → ${src.to}`).join('; '),
        );
    const name = (route === '/' ? 'home' : route.slice(1).replaceAll('/', '_')) + (user ? `.${user}` : '');
    writeFileSync(
      path.join(VITALS_DIR, `${name}.json`),
      JSON.stringify({ route, user: user ?? null, network: REFERENCE_NETWORK, samples }, null, 2),
    );
    problems.push(...vitalsProblems(label, samples));
  }
  return problems;
}

test(
  'LCP < 2.5 s and CLS <= 0.1 at p75 on every route (reference network)',
  { tag: ['@perf'] },
  async ({ browser, baseURL }) => {
    test.setTimeout(600_000);
    // Every listed page a visitor can open (role routes need a sign-in first; the next test covers the M2 ones).
    const found = routeList.filter((r) => !r.role && !notSwept[r.template]).map((r) => r.path);
    expect(await measureRoutes(browser, baseURL!, found)).toEqual([]);
  },
);

/** Listed routes of the M2 remotes (models, chapters), with the seeded ids. */
const m2Routes = routeList.filter((r) =>
  [remotes.models.basePath, remotes.chapters.basePath].some((base) => r.template.startsWith(base)),
);

test(
  'M2 routes signed in, over the seeded content: LCP < 2.5 s and CLS <= 0.1 at p75 (teacher every route, student his)',
  { tag: ['@perf', '@stack'] },
  async ({ browser, baseURL }) => {
    test.setTimeout(1_200_000);
    expect(m2Routes.length, 'the M2 remotes list their routes').toBeGreaterThanOrEqual(8);
    const problems = [
      // alice owns the seeded model and chapter: every route, edit pages included.
      ...(await measureRoutes(
        browser,
        baseURL!,
        m2Routes.map((r) => r.path),
        'alice',
      )),
      // bart reads: the listings and the details (the role routes are the 403 page for him, swept elsewhere).
      ...(await measureRoutes(
        browser,
        baseURL!,
        m2Routes.filter((r) => !r.role).map((r) => r.path),
        'bart',
      )),
    ];
    expect(problems).toEqual([]);
  },
);

// V11-10 (R54, R55): the overview after sign-in is a role route, so the visitor test above skips it. Student (seven calls
// with "Moje studium" and "Moje kurzy") and teacher (eight) on the seeded stack; the blocks keep their height while they load, so CLS stays under 0.1.
test(
  'the overview /dashboard signed in: LCP < 2.5 s and CLS <= 0.1 at p75 (student and teacher)',
  { tag: ['@perf', '@stack'] },
  async ({ browser, baseURL }) => {
    test.setTimeout(600_000);
    const problems = [
      ...(await measureRoutes(browser, baseURL!, ['/dashboard'], 'bart')),
      ...(await measureRoutes(browser, baseURL!, ['/dashboard'], 'alice')),
    ];
    expect(problems).toEqual([]);
  },
);

/** Listed routes of the M3 remote (quizzes) with the seeded quiz; attempt and result get their own data below. */
const m3Routes = routeList.filter((r) => r.template.startsWith(remotes.quizzes.basePath));

/**
 * A quiz without a limit (no expiry during the samples), one finished attempt of bart and a second one left running:
 * the attempt route then shows its resume question ("Pokračovat"), the result route his result.
 */
async function attemptAndResult(): Promise<{ attempt: string; result: string }> {
  const alice = await apiAs('alice');
  const bart = await apiAs('bart');
  try {
    const quiz = await createQuizViaApi(alice, { texture: false, timeLimit: 0 });
    const started = await bart.post('/api/attempts', { data: { quizId: quiz.id } });
    // A failed start must say so here, not later as a submit to /attempts/undefined (DEVCR-M3-12 NIT-7).
    if (!started.ok()) throw new Error(`start: ${started.status()} ${await started.text()}`);
    const { attemptId } = (await started.json()) as { attemptId: string };
    const submitted = await bart.post(`/api/attempts/${attemptId}/submit`, {
      headers: { 'Idempotency-Key': randomUUID() },
      data: { answers: [] },
    });
    if (!submitted.ok()) throw new Error(`submit: ${submitted.status()} ${await submitted.text()}`);
    const { id } = (await submitted.json()) as { id: string };
    // The attempt page starts nothing by being opened: the second attempt is started here.
    const second = await bart.post('/api/attempts', { data: { quizId: quiz.id } });
    if (!second.ok()) throw new Error(`second start: ${second.status()} ${await second.text()}`);
    const base = remotes.quizzes.basePath;
    return { attempt: quizHrefs.attempt(base, quiz.id), result: quizHrefs.result(base, id) };
  } finally {
    await alice.dispose();
    await bart.dispose();
  }
}

test(
  'M3 routes signed in, over the seeded quiz: LCP < 2.5 s and CLS <= 0.1 at p75 (teacher his routes, student his)',
  { tag: ['@perf', '@stack', '@quizzes'] },
  async ({ browser, baseURL }) => {
    test.setTimeout(1_200_000);
    expect(m3Routes.length, 'the quizzes remote lists its routes').toBeGreaterThanOrEqual(8);
    const own = await attemptAndResult();
    // The placeholder examples of the attempt and the result (never a real page) are replaced by the run's own data.
    const listed = (filter: (r: (typeof m3Routes)[number]) => boolean) =>
      m3Routes
        .filter(filter)
        .filter((r) => !r.template.endsWith('/attempt') && !r.template.endsWith('/:resultId'))
        .map((r) => r.path);
    const problems = [
      // alice owns the seeded quiz: every route but the attempt (a teacher can take a quiz, it is bart's path here).
      ...(await measureRoutes(
        browser,
        baseURL!,
        listed(() => true),
        'alice',
      )),
      // bart: the listing, the detail, "Moje výsledky", a running attempt and a result.
      ...(await measureRoutes(browser, baseURL!, [...listed((r) => !r.role), own.attempt, own.result], 'bart')),
    ];
    expect(problems).toEqual([]);
  },
);

test(
  'first display of the seeded model: detail opened → textured scene < 5 s at p75 (nfr.md, 50 Mbit/s, 20 ms)',
  { tag: ['@perf', '@stack', '@models'] },
  async ({ browser, baseURL }) => {
    test.setTimeout(600_000);
    const modelId = readSeed().model;
    if (!modelId) throw new Error('no seeded model: the warm-up project seeds the stack first');
    const times: number[] = [];
    for (let i = 0; i < SAMPLES; i++)
      times.push(
        await coldPage(browser, baseURL!, MODEL_NETWORK, 'bart', async (page) => {
          await page.goto(`/models/${modelId}`);
          // The texture is part of "displayed" (nfr.md); the viewer's mark comes after the first frame with the
          // model and its main texture, and the picture check proves the texture is really on screen.
          await expectTexturedModel(page);
          return page.evaluate((mark) => performance.getEntriesByName(mark)[0]!.startTime, MODEL_RENDERED);
        }),
      );
    console.log(`first model display (bart, ${modelId}): ${times.map((t) => Math.round(t)).join(' / ')} ms`);
    mkdirSync(VITALS_DIR, { recursive: true });
    writeFileSync(
      path.join(VITALS_DIR, 'first-model-display.json'),
      JSON.stringify({ route: '/models/:modelId', network: MODEL_NETWORK, times }, null, 2),
    );
    expect(p75(times), `p75 of ${times.map((t) => Math.round(t)).join(', ')} ms`).toBeLessThan(FIRST_MODEL_LIMIT_MS);
  },
);
