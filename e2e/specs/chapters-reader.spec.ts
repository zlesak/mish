// Reading a chapter (M2-8: #48, #50, #84/#73, R25, R39; boards KDetail, KStavy, KDetailMobil) on the compose stack:
// search without diacritics, area links and the progress bar by keyboard, the phone layout with the area list
// folded, the chapter answer without models or quizzes, accessibility and the reader's LCP/CLS. bart reads the chapter
// the warm-up seeded (`seed:chapter`, lib/seed-chapter.ts); the draft chapter is the spec's own (lib/chapters.ts).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { disposeReading, readingFixture, type ReadingFixture } from '../lib/chapters';
import { createResultsFixture } from '../lib/quiz-results';
import { AREAS } from '../lib/models';
import {
  areaCombobox,
  chooseArea,
  expectRowUncovered,
  expectTexturedModel,
  sceneCanvas,
  openAreaList,
  selectionRow,
} from '../lib/scene';
import { SEED_AREA, SEED_AREA_LINK_TEXT } from '../lib/seed-chapter';
import { checkRouteBudget } from '@mish/mf-config/checks';
import { measure, recordJs } from '../lib/release';
import { settle } from '../lib/routes';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';
import { REFERENCE_NETWORK, observeVitals, readVitals, vitalsProblems, type VitalsSample } from '../lib/vitals';

let reading: ReadingFixture;
test.beforeAll(async () => {
  reading = await readingFixture();
});
test.afterAll(async () => {
  await disposeReading(reading);
});
const AREA_NAME = SEED_AREA.name;
/** Every area of the seeded model's areas texture. */
const AREA_NAMES: readonly string[] = AREAS;

const text = (ref: string) => catalogText(ref);
const shownText = (page: Page) => page.locator('section[data-step-content]:not([hidden])');
const progress = (page: Page) => page.getByRole('navigation', { name: /^Podkapitoly: / });

async function read(page: Page, subchapter?: number) {
  // Without an anchor the reader resumes on the user's last subchapter (CH-031), which other specs move: name the first.
  const query = `?subchapter=${reading.subchapterIds[(subchapter ?? 1) - 1]}`;
  await page.goto(`/chapters/${reading.published.id}${query}`);
  await settle(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(reading.published.name);
}

/**
 * Presses Tab (or Shift+Tab with `backward`) until `target` has the focus (a keyboard user's path, not a programmatic
 * focus). Go backward to a control above the focus: headless Firefox does not wrap from the page's end to its start
 * but back to the last text box the page focused, so a forward search never comes round.
 */
async function tabTo(page: Page, target: Locator, { max = 60, backward = false } = {}) {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press(backward ? 'Shift+Tab' : 'Tab');
  }
  throw new Error(`Tab never reached ${target}`);
}

test.beforeEach(async ({ context }) => {
  await useSession(context, 'bart');
});

test(
  'search "chocholik" finds "chocholík" twice, Další moves to the second occurrence in another subchapter',
  { tag: ['@chapters', '@stack', '@cross-browser'] },
  async ({ page }) => {
    await read(page);
    await page.getByRole('button', { name: text('chapters:reader.toc.open') }).click();
    await page.getByRole('searchbox', { name: text('chapters:reader.search.label') }).fill('chocholik');
    const status = page.getByRole('status').filter({ hasText: '„chocholik“' });
    await expect(status).toHaveText('„chocholik“: 2 výskyty ve 2 podkapitolách');
    const next = page.getByRole('button', { name: text('chapters:reader.search.next') });
    await next.click();
    await expect(page.getByRole('status').filter({ hasText: 'Výskyt' })).toHaveText('Výskyt 1 z 2, podkapitola 2');
    await next.click();
    await expect(page.getByRole('status').filter({ hasText: 'Výskyt' })).toHaveText('Výskyt 2 z 2, podkapitola 3');
    // The reader moved to subchapter 3, where the second occurrence is ("Chocholík", other case).
    await expect.poll(() => new URL(page.url()).searchParams.get('subchapter')).toBe('s3');
    await expect(shownText(page)).toContainText('malý Chocholík');
    // Where the browser has the CSS Custom Highlight API, the active occurrence is painted (no markup inserted).
    const current = await page.evaluate(() => {
      const registry = (CSS as unknown as { highlights?: Map<string, Set<Range>> }).highlights;
      if (!registry) return null;
      return [...(registry.get('mish-chapter-search-current') ?? [])].map((range) => range.toString());
    });
    if (current !== null) expect(current).toEqual(['Chocholík']);
  },
);

// #286: the reader offers the area callouts (off by default); with them on, the labels carry the names of areas of the
// seeded model. Which of the three bands face the camera depends on the view (in the default one only "Rovník" does,
// after the area link the camera looks at the pole), so the test asks for at least one label with a known name.
test(
  'area callouts in the reader: toggle shows labels with the names of the model areas',
  { tag: ['@chapters', '@stack'] },
  async ({ page }) => {
    await read(page);
    const viewer = page.locator('[data-viewer-state]');
    await expect(viewer).toHaveAttribute('data-viewer-state', /idle|fallback/, { timeout: 30_000 });
    // Without WebGL 2 (headless Firefox) the viewer shows its fallback and has no callouts to test.
    test.skip((await viewer.getAttribute('data-viewer-state')) === 'fallback', 'no WebGL 2');
    // The area link shows the areas texture, whose areas the callouts name.
    await shownText(page).getByRole('button', { name: SEED_AREA_LINK_TEXT }).click();
    const toggle = page.getByRole('button', { name: text('viewer:callouts.toggle') });
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await toggle.click();
    const layer = page.getByTestId('area-callouts');
    await expect(layer).toHaveAttribute('aria-hidden', 'true');
    const labels = layer.locator('[data-area-key]');
    await expect.poll(() => labels.count(), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
    for (const label of await labels.allTextContents()) expect(AREA_NAMES).toContain(label);
  },
);

test(
  'an area link works by keyboard (Tab + Enter): the area is highlighted and announced',
  { tag: ['@chapters', '@stack', '@cross-browser'] },
  async ({ page }) => {
    await read(page);
    const viewer = page.locator('[data-viewer-state]');
    // A scene draws the model first (WebGL 2); without it (headless Firefox) the viewer's fallback has the area list.
    await expect(viewer).toHaveAttribute('data-viewer-state', /idle|fallback/, { timeout: 30_000 });
    const link = shownText(page).getByRole('button', { name: SEED_AREA_LINK_TEXT });
    await tabTo(page, link);
    await page.keyboard.press('Enter');
    await expect(selectionRow(page)).toContainText(text('viewer:areas.selected').replace('{name}', AREA_NAME));
  },
);

// #668: the panel of areas, "Vzhled" and the row of the selection share the scene of a chapter, which is low beside the
// text. Nothing of the first two may lie on the row, whichever was opened last, also with text of 200 %.
for (const size of ['100%', '200%']) {
  test(
    `the row of the selection is never covered in a chapter at 1440×900 (text ${size})`,
    { tag: ['@chapters', '@stack', '@cross-browser'] },
    async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await read(page);
      const webgl2 = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
      test.skip(!webgl2, 'no WebGL 2 here: the fallback has no scene to lie on the row');
      await expect(page.locator('[data-viewer-state]')).toHaveAttribute('data-viewer-state', /idle|fallback/, {
        timeout: 30_000,
      });
      // Through the CSSOM: the stack's CSP refuses an added style element.
      await page.evaluate((value) => {
        document.documentElement.style.fontSize = value;
      }, size);
      await openAreaList(page, text('viewer:areas.label'));
      await shownText(page).getByRole('button', { name: SEED_AREA_LINK_TEXT }).click();
      await expect(selectionRow(page)).toContainText(AREA_NAME);
      /** The least distance from the row to anything opened or pressed in the rail; negative = it lies on the row. */
      const clearance = () =>
        page.locator('[data-tip-bounds]').evaluate((stage) => {
          const row = stage.querySelector('[data-selection-row]')!.getBoundingClientRect();
          // What is scrolled out of the panel's own content is clipped there, so only the content's box counts.
          const parts = [...stage.querySelectorAll('button, [data-panel-content], [role="group"]')].filter(
            (part) => !part.closest('[data-selection-row]') && !part.parentElement!.closest('[data-panel-content]'),
          );
          return Math.min(
            ...parts
              .map((part) => part.getBoundingClientRect())
              .filter((box) => box.width > 0 && box.height > 0)
              .map((box) =>
                Math.max(row.left - box.right, box.left - row.right, row.top - box.bottom, box.top - row.bottom),
              ),
          );
        });
      await expect.poll(clearance).toBeGreaterThan(0);
      await expectRowUncovered(page);
      await page.getByRole('button', { name: text('viewer:appearance.show') }).click();
      await expect(page.getByRole('group', { name: text('viewer:appearance.group') })).toBeVisible();
      await expect.poll(clearance).toBeGreaterThan(0);
      await openAreaList(page, text('viewer:areas.label'));
      await expect.poll(clearance).toBeGreaterThan(0);
      await expectRowUncovered(page);
    },
  );
}

// #613: on a small phone the scene is as tall as its rows need: with an area selected nothing of the viewer is cut off
// by the scene or lies under something else, also with text of 200 %.
for (const size of ['100%', '200%']) {
  test(
    `every control of the scene can be hit on a 320×568 phone with an area selected (text ${size})`,
    { tag: ['@chapters', '@stack', '@cross-browser'] },
    async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 568 });
      await read(page);
      const webgl2 = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
      test.skip(!webgl2, 'no WebGL 2 here: the fallback has no scene to cut');
      await expect(page.locator('[data-viewer-state]')).toHaveAttribute('data-viewer-state', /idle|fallback/, {
        timeout: 30_000,
      });
      await page.getByRole('button', { name: catalogText('shell:cookies.ok') }).click();
      await page.mouse.move(1, 1);
      // Through the CSSOM: the stack's CSP refuses an added style element.
      await page.evaluate((value) => {
        document.documentElement.style.fontSize = value;
      }, size);
      await expect(selectionRow(page)).toContainText(AREA_NAME);
      /** What of the scene cannot be hit after scrolling only the page to it. */
      const unreachable = () =>
        page.getByRole('region', { name: /^Model/ }).evaluate((scene) =>
          [...scene.querySelectorAll<HTMLElement>('button, [data-selection-row]')]
            .filter((part) => part.checkVisibility({ visibilityProperty: true }))
            .filter((part) => {
              window.scrollTo(0, 0);
              const below = part.getBoundingClientRect().bottom - window.innerHeight;
              if (below > 0) window.scrollBy(0, below + 4);
              const box = part.getBoundingClientRect();
              const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
              return !hit || !part.contains(hit);
            })
            .map((part) => part.getAttribute('aria-label') ?? part.textContent),
        );
      await expect.poll(unreachable).toEqual([]);
    },
  );
}

// #613: the row of the selection has its room from the start, so a choice does not move the stuck scene or the text.
test(
  'a selection with a short and a long name keeps the height of the stuck scene on a phone',
  { tag: ['@chapters', '@stack', '@cross-browser'] },
  async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await read(page);
    const webgl2 = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
    test.skip(!webgl2, 'no WebGL 2 here: the fallback has no scene');
    await expect(page.locator('[data-viewer-state]')).toHaveAttribute('data-viewer-state', 'idle', { timeout: 30_000 });
    await page.getByRole('button', { name: catalogText('shell:cookies.ok') }).click();
    const scene = page.getByRole('region', { name: /^Model/ });
    await expect(scene).toHaveCSS('position', 'sticky');
    const height = async () => Math.round((await scene.boundingBox())!.height);
    await shownText(page).getByRole('button', { name: SEED_AREA_LINK_TEXT }).click();
    await expect(selectionRow(page)).toContainText(AREA_NAME);
    const withArea = await height();
    const shortest = [...AREA_NAMES].sort((a, b) => a.length - b.length)[0]!;
    await chooseArea(page, text('viewer:areas.label'), shortest);
    await expect.poll(height).toBe(withArea);
    await page.getByRole('button', { name: text('viewer:areas.clear') }).click();
    await expect(selectionRow(page)).toHaveText('');
    await expect.poll(height).toBe(withArea);
    await page.evaluate(() => window.scrollTo(0, 600));
    expect((await scene.boundingBox())!.y).toBeGreaterThanOrEqual(0);
  },
);

// #613: the scene's stage is dark, but what the viewer says in full screen lies on the theme's own background.
test(
  'in full screen in the light theme the selected area can be read',
  { tag: ['@chapters', '@stack', '@cross-browser'] },
  async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await read(page);
    const webgl2 = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
    test.skip(!webgl2, 'no WebGL 2 here: no full screen of a scene');
    await expect(page.locator('[data-viewer-state]')).toHaveAttribute('data-viewer-state', 'idle', { timeout: 30_000 });
    await shownText(page).getByRole('button', { name: SEED_AREA_LINK_TEXT }).click();
    await expect(selectionRow(page)).toContainText(AREA_NAME);
    await page.getByRole('button', { name: new RegExp(`^${text('viewer:controls.fullscreen')}`) }).click();
    await expect(page.locator('[data-fullscreen-root][data-fullscreen]')).toBeVisible();
    await expect(selectionRow(page)).not.toHaveCSS('color', 'rgb(255, 255, 255)');
  },
);

// #613: paper gets the name of the model in the text's colour, without the dark stage and its buttons.
for (const width of [390, 1280]) {
  test(
    `on paper only the name of the model is left of its scene (${width} px)`,
    { tag: ['@chapters', '@stack', '@cross-browser'] },
    async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ colorScheme: 'light' });
      await read(page);
      const scene = page.getByRole('region', { name: /^Model/ });
      await page.emulateMedia({ media: 'print', colorScheme: 'light' });
      const name = scene.getByRole('heading', { level: 2 });
      await expect(name).toBeVisible();
      await expect(name).not.toHaveCSS('color', 'rgb(255, 255, 255)');
      // A phone hides the name on screen in a box of one rem.
      expect((await name.boundingBox())!.width).toBeGreaterThan(40);
      await expect(scene).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(scene.getByRole('button')).toHaveCount(0);
    },
  );
}

// #668: an area chosen by a link while the panel is closed is in sight when it opens, and so is the search above it –
// only the list scrolls. A low stage: a chapter at 1440×900 with text of 200 %.
test(
  'the panel opened after an area link shows the search and the selected area',
  { tag: ['@chapters', '@stack'] },
  async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await read(page);
    await expect(page.locator('[data-viewer-state]')).toHaveAttribute('data-viewer-state', /idle|fallback/, {
      timeout: 30_000,
    });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    await shownText(page).getByRole('button', { name: SEED_AREA_LINK_TEXT }).click();
    await expect(selectionRow(page)).toContainText(AREA_NAME);
    await openAreaList(page, text('viewer:areas.label'));
    await expect(page.getByRole('option', { name: AREA_NAME, exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('option', { name: AREA_NAME, exact: true })).toBeInViewport({ ratio: 0.9 });
    await expect(areaCombobox(page, text('viewer:areas.label'))).toBeInViewport({ ratio: 1 });
  },
);

// #615 (CH-053): a subchapter without a main area opens on the first area its text links to, one with neither on the
// whole model, and coming back shows the area again.
test(
  'a subchapter opens the model on the area its text links to, the next one without any on the whole model',
  { tag: ['@chapters', '@stack', '@cross-browser'] },
  async ({ page }) => {
    await read(page);
    const viewer = page.locator('[data-viewer-state]');
    await expect(viewer).toHaveAttribute('data-viewer-state', /idle|fallback/, { timeout: 30_000 });
    const row = selectionRow(page);
    const selectedLine = text('viewer:areas.selected').replace('{name}', AREA_NAME);
    await expect(row).toContainText(selectedLine);
    await progress(page)
      .getByRole('button', { name: `2. ${reading.subchapters[1]}` })
      .click();
    await expect(row).toHaveText('');
    await progress(page)
      .getByRole('button', { name: new RegExp(`^1\\. ${reading.subchapters[0]}`) })
      .click();
    await expect(row).toContainText(selectedLine);
  },
);

// #480: the reader shows the main texture until an area is selected, yet it offers the areas (combobox, labels, area
// links), so the very first click on the model picks the area under the pointer – and so does a click after the
// selection was cleared. In the default view the middle of the seeded sphere is "Rovník" (scene.spec #268).
// The subchapter opens on the area its text links to, the north pole (#615): the selection is cleared and the camera put
// back to the default view first. So this proves the pick after a clear, the state #480 broke in, not the very first
// click of a viewer that never had a selection.
// Read-only over the seeded chapter.
test(
  'the first click on the model selects the area under the pointer, and so does a click after clearing it',
  { tag: ['@chapters', '@stack'] },
  async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await read(page);
    const webgl2 = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
    test.skip(!webgl2, 'no WebGL 2 here: the fallback has no model to click');
    await expectTexturedModel(page);
    const row = selectionRow(page);
    await expect(row).toContainText(AREA_NAME);
    await page.getByRole('button', { name: text('viewer:areas.clear') }).click();
    await expect(row).toHaveText('');
    await sceneCanvas(page).press('r');
    const area = AREAS[1];
    const selectedLine = text('viewer:areas.selected').replace('{name}', area);
    // Idle = the scene's queue is empty: the areas texture is loaded (it arrives beside the main one) and a clear has
    // switched back to the main texture, so a click is never ignored for a texture still on its way.
    const viewer = page.locator('[data-viewer-state]');
    const clickMiddle = async () => {
      await expect(viewer).toHaveAttribute('data-viewer-state', 'idle', { timeout: 30_000 });
      await sceneCanvas(page).scrollIntoViewIfNeeded();
      const canvas = (await sceneCanvas(page).boundingBox())!;
      await page.mouse.click(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
    };

    await clickMiddle();
    await expect(row).toContainText(selectedLine);

    await page.getByRole('button', { name: text('viewer:areas.clear') }).click();
    await expect(row).toHaveText('');
    await clickMiddle();
    await expect(row).toContainText(selectedLine);
  },
);

// #476: an area selected on the model of subchapter 1 does not follow the reader to subchapter 3, which shows another
// model: nothing is selected there and the console stays clean (the stale area made TextureManager log "Mask texture
// not found"). Read-only over the seeded chapter.
test(
  'an area selected in one subchapter is not selected on the other model of the next subchapter',
  { tag: ['@chapters', '@stack', '@cross-browser'] },
  async ({ page }) => {
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' || /Mask texture not found/.test(message.text())) problems.push(message.text());
    });
    await read(page);
    const viewer = page.locator('[data-viewer-state]');
    await expect(viewer).toHaveAttribute('data-viewer-state', /idle|fallback/, { timeout: 30_000 });
    const firstModel = await viewer.getAttribute('data-rendered-model');
    await shownText(page).getByRole('button', { name: SEED_AREA_LINK_TEXT }).click();
    const row = selectionRow(page);
    await expect(row).toContainText(text('viewer:areas.selected').replace('{name}', AREA_NAME));

    await progress(page)
      .getByRole('button', { name: `3. ${reading.subchapters[2]}` })
      .click();
    await expect.poll(() => new URL(page.url()).searchParams.get('subchapter')).toBe('s3');
    // The scene shows the other model (headless Firefox has no WebGL 2: its fallback renders no model).
    if ((await viewer.getAttribute('data-viewer-state')) !== 'fallback') {
      await expect(viewer).not.toHaveAttribute('data-rendered-model', firstModel ?? '', { timeout: 30_000 });
      await expect(viewer).toHaveAttribute('data-viewer-state', 'idle', { timeout: 30_000 });
    }
    // Nothing selected: the list offers the new model's areas with none chosen, no row names a selected area.
    await expect(row).toHaveText('');
    await expect(page.getByRole('button', { name: text('viewer:areas.clear') })).toHaveCount(0);
    expect(problems).toEqual([]);
  },
);

test(
  'the progress bar and "Obsah kapitoly" work by keyboard',
  { tag: ['@chapters', '@stack', '@cross-browser'] },
  async ({ page }) => {
    await read(page);
    const third = progress(page).getByRole('button', { name: `3. ${reading.subchapters[2]}` });
    await tabTo(page, third);
    await page.keyboard.press('Enter');
    await expect.poll(() => new URL(page.url()).searchParams.get('subchapter')).toBe('s3');
    await expect(third).toHaveAttribute('aria-current', 'step');
    // #249: the new subchapter's heading takes the focus.
    await expect(shownText(page).getByRole('heading', { name: reading.subchapters[2] })).toBeFocused();

    // "Obsah kapitoly" sits in the progress bar, above the text.
    const toggle = page.getByRole('button', { name: text('chapters:reader.toc.open') });
    await tabTo(page, toggle, { backward: true });
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const second = page
      .getByRole('list', { name: text('chapters:reader.toc.list') })
      .getByRole('button', { name: new RegExp(`^2\\s*${reading.subchapters[1]}`) });
    await tabTo(page, second);
    await page.keyboard.press('Enter');
    await expect.poll(() => new URL(page.url()).searchParams.get('subchapter')).toBe('s2');
    await expect(shownText(page).getByRole('heading', { level: 2 }).first()).toHaveText(reading.subchapters[1]!);
  },
);

test(
  'on a 375 px phone the list of areas opens below the model and offers the areas; no horizontal scrolling',
  { tag: ['@chapters', '@stack', '@cross-browser'] },
  async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await read(page);
    // #668: one button until opened; a chapter has no texture switch, so every area is offered.
    await openAreaList(page, text('viewer:areas.label'));
    await expect(page.getByRole('option', { name: AREA_NAME, exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(
      0,
    );
  },
);

test(
  'the chapter answer carries model ids only: no models, no quizzes (#84, #73, R25)',
  { tag: ['@chapters', '@stack'] },
  async ({ page }) => {
    const answer = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/chapters/${reading.published.id}`);
    await read(page);
    const body = (await (await answer).json()) as Record<string, unknown>;
    expect(Object.keys(body)).not.toContain('models');
    expect(Object.keys(body)).not.toContain('quizzes');
    // The seeded model first, then the models of subchapters 3 and 4 in document order (CH-017).
    expect(body['modelIds']).toHaveLength(3);
    expect((body['modelIds'] as string[])[0]).toBe(reading.mainModelId);
  },
);

test(
  'M3-10: "Ověřte si znalosti" lists the published quiz of the chapter with the latest result; the chapter answer still has no quizzes (CH-011, #48, #84)',
  { tag: ['@chapters', '@stack'] },
  async ({ page }) => {
    test.setTimeout(240_000);
    const quizzes = await createResultsFixture();
    try {
      const answer = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/chapters/${quizzes.chapter.id}`);
      await page.goto(`/chapters/${quizzes.chapter.id}`);
      await settle(page);
      const body = (await (await answer).json()) as Record<string, unknown>;
      expect(Object.keys(body)).not.toContain('quizzes');
      const heading = page.getByRole('heading', { level: 2, name: text('chapters:reader.quizzes.title') });
      await expect(heading).toBeVisible();
      const section = page.locator('section', { has: heading });
      await expect(section.getByRole('link', { name: quizzes.quiz.name })).toHaveAttribute(
        'href',
        `/quizzes/${quizzes.quiz.id}`,
      );
      await expect(section.getByRole('link', { name: /50\s?%/ })).toHaveAttribute(
        'href',
        `/quizzes/results/${quizzes.resultId}`,
      );
      const { violations } = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
      // A chapter without quizzes has no section at all.
      await page.goto(`/chapters/${quizzes.bareChapter.id}`);
      await settle(page);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(quizzes.bareChapter.name);
      await expect(heading).toHaveCount(0);
    } finally {
      await quizzes.cleanup();
    }
  },
);

test(
  'a draft chapter is "Kapitolu se nepodařilo načíst" for a student, without technical details',
  { tag: ['@chapters', '@stack'] },
  async ({ page }) => {
    await page.goto(`/chapters/${reading.draft.id}`);
    await settle(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(text('chapters:reader.error.title'));
    await expect(page.getByText(text('chapters:reader.error.missing'))).toBeVisible();
    await expect(page.getByText(/NOT_FOUND|404/)).toHaveCount(0);
    await expect(page).toHaveTitle(`${text('shell:app.name')} – ${text('chapters:reader.error.title')}`);
  },
);

test(
  'the reader: one h1, its title, no serious or critical axe violation in light, dark and at 320 px',
  { tag: ['@chapters', '@stack', '@a11y'] },
  async ({ page }) => {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await read(page);
      await page.getByRole('button', { name: text('chapters:reader.toc.open') }).click();
      await expect(page.locator('h1')).toHaveCount(1);
      await expect(page).toHaveTitle(`${text('shell:app.name')} – ${reading.published.name}`);
      const { violations } = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
        .analyze();
      expect(
        violations
          .filter((v) => v.impact === 'serious' || v.impact === 'critical')
          .map((v) => `${colorScheme} ${v.id}`),
      ).toEqual([]);
    }
    await page.setViewportSize({ width: 320, height: 720 });
    await read(page, 4);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(
      0,
    );
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
  },
);

test(
  "the reader's LCP < 2.5 s and CLS <= 0.1 while the viewer loads (reference network, p75 of 4 cold loads)",
  { tag: ['@chapters', '@stack', '@perf'] },
  async ({ browser, baseURL }) => {
    test.setTimeout(240_000);
    const samples: VitalsSample[] = [];
    for (let i = 0; i < 4; i++) {
      const context = await browser.newContext({ baseURL, ignoreHTTPSErrors: true, locale: 'cs-CZ' });
      try {
        await useSession(context, 'bart');
        const page = await context.newPage();
        const cdp = await context.newCDPSession(page);
        await cdp.send('Network.enable');
        await cdp.send('Network.emulateNetworkConditions', {
          offline: false,
          latency: REFERENCE_NETWORK.rttMs,
          downloadThroughput: REFERENCE_NETWORK.downloadBitsPerSecond / 8,
          uploadThroughput: REFERENCE_NETWORK.downloadBitsPerSecond / 8,
        });
        await page.addInitScript(observeVitals);
        // First subchapter named in the address: without it the reader resumes on bart's last one, which other specs move.
        await page.goto(`/chapters/${reading.published.id}?subchapter=${reading.subchapterIds[0]}`);
        await settle(page);
        await expect(page.locator('[data-viewer-state]')).toHaveAttribute('data-viewer-state', /idle|fallback/, {
          timeout: 60_000,
        });
        samples.push(await readVitals(page));
      } finally {
        await context.close();
      }
    }
    console.log(`/chapters/:chapterId vitals: ${JSON.stringify(samples)}`);
    expect(vitalsProblems('/chapters/:chapterId', samples)).toEqual([]);
  },
);

test(
  'the reader route with its scene stays within the nfr.md budgets (route with scene ≤ 600 kB, scene ≤ 250 kB)',
  { tag: ['@chapters', '@stack', '@platform'] },
  async ({ page }) => {
    const requested = recordJs(page);
    await read(page);
    await expect(page.locator('[data-viewer-state]')).toHaveAttribute('data-viewer-state', /idle|fallback/, {
      timeout: 30_000,
    });
    await page.waitForLoadState('networkidle');
    const result = checkRouteBudget('/chapters/:chapterId', measure(requested));
    const kB = (n: number) => (n / 1000).toFixed(1);
    console.log(
      `/chapters/:chapterId: total ${kB(result.totals.total)} kB = shell ${kB(result.totals.shell)} + shared ` +
        `${kB(result.totals.shared)} + remoteEntry ${kB(result.totals.remoteEntry)} + remote ${kB(result.totals.remote)}` +
        ` + scene ${kB(result.totals.scene)}`,
    );
    expect(result.totals.scene, 'scene code on the reader').toBeGreaterThan(0);
    expect(result.violations).toEqual([]);
  },
);
