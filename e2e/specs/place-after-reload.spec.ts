// #772: a reload keeps the reader's place. WebKit restored it on the pre-rendered markup and lost it when the application
// replaced that; a page that loads its content after the start was too short for it in every browser.
import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { apiAs, createChapterViaApi, deleteChapterViaApi } from '../lib/api';
import { settle } from '../lib/routes';
import { readSeed } from '../lib/seed';
import { useSession } from '../lib/session';
import { texts } from '../lib/texts';

/** Low enough for every page here to be longer than the window by more than the place. */
const PLACE = 700;
test.use({ viewport: { width: 1280, height: 600 } });

const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY));

/** Two frames: whatever puts a place back does it a frame after the page is there. */
const painted = (page: Page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
const scrollToPlace = async (page: Page, top = PLACE) => {
  await page.evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' }), top);
  await expect.poll(() => scrollY(page)).toBe(top);
};

/** Scrolls to the place, reloads and waits for the application and then for the place. */
async function keepsItsPlace(page: Page, ready: () => Promise<unknown>) {
  await ready();
  await scrollToPlace(page);
  await page.reload();
  await ready();
  await expect.poll(() => scrollY(page)).toBe(PLACE);
}

test.describe('#772: the place on the page after a reload', () => {
  for (const [name, path] of [
    ['the landing page', '/'],
    ['the information page', '/info'],
  ] as const) {
    test(`is kept on ${name}`, { tag: ['@shell', '@cross-browser'] }, async ({ page }) => {
      await page.goto(path);
      await keepsItsPlace(page, () => settle(page));
    });
  }

  test('is the top again once the page was left there', { tag: ['@shell', '@cross-browser'] }, async ({ page }) => {
    await page.goto('/info');
    await keepsItsPlace(page, () => settle(page));
    await scrollToPlace(page, 0);
    await page.reload();
    await settle(page);
    await painted(page);
    expect(await scrollY(page)).toBe(0);
  });

  test(
    'is left to a reader who scrolled before it started',
    { tag: ['@shell', '@cross-browser'] },
    async ({ page }) => {
      await page.goto('/');
      await settle(page);
      await scrollToPlace(page);
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route(/\.js$/, async (route) => {
        if (!route.request().url().includes('page-init')) await held;
        await route.continue();
      });
      await page.reload({ waitUntil: 'commit' });
      // The pre-rendered page, long enough to scroll in.
      await expect(page.locator('footer')).toBeVisible();
      await scrollToPlace(page, 250);
      release();
      await settle(page);
      await painted(page);
      // WebKit takes the reader to the top when the application replaces the pre-rendered markup. Without WebGL 2 the
      // landing page's choices then become text, and the page moves a few pixels to keep the heading in sight in place:
      // still where the reader scrolled, not at the place left before the reload.
      expect(await scrollY(page)).toBeLessThan(300);
    },
  );

  test('does not follow the reader to the next page', { tag: ['@shell', '@cross-browser'] }, async ({ page }) => {
    await page.goto('/info');
    await keepsItsPlace(page, () => settle(page));
    await page.locator('header a[href="/"]').evaluate((link: HTMLElement) => link.click());
    await expect(page).toHaveURL('/');
    await settle(page);
    await painted(page);
    expect(await scrollY(page)).toBe(0);
  });

  test('is kept for each page of the history', { tag: ['@shell', '@cross-browser'] }, async ({ page }) => {
    await page.goto('/info');
    await settle(page);
    await scrollToPlace(page);
    // Another document, another page of the application left scrolled and reloaded, and back.
    await page.goto('about:blank');
    await page.goto('/');
    await keepsItsPlace(page, () => settle(page));
    await page.goBack();
    await page.goBack();
    await settle(page);
    await expect.poll(() => scrollY(page)).toBe(PLACE);
  });

  test('of an address with a fragment is its section', { tag: ['@shell', '@cross-browser'] }, async ({ page }) => {
    await page.goto('/info#cookies');
    await settle(page);
    await expect(page.locator('#cookies')).toBeInViewport();
    await page.reload();
    await settle(page);
    await expect(page.locator('#cookies')).toBeInViewport();
  });
});

/** A link of the application followed to `path` without a press, which the page would take for the reader's. */
async function follow(page: Page, path: string) {
  await page
    .locator(`a[href="${path}"]`)
    .first()
    .evaluate((link: HTMLElement) => link.click());
  await expect(page).toHaveURL(path);
  await settle(page);
}

/** Holds back every script asked for from now on, but the one of the head; returns what lets them go. */
async function holdScripts(page: Page) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\.js$/, async (route) => {
    if (!route.request().url().includes('page-init')) await held;
    await route.continue();
  });
  return release;
}

/** Holds back the part of the information page alone, the one that carries its texts' keys. */
async function holdInfoPage(page: Page) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/static\/js\/async\//, async (route) => {
    // A connection reset would leave the part, of any page, unanswered for good.
    const response = await route.fetch({ maxRetries: 3 });
    if ((await response.text()).includes('info:accessibilityText')) await held;
    await route.fulfill({ response });
  });
  return release;
}
/** A link followed while its page is not there yet: nothing to settle on. */
async function followHeld(page: Page, path: string) {
  await page
    .locator(`a[href="${path}"]`)
    .first()
    .evaluate((link: HTMLElement) => link.click());
  await expect(page).toHaveURL(path);
}
/** Back or Forward to `path`, without waiting for a page that may not be there. */
async function step(page: Page, direction: 'back' | 'forward', path: string) {
  await page.evaluate((to) => window.history[to](), direction);
  await expect(page).toHaveURL(path);
}

// What is scrolled while a page is on its way is the page before it, or the loading page: neither is noted for it.
test.describe('#791: a page that is not on the screen yet', () => {
  const tag = ['@shell', '@cross-browser'];

  for (const [name, second] of [
    ['Back and Forward during the wait', undefined],
    ['a second link during the wait', '/help'],
  ] as const) {
    test(`opens at its top after ${name}`, { tag }, async ({ page }) => {
      await page.goto('/');
      await settle(page);
      await scrollToPlace(page);
      const release = await holdInfoPage(page);
      await followHeld(page, '/info');
      if (second) {
        await followHeld(page, second);
        await settle(page);
        release();
        await step(page, 'back', '/info');
      } else {
        await step(page, 'back', '/');
        release();
        await settle(page);
        await step(page, 'forward', '/info');
      }
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.info.title);
      await settle(page);
      await painted(page);
      expect(await scrollY(page)).toBe(0);
    });
  }

  test('keeps its place over a key pressed before a step away from a reload', { tag }, async ({ page }) => {
    await page.goto('/');
    await settle(page);
    await follow(page, '/info');
    await scrollToPlace(page);
    const release = await holdInfoPage(page);
    await page.reload({ waitUntil: 'commit' });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.shell.remote.loading);
    await page.keyboard.press('Alt');
    await step(page, 'back', '/');
    release();
    await settle(page);
    await step(page, 'forward', '/info');
    await settle(page);
    await expect.poll(() => scrollY(page)).toBe(PLACE);
  });

  test('keeps its place over a key pressed before a step away from its loading page', { tag }, async ({ page }) => {
    await page.goto('/info');
    await settle(page);
    await scrollToPlace(page);
    await follow(page, '/');
    await page.reload();
    await settle(page);
    const release = await holdInfoPage(page);
    await step(page, 'back', '/info');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.shell.remote.loading);
    await page.keyboard.press('Alt');
    await step(page, 'forward', '/');
    await step(page, 'back', '/info');
    release();
    await settle(page);
    await expect.poll(() => scrollY(page)).toBe(PLACE);
  });
});

// The information page is a part of its own: after a reload elsewhere it is not there yet when a step leads back to it.
test.describe('#791: the place on the page over Back and Forward', () => {
  const tag = ['@shell', '@cross-browser'];

  test('is kept by Back and Forward right after a reload', { tag }, async ({ page }) => {
    await page.goto('/');
    await settle(page);
    await follow(page, '/info');
    await scrollToPlace(page);
    await page.reload();
    await settle(page);
    await expect.poll(() => scrollY(page)).toBe(PLACE);
    await page.goBack();
    await expect(page).toHaveURL('/');
    await settle(page);
    await page.goForward();
    await expect(page).toHaveURL('/info');
    await settle(page);
    await expect.poll(() => scrollY(page)).toBe(PLACE);
  });

  test('is kept by Back over a reload', { tag }, async ({ page }) => {
    await page.goto('/info');
    await settle(page);
    await scrollToPlace(page);
    await follow(page, '/');
    await page.reload();
    await settle(page);
    await page.goBack();
    await expect(page).toHaveURL('/info');
    await settle(page);
    await expect.poll(() => scrollY(page)).toBe(PLACE);
  });

  test('is kept by Back where the page is busy and is sent to its top late', { tag }, async ({ page }) => {
    // React's work goes through a MessageChannel: put off, it comes frames after the page is there.
    await page.addInitScript(() => {
      const { postMessage } = MessagePort.prototype;
      MessagePort.prototype.postMessage = function (this: MessagePort, message: unknown) {
        const post = () => postMessage.call(this, message);
        if (document.documentElement.hasAttribute('data-busy')) setTimeout(post, 60);
        else post();
      };
    });
    await page.goto('/info');
    await settle(page);
    await scrollToPlace(page);
    await follow(page, '/');
    await page.reload();
    await settle(page);
    await page.evaluate(() => document.documentElement.setAttribute('data-busy', ''));
    await page.goBack();
    await expect(page).toHaveURL('/info');
    await settle(page);
    // The late scroll to the top comes after the place was there once.
    await page.waitForTimeout(500);
    await expect.poll(() => scrollY(page)).toBe(PLACE);
  });

  test('is not put on the loading page, and is there once the page is', { tag }, async ({ page }) => {
    await page.goto('/');
    await settle(page);
    await follow(page, '/info');
    await scrollToPlace(page);
    await page.goBack();
    await expect(page).toHaveURL('/');
    await page.reload();
    await settle(page);
    const release = await holdScripts(page);
    await page.goForward();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.shell.remote.loading);
    await painted(page);
    expect(await scrollY(page)).toBe(0);
    release();
    await settle(page);
    await expect.poll(() => scrollY(page)).toBe(PLACE);
  });

  // The same address a second time, and a way out by a link to a section, which says nothing of where it left from.
  for (const [name, again] of [
    ['typed again', (page: Page) => page.goto('/info')],
    [
      'come to again in the application',
      async (page: Page) => {
        await page.goBack();
        await settle(page);
        await follow(page, '/info');
      },
    ],
  ] as const) {
    test(`is the last one of a page ${name} and left by a link to a section`, { tag }, async ({ page }) => {
      if (name === 'typed again') {
        await page.goto('/info');
        await settle(page);
      } else {
        await page.goto('/');
        await settle(page);
        await follow(page, '/info');
      }
      await scrollToPlace(page, 500);
      if (name === 'typed again') await follow(page, '/');
      await again(page);
      await settle(page);
      await scrollToPlace(page, 200);
      await page
        .locator('main a[href$="#cookies"]')
        .first()
        .evaluate((link: HTMLElement) => link.click());
      await expect(page).toHaveURL('/info#cookies');
      await expect(page.locator('#cookies')).toBeInViewport();
      await step(page, 'back', '/info');
      await painted(page);
      await expect.poll(() => scrollY(page)).toBe(200);
    });
  }

  // A scroll from within the callback of a size observer that changes the size is reported as an error.
  test('is gone to outside the callback of the size observer', { tag }, async ({ page }) => {
    await page.addInitScript(() => {
      const errors: string[] = [];
      Object.assign(window, { errors });
      window.addEventListener('error', (event) => errors.push(event.message));
      const scrollTo = window.scrollTo.bind(window);
      let grown = 0;
      // The page grows a little with a scroll to a place, as one that loads what comes into view.
      window.scrollTo = ((options: ScrollToOptions) => {
        scrollTo(options);
        if (options.top && grown++ < 3) document.body.style.minHeight = `${document.body.offsetHeight + 1}px`;
      }) as typeof window.scrollTo;
    });
    await page.goto('/info');
    await settle(page);
    await scrollToPlace(page);
    await follow(page, '/');
    await page.reload();
    await settle(page);
    await page.goBack();
    await settle(page);
    await expect.poll(() => scrollY(page)).toBe(PLACE);
    await painted(page);
    await painted(page);
    expect(await page.evaluate(() => (window as unknown as { errors: string[] }).errors)).toEqual([]);
  });

  /** The information page, left scrolled for the landing page and come back to by Back. */
  async function returned(page: Page) {
    await page.goto('/info');
    await settle(page);
    await scrollToPlace(page, 1500);
    await follow(page, '/');
    await step(page, 'back', '/info');
    await settle(page);
    // The browser may be there a frame before the application is.
    await painted(page);
    await expect.poll(() => scrollY(page)).toBe(1500);
  }

  // Nothing but the clicks of the two links: what the return has set must not stay on for the entries after it.
  for (const [name, link, address] of [
    ['a section', 'main a[href$="#cookies"]', '/info#cookies'],
    ['the content', 'a[href="#main-content"]', '/info#main-content'],
  ] as const) {
    test(
      `is left to the browser by a link to ${name} after a Back that returned to a place`,
      { tag },
      async ({ page }) => {
        await returned(page);
        await scrollToPlace(page, 600);
        await page
          .locator(link)
          .first()
          .evaluate((element: HTMLElement) => element.click());
        await expect(page).toHaveURL(address);
        await expect.poll(() => scrollY(page)).not.toBe(600);
        await step(page, 'back', '/info');
        await painted(page);
        await expect.poll(() => scrollY(page)).toBe(600);
      },
    );
  }

  test(
    'is the top after a Back that changes only the query, also after a return to a place',
    { tag },
    async ({ page }) => {
      await returned(page);
      await scrollToPlace(page, 0);
      await page.evaluate(() => window.history.pushState(window.history.state, '', '/info?part=1'));
      await scrollToPlace(page, 900);
      await step(page, 'back', '/info');
      await painted(page);
      await expect.poll(() => scrollY(page)).toBe(0);
    },
  );

  // A screen reader, or "find" of the browser's menu: the page is scrolled and nothing else says so.
  test('is not come back to after a scroll without an input, though the page grows', { tag }, async ({ page }) => {
    await returned(page);
    await page.locator('h1').evaluate((heading) => heading.scrollIntoView());
    await expect.poll(() => scrollY(page)).toBeLessThan(600);
    // The scroll is heard of with the next frame.
    await painted(page);
    const at = await scrollY(page);
    await page.evaluate(() => (document.body.style.minHeight = `${document.body.offsetHeight + 200}px`));
    await painted(page);
    await painted(page);
    expect(await scrollY(page)).toBe(at);
  });

  test('is the top of a page that got shorter and was left there', { tag }, async ({ page }) => {
    await returned(page);
    await page.locator('main').evaluate((main: HTMLElement) => {
      main.style.height = '300px';
      main.style.overflow = 'hidden';
    });
    await scrollToPlace(page, 0);
    await follow(page, '/');
    await step(page, 'back', '/info');
    await settle(page);
    await painted(page);
    await painted(page);
    expect(await scrollY(page)).toBe(0);
  });

  // WebKit has scrolled to the section before it says it went there.
  test('is kept over Back and Forward, again and again, after a link to a section', { tag }, async ({ page }) => {
    await page.goto('/info');
    await settle(page);
    await scrollToPlace(page, 500);
    await page
      .locator('main a[href$="#cookies"]')
      .first()
      .evaluate((link: HTMLElement) => link.click());
    await expect(page.locator('#cookies')).toBeInViewport();
    for (let i = 0; i < 2; i++) {
      await step(page, 'back', '/info');
      await painted(page);
      await expect.poll(() => scrollY(page)).toBe(500);
      await step(page, 'forward', '/info#cookies');
      await expect(page.locator('#cookies')).toBeInViewport();
      await painted(page);
    }
    await step(page, 'back', '/info');
    await painted(page);
    await expect.poll(() => scrollY(page)).toBe(500);
  });

  // An image that does not come keeps the document from being loaded. Chromium keeps no scroll made until then, so the
  // reader leaves from the place the reload returned them to.
  test('is returned to after a step made before the document has loaded', { tag }, async ({ page }) => {
    await page.goto('/info');
    await settle(page);
    await scrollToPlace(page);
    await page.route(/\.png$/, () => undefined);
    await page.reload({ waitUntil: 'commit' });
    // Nothing here may wait for the document to be loaded (`settle` does).
    await expect.poll(() => scrollY(page)).toBe(PLACE);
    await painted(page);
    await page
      .locator('a[href="#main-content"]')
      .first()
      .evaluate((link: HTMLElement) => link.click());
    await expect(page).toHaveURL('/info#main-content');
    // The page slides to its content: a Back within that would be ridden over.
    await expect.poll(() => scrollY(page)).toBeLessThan(100);
    await painted(page);
    await step(page, 'back', '/info');
    await expect.poll(() => scrollY(page)).toBe(PLACE);
  });

  test('is not put on the loading page of an address of a section either', { tag }, async ({ page }) => {
    await page.goto('/info#cookies');
    await settle(page);
    await scrollToPlace(page, 900);
    await follow(page, '/');
    await page.reload();
    await settle(page);
    const release = await holdInfoPage(page);
    await step(page, 'back', '/info#cookies');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.shell.remote.loading);
    await painted(page);
    await expect.poll(() => scrollY(page)).toBe(0);
    release();
    await expect(page.locator('#cookies')).toBeInViewport();
  });

  test('has nothing to say to a broken address of a section', { tag }, async ({ page }) => {
    await page.goto('/info');
    await settle(page);
    await page.evaluate(() => (window.location.hash = '#%'));
    await expect(page).toHaveURL('/info#%');
    await step(page, 'back', '/info');
    await step(page, 'forward', '/info#%');
    await painted(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.info.title);
  });

  test('is left to a reader who pressed a key before the page started', { tag }, async ({ page }) => {
    await page.goto('/');
    await settle(page);
    await scrollToPlace(page);
    const release = await holdScripts(page);
    await page.reload({ waitUntil: 'commit' });
    await expect(page.locator('footer')).toBeVisible();
    await page.keyboard.press('Shift');
    release();
    await settle(page);
    await painted(page);
    expect(await scrollY(page)).toBe(0);
  });
});

test.describe('#772: the place in a long chapter after a reload', () => {
  let alice: APIRequestContext;
  let chapter: { id: string; version: number };

  test.beforeAll(async () => {
    alice = await apiAs('alice');
    const modelId = readSeed().model;
    if (!modelId) throw new Error('no seeded model: run the warm-up project first (lib/seed.ts)');
    const blocks = Array.from({ length: 40 }, (_, i) => ({
      id: `odstavec${i}`,
      type: 'paragraph',
      data: { text: 'Stehenní kost je nejdelší kost těla. '.repeat(6) },
    }));
    chapter = await createChapterViaApi(alice, {
      name: `Dlouhá kapitola ${randomUUID().slice(0, 8)} (e2e)`,
      modelId,
      blocks,
    });
  });

  test.afterAll(async () => {
    try {
      if (chapter) await deleteChapterViaApi(alice, chapter);
    } finally {
      await alice.dispose();
    }
  });

  test.describe('in a high window', () => {
    test.use({ viewport: { width: 1440, height: 900 } });

    // WebKit restores the list as far as its loading page goes, late and over the loading page: nobody has touched it.
    test(
      'is kept in a list by Back over a reload of the chapter opened from it',
      { tag: ['@shell', '@stack', '@cross-browser'] },
      async ({ page, context }) => {
        await useSession(context, 'alice');
        // A list longer than the window: the chapter in it over and over.
        await page.route(/\/api\/chapters\?/, async (route) => {
          const response = await route.fetch({ maxRetries: 3 });
          const list = (await response.json()) as { elements: { id: string }[] };
          const elements = Array.from({ length: 20 }, (_, i) => ({
            ...list.elements[0]!,
            id: i ? `copy${i}` : chapter.id,
          }));
          await route.fulfill({ response, json: { ...list, total: elements.length, elements } });
        });
        const link = page.locator(`main a[href="/chapters/${chapter.id}"]`).first();
        await page.goto('/chapters');
        await settle(page);
        await expect(link).toBeVisible();
        await scrollToPlace(page, 300);
        await link.evaluate((element: HTMLElement) => element.click());
        await expect(page).toHaveURL(`/chapters/${chapter.id}`);
        await settle(page);
        await page.reload();
        await expect(page.locator('#chapter-text')).toBeVisible();
        await settle(page);
        await page.goBack();
        await expect(page).toHaveURL('/chapters');
        await settle(page);
        await expect(link).toBeVisible();
        await painted(page);
        await expect.poll(() => scrollY(page)).toBe(300);
      },
    );
  });

  test('is kept', { tag: ['@shell', '@stack', '@cross-browser'] }, async ({ page, context }) => {
    await useSession(context, 'alice');
    await page.goto(`/chapters/${chapter.id}`);
    await keepsItsPlace(page, async () => {
      await expect(page.locator('#chapter-text')).toBeVisible();
      await settle(page);
    });
  });
});
