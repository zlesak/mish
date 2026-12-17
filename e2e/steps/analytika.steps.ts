// Steps of features/analytika-prohlizec.feature (AN-7, AN-8): the browser collector of learning events against the stack,
// seen through the page's network log. The seeded chapter and model come from the warm-up (`seed:chapter`, `seed:model`).
// The objection scenario (AN-8) was written without a stack: NOT RUN locally, to be verified by the first CI run.
import { expect, type Page, type Request } from '@playwright/test';
import { createBdd, test as base } from 'playwright-bdd';
import type { TestUser } from '../lib/keycloak';
import { apiAs } from '../lib/api';
import { modelRendered, sceneCanvas } from '../lib/scene';
import { readSeed } from '../lib/seed';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';

interface Batch {
  release: string;
  events: { kind: string; [key: string]: unknown }[];
}
interface Learning {
  /** When the page was opened (ms). */
  openedAt: number;
  /** Requests to the ingest with the time they were sent. */
  sent: { at: number; request: Request }[];
  /** The seeded chapter, once opened. */
  chapterId?: string;
  /** What GET /api/analytics/me/data answered about the objection, in order (AN-8). */
  objection: unknown[];
  /** How many times the page asked for /release.json: the collector's loader runs only with no objection (AN-8). */
  releaseAsked: number;
}

const test = base.extend<{ learning: Learning }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies by destructuring
  learning: async ({}, use) => use({ openedAt: 0, sent: [], objection: [], releaseAsked: 0 }),
});
export { test };

const { Given, When, Then, After } = createBdd(test);

const INGEST = '/api/learning-events';
const ME_DATA = '/api/analytics/me/data';
const body = (r: Request) => r.postDataJSON() as Batch;
const progressBar = (page: Page) => page.getByRole('navigation', { name: /^Podkapitoly: / });

function record(page: Page, learning: Learning) {
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path === INGEST) learning.sent.push({ at: Date.now(), request });
    if (path === '/release.json') learning.releaseAsked++;
  });
  page.on('response', (response) => {
    if (new URL(response.url()).pathname !== ME_DATA || response.request().method() !== 'GET') return;
    void response
      .json()
      .then((b: { objection?: { objection?: unknown } }) => learning.objection.push(b.objection?.objection))
      .catch(() => learning.objection.push(`status ${response.status()}`));
  });
}

/** Hides the page the way the browser does when the tab goes to the background (visibilitychange → hidden). */
async function hide(page: Page) {
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

async function openChapter(page: Page, learning: Learning) {
  const chapterId = readSeed().chapter;
  if (!chapterId) throw new Error('no seeded chapter; run the warm-up project first');
  learning.chapterId = chapterId;
  record(page, learning);
  learning.openedAt = Date.now();
  await page.goto(`/chapters/${chapterId}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  await expect(progressBar(page)).toBeVisible();
}

Given('příznak {string} je pro prohlížeč vypnutý', async ({ page }, flag: string) => {
  await page.route('**/api/flags', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...((await response.json()) as object), [flag]: false } });
  });
});

Given(
  /^(?:student|učitel) "([a-z]+)" otevře testovací kapitolu a stránka zaznamenává dávky učebních událostí$/,
  async ({ page, context, learning }, user: string) => {
    await useSession(context, user as TestUser);
    await openChapter(page, learning);
  },
);

Given(
  'student {string} otevře testovací model a stránka zaznamenává dávky učebních událostí',
  async ({ page, context, learning, browserName }, user: TestUser) => {
    // Headless Firefox on the GPU-less runner has no WebGL 2: no scene is drawn, so there is no model to view or turn
    // (the same skip as the view-cube test in specs/scene.spec.ts; Full CI of PR #282). Chromium keeps the scenario.
    test.skip(browserName === 'firefox', 'no WebGL 2 in headless Firefox on the runner');
    const modelId = readSeed().model;
    if (!modelId) throw new Error('no seeded model; run the warm-up project first');
    await useSession(context, user);
    record(page, learning);
    learning.openedAt = Date.now();
    await page.goto(`/models/${modelId}`);
    await modelRendered(page);
  },
);

When('po 2 s přejde v pruhu postupu na další podkapitolu', async ({ page }) => {
  await page.waitForTimeout(2_000);
  const buttons = progressBar(page).getByRole('button');
  const current = await buttons.evaluateAll((all) => all.findIndex((b) => b.getAttribute('aria-current') !== null));
  await buttons.nth(current >= 0 && current + 1 < (await buttons.count()) ? current + 1 : 0).click();
});

When('model myší otočí', async ({ page }) => {
  await sceneCanvas(page).scrollIntoViewIfNeeded();
  const box = await sceneCanvas(page).boundingBox();
  if (!box) throw new Error('no scene canvas');
  // The canvas can be taller than the viewport: press in the middle of its visible part.
  const viewport = page.viewportSize()!.height;
  const cx = box.x + box.width / 2;
  const cy = (Math.max(box.y, 0) + Math.min(box.y + box.height, viewport)) / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 60, cy + 20, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(1_000);
});

When('se stránka skryje', async ({ page }) => {
  await hide(page);
});

Then('první dávka odejde nejdřív 30 s po otevření a nese dobu na první podkapitole', async ({ learning }) => {
  await expect.poll(() => learning.sent.length, { timeout: 45_000, intervals: [500] }).toBe(1);
  const [first] = learning.sent;
  expect(first!.at - learning.openedAt).toBeGreaterThanOrEqual(29_000);
  const batch = body(first!.request);
  expect(batch.release).toMatch(/\S/);
  expect(batch.events).toEqual([
    expect.objectContaining({
      kind: 'subchapter-dwell',
      chapterId: learning.chapterId,
      durationMs: expect.any(Number),
    }),
  ]);
  expect(batch.events[0]!['durationMs']).toBeGreaterThanOrEqual(1_000);
});

Then('odejde druhá dávka s dobou na další podkapitole', async ({ learning }) => {
  await expect.poll(() => learning.sent.length, { timeout: 10_000 }).toBe(2);
  const [first, second] = learning.sent.map((s) => body(s.request));
  expect(second!.events).toEqual([
    expect.objectContaining({ kind: 'subchapter-dwell', chapterId: learning.chapterId }),
  ]);
  expect(second!.events[0]!['subchapterId']).not.toBe(first!.events[0]!['subchapterId']);
});

Then('odejde jedna dávka s prohlížením testovacího modelu a aspoň jedním otočením', async ({ learning }) => {
  await expect.poll(() => learning.sent.length, { timeout: 10_000 }).toBe(1);
  const [view] = body(learning.sent[0]!.request).events;
  expect(view).toMatchObject({ kind: 'model-view', modelId: readSeed().model, zoom: 0, tex: 0 });
  expect(view!['rot']).toBeGreaterThanOrEqual(1);
  expect(view!['durationMs']).toBeGreaterThanOrEqual(1_000);
});

Then('všechny dávky měly token jen v hlavičce Authorization a server je přijal se stavem 202', async ({ learning }) => {
  expect(learning.sent.length).toBeGreaterThan(0);
  for (const { request } of learning.sent) {
    const url = new URL(request.url());
    expect(url.search, 'nothing in the query').toBe('');
    const token = (await request.allHeaders())['authorization'];
    expect(token).toMatch(/^Bearer \S+$/);
    expect(request.url()).not.toContain(token!.slice('Bearer '.length));
    expect(request.method()).toBe('POST');
    expect((await request.response())?.status()).toBe(202);
  }
});

Then('neodejde žádná dávka učebních událostí', async ({ page, learning }) => {
  // The hide send is immediate (fetch keepalive right in visibilitychange); a short wait covers a slow loader.
  await page.waitForTimeout(3_000);
  expect(learning.sent).toEqual([]);
});

// ------------------------------------------------------------------------------------------- AN-8: the objection

const PREFERENCES = '/api/analytics/me/preferences';
const objectionBox = (page: Page) =>
  page
    .getByRole('region', { name: catalogText('shell:profile.data.title') })
    .getByRole('checkbox', { name: catalogText('shell:profile.data.objection.label') });

/** Client-side navigation (React Router listens to popstate): the page, its remotes and their collectors stay loaded. */
async function navigateInApp(page: Page, path: string) {
  await page.evaluate((to) => {
    window.history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

After({ tags: '@namitka' }, async () => {
  // bart is shared by every scenario: never leave his objection standing (the server would drop his batches).
  const api = await apiAs('bart');
  try {
    await api.put(PREFERENCES, { data: { objection: false } });
  } finally {
    await api.dispose();
  }
});

When('v aplikaci přejde do profilu a zaškrtne námitku proti sběru', async ({ page, learning }) => {
  // Not vacuous (DEVCR-AN-8 #4): the chapter's collector was running before the objection – the server said "no
  // objection" and the loader asked for release.json (it does so only then). Otherwise "no batch" proves nothing.
  await expect.poll(() => learning.objection, { timeout: 15_000 }).toContain(false);
  await expect.poll(() => learning.releaseAsked, { timeout: 15_000 }).toBeGreaterThan(0);
  // A marker that a reload would lose (checked at the end).
  await page.evaluate(() => Object.assign(window, { __mishNoReload: true }));
  await navigateInApp(page, '/profile');
  const box = objectionBox(page);
  await expect(box).not.toBeChecked();
  const saved = page.waitForResponse(
    (r) => new URL(r.url()).pathname === PREFERENCES && r.request().method() === 'PUT',
  );
  // click(), not check(): the box is controlled by the server's answer, so it ticks only after the PUT – Playwright's
  // check() asserts the state right after the click and fails on slower engines (firefox, webkit)
  await box.click();
  expect((await saved).status()).toBe(200);
  await expect(box).toBeChecked();
});

When('se v aplikaci vrátí ke kapitole', async ({ page, learning }) => {
  await navigateInApp(page, `/chapters/${learning.chapterId}`);
  await expect(progressBar(page)).toBeVisible();
});

Then('stránka se mezitím neobnovila', async ({ page }) => {
  expect(await page.evaluate(() => (window as { __mishNoReload?: boolean }).__mishNoReload)).toBe(true);
});

Then('po zpětvzetí námitky v profilu je přepínač zase nezaškrtnutý', async ({ page }) => {
  await navigateInApp(page, '/profile');
  const box = objectionBox(page);
  await expect(box).toBeChecked();
  const withdrawn = page.waitForResponse(
    (r) => new URL(r.url()).pathname === PREFERENCES && r.request().method() === 'PUT',
  );
  await box.click();
  expect((await withdrawn).status()).toBe(200);
  await expect(box).not.toBeChecked();
});
