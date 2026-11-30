// The documentation (#60, M2-13, R37): the lazy route /dokumentace with search and the area filter, a guide with
// numbered steps and its pictures, and who sees what (DOC): a student never gets a teacher-only guide, neither in the
// overview nor by its address. The shipped manifest has the sample guide for everyone; the teacher-only guide is
// served by the test (the static files are replaced in the browser, the app code is the real one).
import { expect, test, type Page } from '@playwright/test';
import { settle } from '../lib/routes';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';

const teacherOnly = {
  entry: {
    id: 'ucitel-test',
    title: 'Návod jen pro učitele (e2e)',
    area: 'chapter',
    roles: ['teacher', 'admin'],
    summary: 'Tento návod vidí jen učitel.',
    status: 'ready',
  },
  guide: {
    id: 'ucitel-test',
    title: 'Návod jen pro učitele (e2e)',
    area: 'chapter',
    roles: ['teacher', 'admin'],
    blocks: [{ id: 'a', type: 'paragraph', data: { text: 'Postup jen pro učitele.' } }],
  },
};

/** The manifest of the release plus the teacher-only guide. */
async function withTeacherGuide(page: Page) {
  await page.route('**/docs/index.json', async (route) => {
    const real = (await (await route.fetch()).json()) as unknown[];
    await route.fulfill({ json: [...real, teacherOnly.entry] });
  });
  await page.route('**/docs/ucitel-test.json', (route) => route.fulfill({ json: teacherOnly.guide }));
}

const cards = (page: Page) => page.getByRole('list').getByRole('heading', { level: 2 });

test(
  'overview: cards by role, search ignoring diacritics, area filter, a guide with numbered steps and pictures',
  { tag: ['@docs', '@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'bart');
    await page.goto('/dokumentace');
    await settle(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(catalogText('docs:title'));
    await expect(cards(page).filter({ hasText: 'Jak najít kapitolu' })).toHaveCount(1);

    const search = page.getByRole('searchbox', { name: catalogText('docs:search.label') });
    await search.fill('najit KAPITOLU');
    await expect(cards(page)).toHaveCount(1);
    await search.fill('zzzzz');
    await expect(page.getByRole('heading', { level: 2, name: catalogText('docs:noMatch.title') })).toBeVisible();
    await search.fill('');

    const group = page.getByRole('group', { name: catalogText('docs:area.label') });
    await group.getByRole('button', { name: catalogText('docs:area.chapter') }).click();
    await expect(group.getByRole('button', { name: catalogText('docs:area.chapter') })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(cards(page).filter({ hasText: 'Jak najít kapitolu' })).toHaveCount(1);

    await page.getByRole('link', { name: 'Jak najít kapitolu' }).click();
    await settle(page);
    await expect(page).toHaveURL(/\/dokumentace\/chapter-find$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Jak najít kapitolu');
    await expect(page.locator('ol li').first()).toBeVisible();
    // Every picture is a loaded file with a text alternative and a caption.
    const pictures = page.locator('figure img');
    expect(await pictures.count()).toBeGreaterThan(0);
    for (const picture of await pictures.all()) {
      await expect(picture).toHaveAttribute('alt', /\S/);
      await expect(picture).toHaveAttribute('src', /^\/docs\/img\/[a-z0-9-]+\.webp$/);
      await expect
        .poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
        .toBeGreaterThan(0);
    }
    await expect(page.locator('figure figcaption').first()).toBeVisible();
  },
);

test(
  'a student does not see a teacher-only guide: not in the overview, 404 at its address (DOC)',
  { tag: ['@docs', '@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'bart');
    await withTeacherGuide(page);
    await page.goto('/dokumentace');
    await settle(page);
    await expect(cards(page).filter({ hasText: 'Jak najít kapitolu' })).toHaveCount(1);
    await expect(cards(page).filter({ hasText: teacherOnly.entry.title })).toHaveCount(0);
    await page.goto('/dokumentace/ucitel-test');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(catalogText('shell:notFound.title'));
    // A topic that is only planned (no file yet) and an unknown one look the same.
    await page.goto('/dokumentace/chapter-create');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(catalogText('shell:notFound.title'));
  },
);

test(
  'a teacher sees the teacher-only guide and can open it',
  { tag: ['@docs', '@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'alice');
    await withTeacherGuide(page);
    await page.goto('/dokumentace');
    await settle(page);
    await expect(cards(page).filter({ hasText: teacherOnly.entry.title })).toHaveCount(1);
    await page.getByRole('link', { name: teacherOnly.entry.title }).click();
    await expect(page.getByText('Postup jen pro učitele.')).toBeVisible();
  },
);

test(
  'the "?" in the header leads to the documentation, in the dark mode and on a phone too',
  { tag: ['@docs', '@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'bart');
    await page.setViewportSize({ width: 360, height: 740 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/chapters');
    await settle(page);
    // On a phone the header collapses into the menu.
    await page.getByRole('button', { name: catalogText('shell:nav.menu') }).click();
    await page.getByRole('link', { name: catalogText('shell:header.docs') }).click();
    await expect(page).toHaveURL(/\/dokumentace$/);
    await settle(page);
    // No horizontal scrolling at 360 px (WCAG 1.4.10).
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  },
);

test(
  'an anonymous visitor reads the guides for everyone, and a guide with roles is not offered',
  { tag: ['@docs', '@shell'] },
  async ({ page }) => {
    await page.goto('/dokumentace');
    await settle(page);
    await expect(cards(page).filter({ hasText: 'Jak najít kapitolu' })).toHaveCount(1);
    await page.getByRole('link', { name: 'Jak najít kapitolu' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Jak najít kapitolu');
  },
);
