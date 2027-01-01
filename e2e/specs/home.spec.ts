// The public home page (#254, #611, NAV-008): the model on a stage with four steps (opening, chapter, list of
// structures, quiz), the features, the part for teachers, both faculties and the call to sign in; the favicon set. The
// release the suite runs on has no scan and shows the schematic femur (#853); without WebGL 2 nothing may invite a
// click on the bone. Layout (393 and 320 px), colour modes, axe, headings, scroll snap and the stage are measured here; LCP/CLS of
// `/` on the reference network are in perf.spec.ts (the route list has `/`).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { texts } from '../lib/release';

const shell = texts.shell;
const landing = texts.landing;
const h1 = (page: Page) => page.getByRole('heading', { level: 1 });
const coop = (page: Page) => page.getByRole('region', { name: landing.coop.title });
const intro = (page: Page) => page.locator('main #intro');
const stageBox = (page: Page) => page.locator('main [data-stage]');
const snapType = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).scrollSnapType);
const axe = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze();
  return violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

test('opening: the h1, the lead, two calls to action for a visitor and the poster of the stage', async ({ page }) => {
  await page.goto('/');
  await expect(h1(page)).toHaveText(shell.home.title);
  await expect(h1(page)).toHaveCount(1);
  await expect(intro(page).getByText(landing.lead)).toBeVisible();
  await expect(intro(page).getByRole('link', { name: landing.start })).toHaveAttribute('href', '/sign-in');
  await expect(intro(page).getByRole('link', { name: landing.tryIt })).toHaveAttribute('href', '#chapter');
  // The plate says what the model is; the structures' count stands where the text has its placeholder.
  await expect(intro(page).getByText(landing.plateSchematic.split('}').at(-1)!)).toBeVisible();
  await expect(stageBox(page)).toHaveCount(1);
  await expect(stageBox(page).locator('img')).toHaveAttribute('alt', '');
  for (const name of ['caput femoris', 'trochanter major'])
    await expect(stageBox(page).getByText(name).first()).toBeAttached();
});

test('headings: one h1 and an h2 for every section', async ({ page }) => {
  await withoutWebGL2(page);
  await page.goto('/');
  const headings = page.locator('main').getByRole('heading');
  await expect(h1(page)).toHaveCount(1);
  // Retried: the chapter's title becomes this one once the missing WebGL 2 is found.
  await expect(headings).toHaveText([
    shell.home.title,
    landing.chapter.titleStill,
    landing.structures.title,
    landing.quiz.title,
    landing.teach.title,
    landing.coop.title,
    landing.end.title,
    landing.forWhom.title,
  ]);
  expect(await headings.evaluateAll((all) => all.map((h) => h.tagName))).toEqual(['H1', ...Array(6).fill('H2'), 'H3']);
});

test('without a model to click: the terms and the list are text and the quiz asks for the names', async ({ page }) => {
  await withoutWebGL2(page);
  await page.goto('/');
  await expect(page.locator('#chapter').getByRole('button')).toHaveCount(0);
  await expect(page.locator('#model').getByRole('button')).toHaveCount(0);
  await expect(page.locator('#model').getByRole('listitem')).toHaveCount(21);
  const options = page.locator('#quiz').getByRole('group').getByRole('button');
  await options.first().click();
  await expect(options.first()).toBeDisabled();
  await expect(page.locator('#quiz').getByRole('button', { name: landing.quiz.next })).toBeFocused();
});

// #984: a notebook's page enlarged to 200 % keeps the sample; a window with no room for it says so instead.
test('enlarged to 200 % a term still turns the bone; with no room the page says why it cannot', async ({ page }) => {
  await page.setViewportSize({ width: 683, height: 384 });
  await page.goto('/');
  await expect(page.locator('#chapter').getByRole('button').first()).toBeAttached();
  await expect(page.locator('#model').getByRole('checkbox')).toBeAttached();
  await page.setViewportSize({ width: 320, height: 256 });
  await expect(page.locator('#chapter').getByRole('button')).toHaveCount(0);
  await expect(page.getByText(landing.stage.tooSmall)).toHaveCount(2);
});

test('teacher part: the arrow keys change the tab and the picture loads', async ({ page }) => {
  await page.goto('/');
  const tabs = page.getByRole('tablist', { name: landing.teach.tabs }).getByRole('tab');
  await expect(tabs).toHaveCount(3);
  await tabs.first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(tabs.nth(1)).toBeFocused();
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  const picture = page.getByRole('tabpanel').locator('img');
  await expect(picture).toHaveAttribute('alt', landing.teach.quizAlt);
  await picture.scrollIntoViewIfNeeded();
  await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
});

test('steps: an anchor opens its step; with a mouse there is no native snap, on a device that is only touched there is', async ({
  page,
  browser,
}) => {
  await page.goto('/#quiz');
  expect(await snapType(page)).toBe('none');
  const top = () => page.locator('#quiz').evaluate((el) => el.getBoundingClientRect().top);
  await expect.poll(top).toBeLessThanOrEqual(61);
  await expect.poll(top).toBeGreaterThanOrEqual(0);
  // A tall tablet: every step fits it.
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 800, height: 1280 } });
  const phone = await context.newPage();
  await phone.goto('/');
  await expect(phone.locator('[data-prerendered]')).toHaveCount(0);
  // The local release server has no sign-in service: its outage notice, which stops the snapping, is taken away.
  const phoneSnap = () =>
    phone.evaluate(() => {
      document.querySelector<HTMLElement>('[data-scene-notice]')?.removeAttribute('data-scene-notice');
      // Nor does it wait for a drag of the reader, as it does after a notice.
      document.documentElement.removeAttribute('data-snap-held');
      return getComputedStyle(document.documentElement).scrollSnapType;
    });
  await expect.poll(phoneSnap).toBe('y mandatory');
  await phone.setViewportSize({ width: 800, height: 390 });
  expect(await snapType(phone)).toBe('none');
  await context.close();
});

// #984: the page scrolls down to the verdict; the next question and the score are read from their start again.
test('quiz on a small phone: after the verdict the next question and the score stand in full view', async ({
  browser,
}) => {
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 375, height: 667 } });
  const page = await context.newPage();
  await openLiveStage(page);
  const quiz = page.locator('#quiz');
  await quiz.evaluate((step) => step.scrollIntoView({ behavior: 'instant' }));
  // Below the header and the band of the model, above the cookie strip.
  const inView = (selector: string) =>
    quiz.locator(selector).evaluate((element) => {
      const style = getComputedStyle(document.documentElement);
      const { top, bottom } = element.getBoundingClientRect();
      return top >= parseFloat(style.scrollPaddingTop) && bottom <= innerHeight - parseFloat(style.scrollPaddingBottom);
    });
  const answers = quiz.getByRole('group').getByRole('button');
  for (const name of [landing.quiz.next, landing.quiz.next, landing.quiz.finish]) {
    await answers.first().click();
    const next = quiz.getByRole('button', { name });
    await expect(next).toBeFocused();
    await next.click();
    if (name === landing.quiz.finish) break;
    await expect(answers.first()).toBeFocused();
    await expect.poll(() => inView('h2 + div > p:nth-of-type(2)'), 'the question').toBe(true);
    await expect.poll(() => inView('[role="group"]'), 'its answers').toBe(true);
  }
  await expect.poll(() => inView('h2 + div > p:first-child'), 'the score').toBe(true);
  await context.close();
});

// #984: on a phone the chapter and the list are taller than the room below the model, and a snapping page would take a
// swipe on past their text; the quiz card is as tall as its content, and what follows stands right below it.
test('steps: on a phone a tall step is read by dragging, and the quiz card is as tall as its content', async ({
  browser,
}) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.locator('[data-prerendered]')).toHaveCount(0);
  // The local release server has no sign-in service: its outage notice, which stops the snapping, is taken away.
  await page.evaluate(() => document.querySelector('[data-scene-notice]')?.removeAttribute('data-scene-notice'));
  const room = () =>
    page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return innerHeight - parseFloat(style.scrollPaddingTop) - parseFloat(style.scrollPaddingBottom);
    });
  const height = (id: string) => page.locator(`#${id}`).evaluate((step) => (step as HTMLElement).offsetHeight);
  expect(await height('chapter')).toBeGreaterThan(await room());

  // The quiz: its step ends with its card (the margin apart), the same for every question.
  const card = () =>
    page.locator('#quiz h2').evaluate((heading) => {
      const box = heading.parentElement!.getBoundingClientRect();
      const step = heading.closest('[data-scene]')!.getBoundingClientRect();
      return { height: Math.round(box.height), below: Math.round(step.bottom - box.bottom) };
    });
  const answers = () => page.locator('#quiz [role="group"]').evaluate((el) => (el as HTMLElement).offsetTop);
  const before = await card();
  expect(before.below).toBeLessThanOrEqual(16);
  const answersAt = await answers();
  // A wrong answer: its verdict comes below the answers, which stay where they were.
  await page.locator('#quiz [role="group"] button').first().click();
  expect(await answers()).toBe(answersAt);
  await page.getByRole('button', { name: landing.quiz.next }).click();
  expect(await card()).toEqual(before);
  expect(await answers()).toBe(answersAt);

  // A finger that stops before it lifts, inside the chapter: the page stays where it left it.
  await page.locator('#chapter').evaluate((step) => step.scrollIntoView({ behavior: 'instant' }));
  const start = await restingAt(page);
  const session = await context.newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) =>
    session.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: 8, y }] });
  await touch('touchStart', 700);
  for (let step = 1; step <= 10; step++) await touch('touchMove', 700 - step * 10);
  await page.waitForTimeout(150);
  await touch('touchMove', 600);
  await touch('touchEnd');
  const rest = await restingAt(page);
  // Neither back to the top of the chapter nor on to the list; the browser spends a few pixels on telling a drag.
  expect(rest - start).toBeGreaterThan(50);
  expect(rest - start).toBeLessThanOrEqual(100);
  expect(await snapType(page)).toBe('none');
  await context.close();
});

// #878: the heights of the steps change with the device's turn, so the same position would be another step.
for (const [name, upright] of [
  ['a phone', { width: 375, height: 667 }],
  ['a tablet', { width: 768, height: 1024 }],
] as const) {
  test(
    `steps: turning ${name} keeps the reader on their step, and scrolling on is left alone`,
    { tag: '@cross-browser' },
    async ({ browser, browserName }) => {
      const context = await browser.newContext({
        hasTouch: true,
        isMobile: browserName !== 'firefox',
        viewport: upright,
      });
      const page = await context.newPage();
      await page.goto('/');
      await expect(page.locator('[data-prerendered]')).toHaveCount(0);
      const onItsSide = { width: upright.height, height: upright.width };
      // The step as the page tells it: the last one that starts above the middle of the window, else the opening.
      const step = () =>
        page.evaluate(() => {
          const line = innerHeight * (matchMedia('(min-width: 48rem)').matches ? 0.55 : 0.75);
          return (
            [...document.querySelectorAll<HTMLElement>('main [data-scene]')]
              .filter((section) => section.getBoundingClientRect().top < line)
              .at(-1)?.dataset['scene'] ?? 'intro'
          );
        });
      // A few frames: the page puts the reader back once the new layout stands.
      const settled = () =>
        page.evaluate(
          () =>
            new Promise<void>((done) => {
              let frames = 10;
              const next = () => (frames-- ? requestAnimationFrame(next) : done());
              next();
            }),
        );
      // The page keeps the reader's place over turns until they move it: an input comes before their scroll.
      const readerMoves = () => page.keyboard.press('Shift');
      const readerAt = async (scene: string) => {
        await readerMoves();
        await page.locator(`main #${scene}`).evaluate((element) => element.scrollIntoView({ behavior: 'instant' }));
        await settled();
        await expect.poll(step).toBe(scene);
      };
      for (const scene of ['chapter', 'quiz', 'model']) {
        await readerAt(scene);
        for (const size of [onItsSide, upright, onItsSide, upright]) {
          await page.setViewportSize(size);
          await settled();
          // One round as separate turns, each over before the next; the others follow each other at once.
          if (scene === 'quiz') await page.waitForTimeout(700);
          await expect.poll(step, `${scene} at ${size.width}x${size.height}`).toBe(scene);
        }
      }
      await readerAt('intro');
      await page.setViewportSize(onItsSide);
      await settled();
      await expect.poll(step).toBe('intro');
      await page.setViewportSize(upright);
      await settled();
      // Below the story: the block at the same line of the window stays there.
      const blocks = 'main [data-story] + div > section';
      const block = () =>
        page.evaluate((selector) => {
          const line = innerHeight * (matchMedia('(min-width: 48rem)').matches ? 0.55 : 0.75);
          return [...document.querySelectorAll(selector)].findLastIndex(
            (section) => section.getBoundingClientRect().top < line,
          );
        }, blocks);
      // Not the first one, the features: where the page snaps, it cannot rest with them at that line.
      for (const index of [1, 2, 3]) {
        await readerMoves();
        await page
          .locator(blocks)
          .nth(index)
          .evaluate((element) => {
            const line = innerHeight * (matchMedia('(min-width: 48rem)').matches ? 0.55 : 0.75);
            const { top, height } = element.getBoundingClientRect();
            scrollBy({ top: top + height / 3 - line, behavior: 'instant' });
          });
        await settled();
        await expect.poll(block).toBe(index);
        for (const size of [onItsSide, upright, onItsSide, upright]) {
          await page.setViewportSize(size);
          await settled();
          if (index === 2) await page.waitForTimeout(700);
          await expect.poll(block, `block ${index} at ${size.width}x${size.height}`).toBe(index);
        }
      }
      await context.close();
    },
  );
}

// #878: with large text the cookie strip took more than half of a narrow window, and the second button of the opening
// did not fit what was left.
test('a narrow window with large text: each button of the opening is seen whole above the cookie strip', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'the default font size is set over CDP');
  const session = await page.context().newCDPSession(page);
  await session.send('Page.enable');
  await session.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/');
  await expect(page.locator('[data-prerendered]')).toHaveCount(0);
  const strip = page.getByRole('region', { name: shell.cookies.label });
  await expect(strip).toBeVisible();
  expect((await strip.boundingBox())!.height).toBeLessThan(568 / 2);
  for (const button of await intro(page).getByRole('link').all()) {
    await button.focus();
    await expect
      .poll(async () => {
        const [link, bar, header] = await Promise.all(
          [button, strip, page.getByRole('banner')].map(async (part) => (await part.boundingBox())!),
        );
        return link!.y >= header!.y + header!.height && link!.y + link!.height <= bar!.y;
      })
      .toBe(true);
  }
});

// #911: the application renders its page over the pre-rendered one; the keyboard stays where it was on it.
test(
  'the focus stays where it was put before the application took the page over',
  { tag: '@cross-browser' },
  async ({ page, browserName }) => {
    // WebKit on a Mac goes to links with Option+Tab only.
    const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
    /** Opens `/` with the application's code held back; returns what lets it go. */
    const open = async () => {
      let go = () => {};
      const held = new Promise<void>((done) => (go = done));
      await page.route('**/static/js/**', async (route) => {
        await held;
        await route.fallback();
      });
      await page.goto('/', { waitUntil: 'commit' });
      await expect(h1(page)).toBeVisible();
      return async () => {
        go();
        await expect(page.locator('[data-prerendered]')).toHaveCount(0);
      };
    };
    const start = intro(page).getByRole('link', { name: landing.start });
    let takeOver = await open();
    await expect(async () => {
      await page.keyboard.press(tab);
      await expect(start).toBeFocused({ timeout: 100 });
    }).toPass();
    await takeOver();
    await expect(start).toBeFocused();

    takeOver = await open();
    const chapter = page.locator('#chapter').getByRole('heading');
    await chapter.click();
    // Where the text is on the screen. Not the scroll position: the application's steps are not as tall as the
    // pre-rendered ones (the cookie strip), and it moves the page itself when it finds no WebGL 2 (holdPlace.ts).
    const seenAt = async () => {
      await restingAt(page);
      return (await chapter.boundingBox())!.y;
    };
    const clickedAt = await seenAt();
    await takeOver();
    await expect(chapter).toBeFocused();
    await expect(chapter).toHaveCSS('outline-style', 'none');
    expect(Math.abs((await seenAt()) - clickedAt)).toBeLessThanOrEqual(1);
    // The keyboard goes on from the text clicked, not from the top of the page.
    await page.keyboard.press(tab);
    expect(await chapter.evaluate((heading) => heading.compareDocumentPosition(document.activeElement!))).toBe(
      4 /* Node.DOCUMENT_POSITION_FOLLOWING */,
    );

    // One who has only scrolled stays where they were, with the focus on nothing.
    takeOver = await open();
    await page.mouse.wheel(0, 600);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
    const readAt = await seenAt();
    await takeOver();
    expect(Math.abs((await seenAt()) - readAt)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  },
);

test('steps: keys scroll the page also after a click into its text', async ({ page }) => {
  await page.goto('/');
  // The app's own page: it replaces the prerendered one, and with it what was focused there.
  await expect(page.locator('[data-prerendered]')).toHaveCount(0);
  // The text of a card: the focus goes to the content (the opening's text lets the pointer through to the model).
  await page.locator('#chapter').locator('h2').click();
  for (const key of ['ArrowDown', 'Space']) {
    // At rest: a key pressed while the scroll of the last one (or of the click) still runs can be lost (#873).
    const before = await restingAt(page);
    await page.keyboard.press(key);
    await expect.poll(() => page.evaluate(() => scrollY), key).toBeGreaterThan(before);
  }
});

/** Where the page comes to rest. */
async function restingAt(page: Page) {
  let last = -1;
  let same = 0;
  while (same < 5) {
    await page.waitForTimeout(100);
    const now = await page.evaluate(() => Math.round(scrollY));
    same = now === last ? same + 1 : 0;
    last = now;
  }
  return last;
}
const stepTop = (page: Page, id: string) =>
  page.locator(`#${id}`).evaluate((el) => Math.round(el.getBoundingClientRect().top));

/** The step gets to the top and stays there. A busy machine starts the move later than `restingAt` waits for one. */
async function restsAtStep(page: Page, id: string) {
  const inPlace = async () => {
    const top = await stepTop(page, id);
    return top >= 0 && top <= 61 ? 'in place' : `${top} px`;
  };
  await expect.poll(inPlace, id).toBe('in place');
  await restingAt(page);
  expect(await inPlace(), id).toBe('in place');
}

for (const notch of [100, 120, 240]) {
  test(`steps: one wheel notch of ${notch} px goes one step down and one back up`, async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-prerendered]')).toHaveCount(0);
    await restingAt(page);
    await page.mouse.move(700, 600);
    for (const id of ['chapter', 'model', 'quiz']) {
      await page.mouse.wheel(0, notch);
      await restsAtStep(page, id);
    }
    for (const id of ['model', 'chapter']) {
      await page.mouse.wheel(0, -notch);
      await restsAtStep(page, id);
    }
  });
}

for (const [width, height] of [
  [700, 900],
  [768, 1024],
] as const) {
  test(`steps: at ${width}x${height} a wheel notch stops on a whole step`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await expect(page.locator('[data-prerendered]')).toHaveCount(0);
    await restingAt(page);
    await page.mouse.move(width / 2, height - 200);
    for (const id of ['chapter', 'model', 'quiz']) {
      const above = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop));
      const off = async () => Math.abs((await stepTop(page, id)) - above);
      await page.mouse.wheel(0, 120);
      await restingAt(page);
      // Under the model of a narrow window the list of structures is taller than the room: it is read through first.
      if (id === 'quiz' && width < 768)
        for (let notch = 0; notch < 6 && (await off()) > 1; notch++) {
          await page.mouse.wheel(0, 120);
          await restingAt(page);
        }
      expect(await off(), id).toBeLessThanOrEqual(1);
    }
  });
}

// The medical faculty first, as in the accepted design of the page.
const faculties = [
  { id: 'lfhk', name: landing.facultyLfhkAlt },
  { id: 'fim-uhk', name: landing.facultyFimAlt },
];

test('both faculties: the logo with the full name as alternative, and the link to the information page', async ({
  page,
}) => {
  await page.goto('/');
  // No MISH logo here.
  await expect(coop(page).locator('img[src*="mish-logo"]')).toHaveCount(0);
  for (const { name } of faculties) {
    const logo = coop(page).getByRole('img', { name });
    await expect(logo, name).toHaveCount(1);
    await logo.scrollIntoViewIfNeeded();
    await expect(logo).toBeVisible();
    // Lazy logos: wait until the file is decoded.
    await expect.poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await expect(logo.locator('xpath=ancestor::a')).toHaveAttribute('target', '_blank');
  }
  await expect(coop(page).getByRole('link', { name: landing.info })).toHaveAttribute('href', '/info');
});

test('header: the MISH icon before the name is decorative, loads, has its size reserved; the link is still "MISH"', async ({
  page,
}) => {
  await page.goto('/');
  const brand = page.getByRole('banner').getByRole('link', { name: shell.app.name, exact: true });
  await expect(brand).toHaveAttribute('href', '/');
  const logo = brand.locator('img');
  await expect(logo).toHaveAttribute('alt', '');
  await expect(logo).toHaveAttribute('width', '32');
  await expect(logo).toHaveAttribute('height', '32');
  expect(await logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  const box = await logo.boundingBox();
  expect([Math.round(box!.width), Math.round(box!.height)]).toEqual([32, 32]);
});

test('favicon set: ico, png 32, apple-touch, manifest with 192 and 512 icons are linked and served as images', async ({
  page,
  request,
}) => {
  await page.goto('/');
  const heads = await page.evaluate(() =>
    [...document.head.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"], link[rel="manifest"]')].map(
      (link) =>
        [link.getAttribute('rel'), link.getAttribute('sizes'), link.getAttribute('href')].filter(Boolean).join(' '),
    ),
  );
  // /favicon.ico is the link Rsbuild adds for public/favicon.ico (16, 32 and 48 px inside the file).
  expect(heads.sort()).toEqual([
    'apple-touch-icon /apple-touch-icon.png',
    'icon /favicon.ico',
    'icon 32x32 /icons/favicon-32.png',
    'manifest /site.webmanifest',
  ]);
  for (const path of ['/favicon.ico', '/icons/favicon-32.png', '/apple-touch-icon.png']) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    expect(response.headers()['content-type'], path).toMatch(/^image\//);
    expect((await response.body()).length, path).toBeGreaterThan(500);
  }
  const manifest = (await (await request.get('/site.webmanifest')).json()) as {
    icons: { src: string; sizes: string; type: string }[];
  };
  expect(manifest.icons.map((i) => i.sizes)).toEqual(['192x192', '512x512']);
  for (const icon of manifest.icons) {
    const response = await request.get(icon.src);
    expect(response.status(), icon.src).toBe(200);
    expect(response.headers()['content-type'], icon.src).toBe(icon.type);
    // PNG header: width and height in the IHDR chunk are the size the manifest announces.
    const png = await response.body();
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, icon.src).toBe(icon.sizes);
  }
});

for (const width of [393, 320]) {
  test(`layout at ${width} px: no horizontal scrolling, calls of 44 px, light and dark`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.goto('/');
      expect(await page.evaluate(() => document.documentElement.scrollWidth), colorScheme).toBeLessThanOrEqual(width);
      for (const name of [landing.start, landing.tryIt]) {
        const box = await intro(page).getByRole('link', { name }).boundingBox();
        expect(box!.height, name).toBeGreaterThanOrEqual(44);
        expect(box!.x + box!.width, name).toBeLessThanOrEqual(width);
      }
    }
  });
}

/** The words of the headline that stand on more than one line. */
const splitWords = (page: Page) =>
  h1(page).evaluate((heading) => {
    const node = heading.firstChild!;
    return [...node.textContent!.matchAll(/\S+/g)]
      .filter((word) => {
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        return range.getClientRects().length > 1;
      })
      .map((word) => word[0]);
  });

for (const locale of ['cs-CZ', 'en-US']) {
  test(`the two layouts in ${locale}: whole words in the headline; from 768 px the text beside the model`, async ({
    browser,
  }) => {
    for (const [width, height] of [
      [390, 844],
      [768, 1024],
      [986, 747],
      [1280, 800],
    ] as const) {
      const context = await browser.newContext({ locale, viewport: { width, height }, reducedMotion: 'reduce' });
      const page = await context.newPage();
      await page.goto('/');
      await expect(page.locator('[data-prerendered]')).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready);
      expect(await splitWords(page), `${width} px`).toEqual([]);
      const chips = stageBox(page).locator('[data-callout][data-visible="true"] > span:last-child');
      await expect.poll(() => chips.count()).toBeGreaterThan(0);
      const heading = (await h1(page).boundingBox())!;
      const stage = (await stageBox(page).boundingBox())!;
      if (width < 768) expect(heading.y, `${width} px`).toBeGreaterThanOrEqual(stage.y + stage.height);
      else {
        const right = await intro(page)
          .locator('h1')
          .evaluate((el) => el.parentElement!.getBoundingClientRect().right);
        // The names on the model mark where it is: all of them beside the text.
        for (const chip of await chips.all())
          expect((await chip.boundingBox())!.x, `${width} px`).toBeGreaterThanOrEqual(right);
      }
      await context.close();
    }
  });
}

for (const [width, height] of [
  [390, 844],
  [768, 1024],
] as const) {
  test(`the header stays on the page at ${width}x${height}: in every section and at its end, anchors below it`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await expect(page.locator('[data-prerendered]')).toHaveCount(0);
    const header = page.getByRole('banner');
    const bottom = async () => {
      const box = (await header.boundingBox())!;
      return box.y + box.height;
    };
    for (const id of ['chapter', 'model', 'quiz']) {
      await page.evaluate((hash) => (window.location.hash = hash), id);
      await expect.poll(async () => (await header.boundingBox())!.y, id).toBe(0);
      expect((await stageBox(page).boundingBox())!.y, id).toBeGreaterThanOrEqual((await bottom()) - 1);
      expect(await stepTop(page, id), id).toBeGreaterThanOrEqual((await bottom()) - 1);
    }
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect.poll(async () => (await header.boundingBox())!.y).toBe(0);
  });
}

for (const [width, height] of [
  [768, 1024],
  [1023, 768],
] as const) {
  test(`the header stays on another page at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/info');
    await expect(h1(page)).toHaveText(texts.info.title);
    await page.evaluate(() => window.scrollTo(0, 400));
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
    const header = page.getByRole('banner');
    await expect.poll(async () => (await header.boundingBox())!.y).toBe(0);
    const offset = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--mish-header-offset').trim(),
    );
    expect(offset).toBe(`${(await header.boundingBox())!.height}px`);
  });
}

test('axe: no serious or critical violation in light and dark at 1280, 393 and 320 px', async ({ page }) => {
  const severe: string[] = [];
  for (const width of [1280, 393, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const colorScheme of ['light', 'dark'] as const) {
      // #399: reduced motion, so axe never reads a callout chip or the poster of the stage mid-fade.
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.goto('/');
      severe.push(...(await axe(page)).map((line) => `${colorScheme} ${width}px: ${line}`));
    }
  }
  expect(severe).toEqual([]);
});

test('the pre-rendered page (no JavaScript) has the text, the faculty logos and the poster', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 393, height: 800 } });
  const page = await context.newPage();
  await page.goto('/');
  await expect(h1(page)).toHaveText(shell.home.title);
  await expect(intro(page).getByRole('link', { name: landing.start })).toHaveAttribute('href', '/sign-in');
  await expect(coop(page).getByRole('img', { name: landing.facultyLfhkAlt })).toBeVisible();
  await expect(page.locator('main [data-stage="poster"] img')).toBeVisible();
  await expect(stageBox(page).getByText('caput femoris').first()).toBeAttached();
  await expect(stageBox(page).locator('canvas')).toHaveCount(0);
  await context.close();
});

test('faculty logos follow the theme: the light variant in light, the white one in dark, by system and by data-theme (#281)', async ({
  page,
}) => {
  const shown = () =>
    coop(page)
      .locator('img')
      .evaluateAll((all) =>
        all
          .filter((img) => getComputedStyle(img.closest('picture')!).display !== 'none')
          .map((img) =>
            img
              .getAttribute('src')!
              .replace(/^.*\/img\//, '')
              .replace(/\.\w+$/, ''),
          ),
      );
  const expectVariant = async (variant: 'light' | 'dark') =>
    expect(await shown()).toEqual(faculties.map(({ id }) => `${id}-${variant}-480`));
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  await expectVariant('light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectVariant('dark');
  // data-theme wins over the system setting, in both directions.
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  await expectVariant('light');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await expectVariant('dark');
});

// ---- The stage with a live model (#295) ----
// The stage first shows its poster; after load, idle and visibility the viewer is fetched and takes the poster's place
// in the same box. WebGL 2 comes from the browser the suite runs in (SwiftShader headless), so the live tests skip where
// it is missing; the fallbacks are tested with WebGL 2 switched off.
const hasWebGL2 = (page: Page) =>
  page.evaluate(() => {
    try {
      return !!document.createElement('canvas').getContext('webgl2');
    } catch {
      return false;
    }
  });
const withoutWebGL2 = (page: Page) =>
  page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      return type === 'webgl2' ? null : (original as (...a: unknown[]) => unknown).call(this, type, ...rest);
    } as typeof original;
  });
const labelPositions = (page: Page) =>
  stageBox(page)
    .locator('[data-visible="true"]:not([data-poster-label])')
    .evaluateAll((all) => all.map((el) => [(el as HTMLElement).style.left, (el as HTMLElement).style.top].join(' ')));

async function openLiveStage(page: Page) {
  await page.goto('/');
  test.skip(!(await hasWebGL2(page)), 'this browser has no WebGL 2');
  await expect(stageBox(page)).toHaveAttribute('data-stage', 'live', { timeout: 30_000 });
}

test('stage: the poster is swapped for the live model in the same box; the canvas has a name and takes the keyboard', async ({
  page,
}) => {
  await page.goto('/');
  test.skip(!(await hasWebGL2(page)), 'this browser has no WebGL 2');
  // #399: measure React's poster, not the pre-rendered one, which createRoot may detach before boundingBox() (null).
  await expect(page.locator('[data-prerendered]')).toHaveCount(0);
  await expect(stageBox(page).locator('img')).toBeVisible();
  const before = await stageBox(page).boundingBox();
  await expect(stageBox(page)).toHaveAttribute('data-stage', 'live', { timeout: 30_000 });
  expect(await stageBox(page).boundingBox()).toEqual(before);
  const canvas = stageBox(page).locator('canvas');
  await expect(canvas).toHaveCount(1);
  await expect(canvas).toHaveAttribute('tabindex', '0');
  await expect(canvas).toHaveAttribute('aria-label', landing.stageLabelSchematic);
  await expect(canvas).toHaveCSS('touch-action', 'pan-y');
  await expect(stageBox(page).getByText(landing.stage.hint)).toBeVisible();
});

test('stage: the whole story on the model: a structure of the list, and a question answered by a letter', async ({
  page,
}) => {
  await openLiveStage(page);
  // The page rests on the list before the choice, as for a reader: a click while it still travels there may scroll the
  // step, which is taller than the window, so far that the quiz takes over.
  await page.locator('#model').evaluate((step) => step.scrollIntoView());
  await restingAt(page);
  const chip = page.locator('#model').getByRole('button', { name: 'facies poplitea' });
  await expect(chip).toBeInViewport({ ratio: 1 });
  await chip.click();
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await expect(stageBox(page).locator('[data-visible="true"]:not([data-poster-label])')).toHaveText('facies poplitea');
  const letters = page.locator('#quiz').getByRole('group').getByRole('button');
  await page.locator('#quiz').scrollIntoViewIfNeeded();
  await letters.first().click();
  await expect(page.locator('#quiz').getByRole('button', { name: landing.quiz.next })).toBeFocused();
});

test('stage: the model turns by itself, a horizontal drag turns it, and the labels stay on their points', async ({
  page,
}) => {
  await openLiveStage(page);
  await expect.poll(() => labelPositions(page)).not.toEqual([]);
  const first = await labelPositions(page);
  await page.waitForTimeout(1500);
  expect(await labelPositions(page)).not.toEqual(first);
  const box = (await stageBox(page).boundingBox())!;
  const y = box.y + box.height / 2;
  const x = box.x + box.width * 0.72;
  const beforeDrag = await labelPositions(page);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 160, y, { steps: 8 });
  await page.mouse.up();
  expect(await labelPositions(page)).not.toEqual(beforeDrag);
  // Labels are DOM inside the stage, over the model: every visible one is inside its box.
  const outside = await stageBox(page).evaluate((root) => {
    const edge = root.getBoundingClientRect();
    return [...root.querySelectorAll('[data-visible="true"]:not([data-poster-label])')].some((el) => {
      const r = el.getBoundingClientRect();
      return r.left < edge.left - 1 || r.right > edge.right + 1;
    });
  });
  expect(outside).toBe(false);
});

test('stage: with reduced motion the model does not turn by itself, but a drag still turns it', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openLiveStage(page);
  await expect.poll(() => labelPositions(page)).not.toEqual([]);
  const first = await labelPositions(page);
  await page.waitForTimeout(1500);
  expect(await labelPositions(page)).toEqual(first);
  const box = (await stageBox(page).boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.72, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.72 + 160, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  expect(await labelPositions(page)).not.toEqual(first);
});

test('stage: the wheel over the model scrolls the page (it is not captured for a zoom)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  await openLiveStage(page);
  const box = (await stageBox(page).boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.72, box.y + box.height / 2);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
});

/** Every console error or warning of the page, with the file it names (the browser's own resource-failure lines). */
function recordConsole(page: Page) {
  const lines: { text: string; url: string }[] = [];
  page.on('console', (message) => {
    if (['error', 'warning'].includes(message.type()))
      lines.push({ text: `${message.type()}: ${message.text()}`, url: message.location().url });
  });
  page.on('pageerror', (error) => lines.push({ text: `pageerror: ${error.message}`, url: '' }));
  return lines;
}

// What the page prints with the stage at its poster: the session and flag notices of the local release server. The
// fallback tests compare against the same page before the gate could act, so the stage adds nothing at all.
async function consoleOfPoster(page: Page, setup: (page: Page) => Promise<unknown>) {
  const lines = recordConsole(page);
  await setup(page);
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  return lines.map((line) => line.text);
}

for (const [name, setup] of [
  ['without WebGL 2', withoutWebGL2],
  [
    'with the connection set to save data',
    (page: Page) =>
      page.addInitScript(() => Object.defineProperty(navigator, 'connection', { value: { saveData: true } })),
  ],
] as const) {
  test(`stage fallback ${name}: the poster stays, no model is downloaded, nothing in the console`, async ({ page }) => {
    const lines = recordConsole(page);
    const files: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/landing/stage/') && !/poster(-narrow)?\.webp$/.test(request.url()))
        files.push(request.url());
    });
    await setup(page);
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    const atIdle = lines.map((line) => line.text);
    await page.waitForTimeout(6000); // past the idle timeout of the gate
    await expect(stageBox(page)).toHaveAttribute('data-stage', 'poster');
    await expect(stageBox(page).locator('img')).toBeVisible();
    await expect(stageBox(page).locator('canvas')).toHaveCount(0);
    await expect(page.getByText(landing.stage.hint)).toHaveCount(0);
    expect(files).toEqual([]);
    // Nothing was added after the page settled, and nothing at all mentions the stage, the viewer or WebGL.
    expect(lines.map((line) => line.text)).toEqual(atIdle);
    expect(
      lines.filter(
        (line) => /stage|viewer|three|webgl|3d viewer/i.test(line.text) || /\/landing\/stage\//.test(line.url),
      ),
    ).toEqual([]);
  });
}

test('stage fallback: a model file that cannot be loaded leaves the poster, no message and nothing in the console', async ({
  page,
}) => {
  const lines = recordConsole(page);
  await page.route('**/landing/stage/femur.glb', (route) => route.fulfill({ status: 404, body: '' }));
  await page.goto('/');
  test.skip(!(await hasWebGL2(page)), 'this browser has no WebGL 2');
  await page.waitForTimeout(6000);
  await expect(stageBox(page)).toHaveAttribute('data-stage', 'poster');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(stageBox(page).locator('[data-visible]:not([data-poster-label])')).toHaveCount(0);
  // The browser itself prints one "Failed to load resource" line for the 404 it was served; the page adds nothing, and
  // everything else (session and flag notices of the server) is what the poster-only page prints too.
  const own = lines.filter((line) => line.url.endsWith('/landing/stage/femur.glb'));
  expect(own.map((line) => line.text)).toEqual([expect.stringMatching(/Failed to load resource/)]);
  const baseline = await consoleOfPoster(await page.context().newPage(), withoutWebGL2);
  expect(
    lines
      .filter((line) => !own.includes(line))
      .map((line) => line.text)
      .sort(),
  ).toEqual([...baseline].sort());
});

test('stage: while the model is still loading the canvas is locked (pan-y, no pointer events) and a vertical swipe over the stage scrolls the page; the same when live', async ({
  browser,
}) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 393, height: 500 } });
  const page = await context.newPage();
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/landing/stage/femur.glb', async (route) => {
    await held;
    await route.continue();
  });
  await page.goto('/');
  test.skip(!(await hasWebGL2(page)), 'this browser has no WebGL 2');
  const canvas = stageBox(page).locator('canvas');
  await expect(canvas).toHaveCount(1, { timeout: 30_000 });
  await expect(canvas).toHaveCSS('touch-action', 'pan-y');
  await expect(canvas).toHaveCSS('pointer-events', 'none');
  await expect(stageBox(page)).toHaveAttribute('data-stage', 'poster');
  await swipeUpOver(page, stageBox(page));
  const loadingScroll = await page.evaluate(() => window.scrollY);
  expect(loadingScroll, 'a vertical swipe over the stage while it loads').toBeGreaterThan(0);
  release();
  await expect(stageBox(page)).toHaveAttribute('data-stage', 'live', { timeout: 30_000 });
  await expect(canvas).toHaveCSS('pointer-events', 'auto');
  await page.evaluate(() => window.scrollTo(0, 0));
  await swipeUpOver(page, stageBox(page));
  expect(await page.evaluate(() => window.scrollY), 'a vertical swipe over the live model').toBeGreaterThan(0);
  await context.close();
});

/** A real touch swipe upwards from the middle of `target` (Chromium DevTools touch events: the browser decides what scrolls). */
async function swipeUpOver(page: Page, target: ReturnType<typeof stageBox>) {
  const box = (await target.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const session = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', ny?: number) =>
    session.send('Input.dispatchTouchEvent', { type, touchPoints: ny === undefined ? [] : [{ x, y: ny }] });
  await touch('touchStart', y);
  for (let step = 1; step <= 10; step++) await touch('touchMove', y - step * 12);
  await touch('touchEnd');
  await page.waitForTimeout(300);
  await session.detach();
}

test('stage: dark navy in both colour modes (the same background in light and dark)', async ({ page }) => {
  const backgrounds: string[] = [];
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.goto('/');
    // #399: the page arrives with the landing markup pre-rendered in #root ([data-prerendered], inject.ts), and
    // createRoot (bootstrap.tsx) replaces it once i18n is ready – at a time not tied to page.goto's load event. The
    // stage read at once could be the pre-rendered node, detached before getComputedStyle ran, which then returns ""
    // (the flaky failure). Read the stage React rendered.
    await expect(page.locator('[data-prerendered]')).toHaveCount(0);
    backgrounds.push(await stageBox(page).evaluate((el) => getComputedStyle(el).backgroundColor));
  }
  expect(backgrounds[0]).toBe(backgrounds[1]);
  expect(backgrounds[0]).toBe('rgb(0, 54, 87)');
});

test('axe with the live stage: no serious or critical violation in light and dark at 1280, 393 and 320 px', async ({
  page,
}) => {
  const severe: string[] = [];
  for (const width of [1280, 393, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const colorScheme of ['light', 'dark'] as const) {
      // #399: the live stage turns by itself and its callouts fade in and out as they pass behind the model (and the
      // poster fades out); with reduced motion it stands still and nothing fades, so axe never reads a chip mid-fade.
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.goto('/');
      test.skip(!(await hasWebGL2(page)), 'this browser has no WebGL 2');
      await expect(stageBox(page)).toHaveAttribute('data-stage', 'live', { timeout: 30_000 });
      await expect.poll(() => labelPositions(page)).not.toEqual([]);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        `${colorScheme} ${width}`,
      ).toBeLessThanOrEqual(width);
      severe.push(...(await axe(page)).map((line) => `${colorScheme} ${width}px: ${line}`));
    }
  }
  expect(severe).toEqual([]);
});

test("stage fallback: a texture that cannot be downloaded adds nothing to the console (only the browser's own line for the 404)", async ({
  page,
}) => {
  const lines = recordConsole(page);
  await page.route('**/landing/stage/femur.png', (route) => route.fulfill({ status: 404, body: '' }));
  await page.goto('/');
  test.skip(!(await hasWebGL2(page)), 'this browser has no WebGL 2');
  await page.waitForTimeout(6000);
  await expect(page.getByRole('alert')).toHaveCount(0);
  const own = lines.filter((line) => line.url.endsWith('/landing/stage/femur.png'));
  expect(own.map((line) => line.text)).toEqual([expect.stringMatching(/Failed to load resource/)]);
  const baseline = await consoleOfPoster(await page.context().newPage(), withoutWebGL2);
  expect(
    lines
      .filter((line) => !own.includes(line))
      .map((line) => line.text)
      .sort(),
  ).toEqual([...baseline].sort());
});

for (const width of [320, 390, 768, 1024]) {
  test(`layout at ${width} px with a 32 px default font: no horizontal scrolling`, async ({ page }) => {
    const session = await page.context().newCDPSession(page);
    await session.send('Page.enable');
    await session.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/');
    await expect(intro(page).getByRole('heading', { level: 1 })).toBeVisible();
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe('32px');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test(
  'print without background graphics: the text of the dark parts is dark',
  { tag: '@cross-browser' },
  async ({ page }) => {
    await page.goto('/#quiz');
    await page.locator('#quiz button').first().click();
    await page.locator('main #chapter').scrollIntoViewIfNeeded();
    // Not left over the button that the answer brings: nothing is hovered on paper.
    await page.mouse.move(0, 0);
    await page.emulateMedia({ media: 'print' });
    const light = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('#main-content :is(h1, h2, p, li, a, button)')]
          .filter((element) => element.getClientRects().length > 0)
          .filter((element) => {
            const [r = 0, g = 0, b = 0] = getComputedStyle(element)
              .color.match(/[\d.]+/g)!
              .map(Number);
            return 0.2126 * r + 0.7152 * g + 0.0722 * b > 140;
          })
          .map((element) => element.textContent),
      );
    await expect.poll(light).toEqual([]);
    // Also printed with the pointer resting on a main button (#878); hovered in the paper's layout, where it stays.
    const call = page.locator('#main-content').getByRole('link', { name: landing.start }).last();
    await call.hover();
    await expect.poll(() => call.evaluate((element) => element.matches(':hover'))).toBe(true);
    await expect.poll(light).toEqual([]);
    // The stage would lie over the text it stays above on screen.
    await expect(page.locator('[data-stage]')).toBeHidden();
  },
);

test('wide window: the headline and the lead can be selected, the wheel scrolls over them', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  // The app's own page: the pre-rendered one goes, with what was selected on it.
  await expect(page.locator('[data-prerendered]')).toHaveCount(0);
  for (const text of [intro(page).getByRole('heading', { level: 1 }), intro(page).getByText(landing.lead)]) {
    await text.selectText();
    const box = (await text.boundingBox())!;
    const hit = await text.evaluate((element, { x, y }) => element.contains(document.elementFromPoint(x, y)), {
      x: box.x + 20,
      y: box.y + box.height / 2,
    });
    expect(hit).toBe(true);
  }
  const lead = (await intro(page).getByText(landing.lead).boundingBox())!;
  await page.mouse.move(lead.x + 20, lead.y + 10);
  await page.mouse.wheel(0, 100);
  // That it scrolls at all; going on to the next step is the matter of the wheel notch tests above.
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
});

/** The page on a touched tablet with the sign-in service down: its notice stands above the story. */
async function touchedWithNotice(browser: Browser) {
  // A tall tablet: every step fits it, so the page snaps there.
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 800, height: 1280 } });
  const page = await context.newPage();
  // The poster for the model: nothing here is about the 3D scene, and drawn in software it makes every frame long.
  await withoutWebGL2(page);
  await page.route('**/realms/**', (route) => route.abort());
  await page.goto('/');
  await expect(page.getByText(shell.signIn.unavailableNote)).toBeVisible();
  const session = await context.newCDPSession(page);
  // Where the page rests: at the same place for five frames and half a second. The frames give a snap its turn on a
  // slow machine, the time on a fast one.
  const rest = () =>
    page.evaluate(
      () =>
        new Promise<number>((done) => {
          let last = scrollY;
          let same = 0;
          let since = performance.now();
          const frame = () => {
            same += 1;
            if (scrollY !== last) [last, same, since] = [scrollY, 0, performance.now()];
            if (same < 5 || performance.now() - since < 500) requestAnimationFrame(frame);
            else done(Math.round(last));
          };
          requestAnimationFrame(frame);
        }),
    );
  // A finger that moves and stops before it lifts (no fling), sent as touch events like swipeUpOver: they scroll the
  // page on the CI runner too. Upwards it starts where the model is, as a reader's finger would.
  const drag = async (distance: number) => {
    const from = distance > 0 ? 700 : 300;
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) =>
      session.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: 8, y }] });
    await touch('touchStart', from);
    for (let step = 1; step <= 10; step++) await touch('touchMove', from - (distance * step) / 10);
    await page.waitForTimeout(150);
    await touch('touchMove', from - distance);
    await touch('touchEnd');
    return rest();
  };
  return { context, page, rest, drag };
}

// Small drags (#611): the page rests where the finger left it, so it never pulls back under the notice, and a drag
// up of any length that would move the page does.
// One test for each length: all of them in one add up to the limit of a test where a frame takes long.
for (const length of [60, 100, 150]) {
  test(`touch with the outage notice: no snapping, a drag of ${length} stays where the finger left it`, async ({
    browser,
  }) => {
    const { context, rest, drag } = await touchedWithNotice(browser);
    const down = [await rest()];
    for (let i = 0; i < 2; i++) down.push(await drag(length));
    // The browser spends the first pixels of a touch on telling a tap from a drag.
    expect(down[1]! - down[0]!, `drag of ${length} down: ${down.join(' ')}`).toBeGreaterThan(length / 2);
    expect(down[2]! - down[1]!, `drag of ${length} down: ${down.join(' ')}`).toBeGreaterThan(length / 2);
    const up = [down[2]!];
    for (let i = 0; i < 3 && up.at(-1)! > 0; i++) up.push(await drag(-length));
    expect(up[1]!, `drag of ${length} up: ${up.join(' ')}`).toBeLessThan(up[0]!);
    expect(up.at(-1), `drag of ${length} up: ${up.join(' ')}`).toBe(0);
    await context.close();
  });
}

test('touch after the outage notice: nothing moves, and snapping is back with the next drag', async ({ browser }) => {
  const { context, page, rest, drag } = await touchedWithNotice(browser);
  // The notice leaves while the page rests between two steps: nothing moves it, and snapping is back with the reader's
  // next drag.
  await page.evaluate(() => scrollTo({ top: 250, behavior: 'instant' }));
  await rest();
  // Where the text stands in the window: the browser may scroll by the notice's height to keep it there.
  const inWindow = () => page.locator('#chapter h2').evaluate((el) => Math.round(el.getBoundingClientRect().top));
  const before = await inWindow();
  await page.evaluate(() => document.querySelector('[data-scene-notice]')!.remove());
  await rest();
  expect(await inWindow(), 'the text stays where it was').toBe(before);
  await drag(150);
  expect(await snapType(page)).toBe('y mandatory');
  await context.close();
});
