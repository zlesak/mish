// The shared filter bar of the four listings on the compose stack (zlesak/mish#253, #255): typing, a filter or sorting
// never moves the focus (only a real navigation does), a programmatic focus target draws no ring, every tick applies at
// once (no "Zobrazit N" button) with one chip per value as a repeated URL parameter that Back restores, and at 320 and
// 393 px the row keeps only the search and the filter icon (#283: the quick switch and the sorting are in the panel;
// #462: the chapters' bar is the standard one again, without the "i v obsahu" checkbox of #448), without horizontal
// scrolling and without serious or critical axe violations. #449: a bar without a panel (the student's
// course listing: search and sorting only) wraps instead, the sorting below a full-width search.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import type { TestUser } from '../lib/keycloak';
import { useSession } from '../lib/session';
import { texts } from '../lib/texts';

interface Listing {
  name: string;
  path: string;
  user: TestUser;
  title: string;
  search: string;
  panel: string;
  /** The first multi-value criterion of the panel for this user, and its URL parameter. */
  group: string;
  param: string;
  sort: string;
  /** The quick switch "Vše / Moje / Moje koncepty" (teachers in chapters and models only). */
  scope?: string;
}

const listings: Listing[] = [
  {
    name: 'chapters (teacher)',
    path: '/chapters',
    user: 'alice',
    title: texts.chapters.page.title,
    search: texts.chapters.list.filters.search,
    panel: texts.chapters.list.filters.panel,
    group: texts.chapters.list.filters.state.label,
    param: 'state',
    sort: texts.chapters.list.filters.sort.label,
    scope: texts.chapters.list.filters.scope.label,
  },
  {
    name: 'models (teacher)',
    path: '/models',
    user: 'alice',
    title: texts.models.page.title,
    search: texts.models.filters.search,
    panel: texts.models.filters.panel,
    group: texts.models.filters.state.label,
    param: 'state',
    sort: texts.models.filters.sort.label,
    scope: texts.models.filters.scope.label,
  },
  {
    name: 'quizzes (student)',
    path: '/quizzes',
    user: 'bart',
    title: texts.quizzes.page.title,
    search: texts.quizzes.list.filters.search,
    panel: texts.quizzes.list.filters.panel,
    group: texts.quizzes.list.filters.author,
    param: 'author',
    sort: texts.quizzes.list.filters.sort.label,
  },
  {
    name: 'results (teacher)',
    path: '/quizzes/results',
    user: 'alice',
    title: texts['quiz-results'].results.titleTeacher,
    search: texts['quiz-results'].results.filters.search,
    panel: texts['quiz-results'].results.filters.panel,
    group: texts['quiz-results'].results.filters.quiz,
    param: 'quiz',
    sort: texts['quiz-results'].results.filters.sort.label,
  },
];

const fieldOf = (page: Page, listing: Listing) => page.getByRole('combobox', { name: new RegExp(`^${listing.group}`) });
const params = (page: Page, key: string) => new URL(page.url()).searchParams.getAll(key);
const activeLabel = (page: Page) =>
  page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.id ?? '');
const horizontalOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

async function open(page: Page, listing: Listing) {
  await page.goto(listing.path);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(listing.title);
  await page.waitForLoadState('networkidle');
}

for (const listing of listings) {
  test.describe(listing.name, () => {
    test.beforeEach(async ({ context }) => {
      await useSession(context, listing.user);
    });

    test(
      '#253: typing (slower than the debounce, so the URL changes between keys) and sorting keep the focus',
      { tag: ['@listing-filters', '@stack'] },
      async ({ page }) => {
        await open(page, listing);
        const search = page.getByRole('searchbox', { name: listing.search });
        await search.click();
        let typed = '';
        for (const key of 'xq') {
          await page.keyboard.type(key);
          typed += key;
          // Wait for the URL write of this key (after the debounce) before the next one: that write moved the focus.
          await expect.poll(() => params(page, 'q')).toEqual([typed]);
          await expect(search).toBeFocused();
        }
        await expect.poll(() => params(page, 'q')).toEqual(['xq']);
        await expect(search).toBeFocused();
        // The URL changed twice, still no ring on <main> and the focus never went there.
        expect(await activeLabel(page)).not.toBe('main-content');

        const sort = page.getByRole('combobox', { name: listing.sort });
        await sort.focus();
        await sort.selectOption({ index: 1 });
        await expect.poll(() => new URL(page.url()).searchParams.has('sort')).toBe(true);
        await expect(sort).toBeFocused();
      },
    );

    test(
      '#253: a programmatic focus target draws no ring after keyboard input; a control keeps its ring',
      { tag: ['@listing-filters', '@stack'] },
      async ({ page }) => {
        await open(page, listing);
        await page.getByRole('searchbox', { name: listing.search }).press('Tab');
        const panel = page.getByRole('button', { name: new RegExp(`^${listing.panel}`) });
        const controlRing = await panel.evaluate((el) => {
          (el as HTMLElement).focus();
          return getComputedStyle(el).outlineStyle;
        });
        expect(controlRing).not.toBe('none');
        // What the shell does after a navigation (and the skip link): focus <main> from script, after a key press.
        const mainRing = await page.evaluate(() => {
          const main = document.getElementById('main-content')!;
          main.focus();
          const style = getComputedStyle(main);
          const invisible =
            style.outlineStyle === 'none' || style.outlineColor === 'rgba(0, 0, 0, 0)' || style.outlineWidth === '0px';
          return { focused: document.activeElement === main, invisible };
        });
        expect(mainRing).toEqual({ focused: true, invisible: true });
      },
    );

    test(
      '#253: picks apply at once, one chip per value, repeated in the URL; Back restores; no apply button',
      { tag: ['@listing-filters', '@stack'] },
      async ({ page }) => {
        await open(page, listing);
        await page.getByRole('button', { name: new RegExp(`^${listing.panel}`) }).click();
        const group = fieldOf(page, listing);
        await expect(group).toBeVisible();
        await expect(page.getByRole('button', { name: /^Zobrazit \d/ })).toHaveCount(0);
        // #283: every multi-value field is a combobox; pick two different options one after the other, the focus stays.
        // The list puts the options not picked yet first and the picked ones after them, so the first option is always
        // a new one (with only two options, as in Stav, the second one after a pick is the picked one: a click unpicks).
        await group.click();
        const options = page.getByRole('option');
        await expect(options.first()).toBeVisible();
        const ticks = Math.min(2, await options.count());
        for (let i = 0; i < ticks; i++) {
          if (i > 0) await group.click();
          await page.getByRole('option').first().click();
          await expect.poll(() => params(page, listing.param)).toHaveLength(i + 1);
          await expect(group).toBeFocused();
        }
        const chipButtons = page.getByRole('search').getByRole('list').getByRole('button');
        await expect(chipButtons).toHaveCount(ticks);
        await page.goBack();
        await expect.poll(() => params(page, listing.param)).toHaveLength(ticks - 1);
      },
    );

    for (const width of [320, 393]) {
      test(
        `#255: at ${width} px the bar restacks without horizontal scrolling and is axe clean with the panel open`,
        { tag: ['@listing-filters', '@stack'] },
        async ({ page }) => {
          await page.setViewportSize({ width, height: 800 });
          await open(page, listing);
          const bar = page.getByRole('search');
          const search = bar.getByRole('searchbox', { name: listing.search });
          const panel = bar.getByRole('button', { name: new RegExp(`^${listing.panel}`) });
          const sort = bar.getByRole('combobox', { name: listing.sort });
          // #283: a bar narrower than 40rem keeps only the search and the filter icon in its row; the sorting and the
          // quick switch are not there (they move into the panel, hidden while it is closed).
          await expect(panel).toBeVisible();
          await expect(sort).toHaveCount(0);
          if (listing.scope) await expect(bar.getByRole('group', { name: listing.scope })).toHaveCount(0);
          const [s, p] = await Promise.all([search.boundingBox(), panel.boundingBox()]);
          // One row: the icon button right of the search box, overlapping it vertically; nothing between them (#462).
          expect(p!.x).toBeGreaterThanOrEqual(s!.x + s!.width - 1);
          expect(p!.y).toBeLessThan(s!.y + s!.height);
          expect(p!.y + p!.height).toBeGreaterThan(s!.y);
          await expect(bar.getByRole('checkbox')).toHaveCount(0);
          // #448 (QA): the search keeps a usable text area (its width without the paddings) of at least 120 px.
          const textArea = await search.evaluate((el) => {
            const style = getComputedStyle(el);
            return el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          });
          expect(textArea).toBeGreaterThanOrEqual(120);
          await panel.click();
          await expect(fieldOf(page, listing)).toBeVisible();
          // Open, the panel starts with the quick switch and the sorting.
          const panelGroup = bar.getByRole('group', { name: new RegExp(`^${listing.panel}`) });
          await expect(panelGroup.getByRole('combobox', { name: listing.sort })).toBeVisible();
          if (listing.scope) await expect(panelGroup.getByRole('group', { name: listing.scope })).toBeVisible();
          expect(await horizontalOverflow(page)).toBe(0);
          const { violations } = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
            .analyze();
          expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual(
            [],
          );
        },
      );
    }
  });
}

// #449 (QA F1): the student's course listing has no "Filtry" panel (no Stav for a student, CRS-030), so its narrow bar
// cannot move the sorting into one. The row wraps: the search fills the first line, "Řadit" follows below; the search
// keeps a usable text area, nothing scrolls sideways, and axe finds nothing serious.
test.describe('courses (student, no panel)', () => {
  test.beforeEach(async ({ context }) => {
    await useSession(context, 'bart');
  });

  for (const width of [320, 393]) {
    test(
      `#449: at ${width} px the search takes its own line, the sorting below it, no horizontal scrolling, axe clean`,
      { tag: ['@listing-filters', '@stack'] },
      async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });
        await page.goto('/courses');
        await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.courses.list.mine);
        await page.waitForLoadState('networkidle');
        const bar = page.getByRole('search', { name: texts.courses.list.filters.label });
        const search = bar.getByRole('searchbox', { name: texts.courses.list.filters.search });
        const sort = bar.getByRole('combobox', { name: texts.courses.list.filters.sort.label });
        await expect(bar.getByRole('button', { name: new RegExp(`^${texts.courses.list.filters.panel}`) })).toHaveCount(
          0,
        );
        await expect(sort).toBeVisible();
        const [b, s, o] = await Promise.all([bar.boundingBox(), search.boundingBox(), sort.boundingBox()]);
        expect(s!.width).toBeGreaterThanOrEqual(b!.width - 1);
        expect(o!.y).toBeGreaterThanOrEqual(s!.y + s!.height - 1);
        const textArea = await search.evaluate((el) => {
          const style = getComputedStyle(el);
          return el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        });
        expect(textArea).toBeGreaterThanOrEqual(120);
        // Typing and sorting still work from the wrapped row and keep the focus.
        await search.fill('x');
        await expect.poll(() => params(page, 'q')).toEqual(['x']);
        // selectOption does not move the focus (as in the #253 test above): focus the select like a keyboard user.
        await sort.focus();
        await sort.selectOption({ index: 1 });
        await expect.poll(() => new URL(page.url()).searchParams.has('sort')).toBe(true);
        await expect(sort).toBeFocused();
        expect(await horizontalOverflow(page)).toBe(0);
        const { violations } = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
          .analyze();
        expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual(
          [],
        );
      },
    );
  }
});

// #491: React Aria's own texts follow the app language, not the browser's. In an English browser (en-US) the Czech
// results page names the filter combobox's button "Zobrazit doporučení Kvíz", not "Show suggestions Kvíz".
test.describe('results (teacher) in an en-US browser', () => {
  test.use({ locale: 'en-US' });
  test.beforeEach(async ({ context }) => {
    await useSession(context, 'alice');
  });

  test(
    '#491: the Czech UI names the combobox button in Czech whatever the browser language',
    { tag: ['@listing-filters', '@stack'] },
    async ({ page }) => {
      const results = listings.find((listing) => listing.param === 'quiz')!;
      await open(page, results);
      expect(await page.evaluate(() => navigator.language)).toBe('en-US');
      await page.getByRole('button', { name: new RegExp(`^${results.panel}`) }).click();
      await expect(fieldOf(page, results)).toBeVisible();
      await expect(
        page.getByRole('button', { name: `Zobrazit doporučení ${results.group}`, exact: true }),
      ).toBeVisible();
      await expect(page.getByRole('button', { name: /Show suggestions/ })).toHaveCount(0);
    },
  );
});
