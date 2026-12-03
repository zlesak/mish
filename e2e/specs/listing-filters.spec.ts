// The shared filter bar of the four listings on the compose stack (zlesak/mish#253, #255): typing, a filter or sorting
// never moves the focus (only a real navigation does), a programmatic focus target draws no ring, every tick applies at
// once (no "Zobrazit N" button) with one chip per value as a repeated URL parameter that Back restores, and at 320 and
// 393 px the bar restacks without horizontal scrolling and without serious or critical axe violations.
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
    param: 'stav',
    sort: texts.chapters.list.filters.sort.label,
  },
  {
    name: 'models (teacher)',
    path: '/models',
    user: 'alice',
    title: texts.models.page.title,
    search: texts.models.filters.search,
    panel: texts.models.filters.panel,
    group: texts.models.filters.state.label,
    param: 'stav',
    sort: texts.models.filters.sort.label,
  },
  {
    name: 'quizzes (student)',
    path: '/quizzes',
    user: 'bart',
    title: texts.quizzes.page.title,
    search: texts.quizzes.list.filters.search,
    panel: texts.quizzes.list.filters.panel,
    group: texts.quizzes.list.filters.author,
    param: 'autor',
    sort: texts.quizzes.list.filters.sort.label,
  },
  {
    name: 'results (teacher)',
    path: '/quizzes/vysledky',
    user: 'alice',
    title: texts['quiz-results'].results.titleTeacher,
    search: texts['quiz-results'].results.filters.search,
    panel: texts['quiz-results'].results.filters.panel,
    group: texts['quiz-results'].results.filters.quiz,
    param: 'kviz',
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
          await expect.poll(() => params(page, 'hledat')).toEqual([typed]);
          await expect(search).toBeFocused();
        }
        await expect.poll(() => params(page, 'hledat')).toEqual(['xq']);
        await expect(search).toBeFocused();
        // The URL changed twice, still no ring on <main> and the focus never went there.
        expect(await activeLabel(page)).not.toBe('main-content');

        const sort = page.getByRole('combobox', { name: listing.sort });
        await sort.focus();
        await sort.selectOption({ index: 1 });
        await expect.poll(() => new URL(page.url()).searchParams.has('razeni')).toBe(true);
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
        await group.click();
        const options = page.getByRole('option');
        await expect(options.first()).toBeVisible();
        const ticks = Math.min(2, await options.count());
        for (let i = 0; i < ticks; i++) {
          if (i > 0) await group.click();
          await page.getByRole('option').nth(i).click();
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
          const search = page.getByRole('searchbox', { name: listing.search });
          const panel = page.getByRole('button', { name: new RegExp(`^${listing.panel}`) });
          const sort = page.getByRole('combobox', { name: listing.sort });
          const [s, p, o] = await Promise.all([search.boundingBox(), panel.boundingBox(), sort.boundingBox()]);
          // Search on its own row; Filtry and the sort select side by side below it, aligned at the bottom.
          expect(p!.y).toBeGreaterThan(s!.y + s!.height - 1);
          expect(Math.abs(p!.y + p!.height - (o!.y + o!.height))).toBeLessThan(2);
          expect(o!.x).toBeGreaterThan(p!.x);
          await panel.click();
          await expect(fieldOf(page, listing)).toBeVisible();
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
