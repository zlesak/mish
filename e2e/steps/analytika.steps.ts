// Steps of features/analytika-prohlizec.feature (AN-7): the browser collector of learning events against the stack, seen
// through the page's network log. The seeded chapter and model come from the warm-up (`seed:chapter`, `seed:model`).
import { expect, type Page, type Request } from '@playwright/test';
import { createBdd, test as base } from 'playwright-bdd';
import type { TestUser } from '../lib/keycloak';
import { modelRendered, sceneCanvas } from '../lib/scene';
import { readSeed } from '../lib/seed';
import { useSession } from '../lib/session';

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
}

const test = base.extend<{ learning: Learning }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies by destructuring
  learning: async ({}, use) => use({ openedAt: 0, sent: [] }),
});
export { test };

const { Given, When, Then } = createBdd(test);

const INGEST = '/api/learning-events';
const body = (r: Request) => r.postDataJSON() as Batch;
const progressBar = (page: Page) => page.getByRole('navigation', { name: /^Podkapitoly: / });

function record(page: Page, learning: Learning) {
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === INGEST) learning.sent.push({ at: Date.now(), request });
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
