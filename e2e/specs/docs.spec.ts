// The documentation (#60, M2-13, R37): the lazy route /help with search and the area filter, a guide with
// numbered steps and its pictures, and who sees what (DOC). Guides for some roles only come from the API after the
// role check (M2-14a, docs/api/docs.yaml), never as static files: the shipped teacher guide `model-create` ("Nahrát
// model") is 404 for a student and an anonymous visitor, by the API and in the UI; a teacher reads it.
import { expect, request as playwrightRequest, test, type Page } from '@playwright/test';
import { apiAs, stackUrl } from '../lib/api';
import { settle } from '../lib/routes';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';

const teacherGuide = { id: 'model-create', title: 'Nahrát model', text: /Přetáhněte do formuláře všechny soubory/ };

const cards = (page: Page) => page.getByRole('list').getByRole('heading', { level: 3 });

test(
  'overview: cards by role, search ignoring diacritics, area filter, a guide with numbered steps and pictures',
  { tag: ['@docs', '@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'bart');
    await page.goto('/help');
    await settle(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(catalogText('docs:title'));
    await expect(cards(page).filter({ hasText: 'Jak najít kapitolu' })).toHaveCount(1);

    const search = page.getByRole('searchbox', { name: catalogText('docs:search.label') });
    // Other guides say these words in their text; the one with them in its title comes first (#1060).
    await search.fill('najit KAPITOLU');
    await expect(cards(page).first()).toHaveText('Jak najít kapitolu');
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
    await expect(page).toHaveURL(/\/help\/chapter-find$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Jak najít kapitolu');
    await expect(page.locator('ol li').first()).toBeVisible();
    // Every picture is a loaded file with a text alternative and a caption.
    const pictures = page.locator('figure img');
    expect(await pictures.count()).toBeGreaterThan(0);
    for (const picture of await pictures.all()) {
      await picture.scrollIntoViewIfNeeded(); // lazy pictures load near the window; full-width ones are far apart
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
  'a student does not get a teacher guide: not in the overview, 404 at its address and from the API (DOC, M2-14a)',
  { tag: ['@docs', '@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'bart');
    await page.goto('/help');
    await settle(page);
    await expect(cards(page).filter({ hasText: 'Jak najít kapitolu' })).toHaveCount(1);
    await expect(cards(page).filter({ hasText: teacherGuide.title })).toHaveCount(0);
    await page.goto(`/help/${teacherGuide.id}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(catalogText('shell:notFound.title'));
    await expect(page.getByText(teacherGuide.text)).toHaveCount(0);
    // Other teacher guides (a chapter and a quiz one) and an unknown topic look the same: not found.
    for (const id of ['chapter-create', 'quiz-create', 'quiz-results', 'nope']) {
      await page.goto(`/help/${id}`);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(catalogText('shell:notFound.title'));
    }

    const bart = await apiAs('bart');
    try {
      const list = await bart.get('/api/docs/guides');
      expect(list.status()).toBe(200);
      expect(((await list.json()) as { id: string }[]).map((e) => e.id)).not.toContain(teacherGuide.id);
      const guide = await bart.get(`/api/docs/guides/${teacherGuide.id}`);
      expect(guide.status()).toBe(404);
      expect(((await guide.json()) as { code: string }).code).toBe('NOT_FOUND');
      for (const url of ['/api/docs/images/..%2Findex.json', '/api/docs/images/model-create.json'])
        expect((await bart.get(url)).status(), url).toBe(404);
    } finally {
      await bart.dispose();
    }
  },
);

test(
  'a role guide is not a static file of the shell (nobody downloads it past the role check)',
  { tag: ['@docs', '@stack'] },
  async () => {
    const anonymous = await playwrightRequest.newContext({ baseURL: stackUrl(), ignoreHTTPSErrors: true });
    try {
      const manifest = (await (await anonymous.get('/docs/index.json')).json()) as { roles: string[] }[];
      expect(manifest.filter((e) => e.roles.length > 0)).toEqual([]);
      const file = await anonymous.get(`/docs/${teacherGuide.id}.json`);
      expect(await file.text()).not.toMatch(teacherGuide.text);
      const api = await anonymous.get(`/api/docs/guides/${teacherGuide.id}`);
      expect(api.status()).toBe(401);
    } finally {
      await anonymous.dispose();
    }
  },
);

test(
  'a teacher sees the teacher guide from the API and can open it',
  { tag: ['@docs', '@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'alice');
    await page.goto('/help');
    await settle(page);
    await expect(cards(page).filter({ hasText: teacherGuide.title })).toHaveCount(1);
    await page.getByRole('link', { name: teacherGuide.title }).click();
    await expect(page).toHaveURL(new RegExp(`/help/${teacherGuide.id}$`));
    await expect(page.getByText(teacherGuide.text)).toBeVisible();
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
    await expect(page).toHaveURL(/\/help$/);
    await settle(page);
    // No horizontal scrolling at 360 px (WCAG 1.4.10).
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  },
);

test(
  'an anonymous visitor reads the guides for everyone, and a guide with roles is not offered',
  { tag: ['@docs', '@shell'] },
  async ({ page }) => {
    await page.goto('/help');
    await settle(page);
    await expect(cards(page).filter({ hasText: 'Jak najít kapitolu' })).toHaveCount(1);
    await expect(cards(page).filter({ hasText: teacherGuide.title })).toHaveCount(0);
    await page.getByRole('link', { name: 'Jak najít kapitolu' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Jak najít kapitolu');
    await page.goto(`/help/${teacherGuide.id}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(catalogText('shell:notFound.title'));
  },
);

test(
  'M2-14c: every written guide opens for the roles it is for, with every picture loaded and described',
  { tag: ['@docs', '@stack'] },
  async ({ browser }) => {
    test.setTimeout(180_000);
    const anonymous = await playwrightRequest.newContext({ baseURL: stackUrl(), ignoreHTTPSErrors: true });
    const publicIds = ((await (await anonymous.get('/docs/index.json')).json()) as { id: string; status: string }[])
      .filter((e) => e.status === 'ready')
      .map((e) => e.id);
    await anonymous.dispose();
    const opened = new Set<string>();
    for (const user of ['bart', 'alice', 'carol'] as const) {
      const api = await apiAs(user);
      const roleIds = ((await (await api.get('/api/docs/guides')).json()) as { id: string; status: string }[])
        .filter((e) => e.status === 'ready')
        .map((e) => e.id);
      await api.dispose();
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      await useSession(context, user);
      const page = await context.newPage();
      for (const id of [...publicIds, ...roleIds].filter((g) => !opened.has(g))) {
        await page.goto(`/help/${id}`);
        await settle(page);
        await expect(page.locator('ol li').first(), `${id}: numbered steps`).toBeVisible();
        for (const picture of await page.locator('figure img').all()) {
          await expect(picture, id).toHaveAttribute('alt', /\S/);
          // Guide pictures load lazily: a reader scrolls to them.
          await picture.scrollIntoViewIfNeeded();
          await expect
            .poll(() => picture.evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : 0)), {
              message: id,
            })
            .toBeGreaterThan(0);
        }
        opened.add(id);
      }
      await context.close();
    }
    // Twenty-five written guides: chapters (4 + chapter-find), models (4), the profile, the owner change and the leaving
    // of a teacher, the five
    // quiz guides of M3-13 (quiz-view, quiz-create, quiz-edit, quiz-delete, quiz-results) and the four of v1.1
    // (V11-11: dashboard, groups, group-join, chapter-access) and the four of #488 (course-view, course-manage,
    // learning-analytics, my-study).
    expect([...opened].sort()).toHaveLength(25);
    for (const id of ['quiz-view', 'quiz-create', 'quiz-edit', 'quiz-delete', 'quiz-results'])
      expect(opened).toContain(id);
    for (const id of ['dashboard', 'groups', 'group-join', 'chapter-access']) expect(opened).toContain(id);
    for (const id of ['course-view', 'course-manage', 'learning-analytics', 'my-study']) expect(opened).toContain(id);
  },
);

test(
  'M2-14c: the owner change guide is for administrators only: a teacher gets 404 in the UI and from the API',
  { tag: ['@docs', '@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'alice');
    await page.goto('/help');
    await settle(page);
    await expect(cards(page).filter({ hasText: 'Změnit vlastníka' })).toHaveCount(0);
    await page.goto('/help/owner-change');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(catalogText('shell:notFound.title'));
    const alice = await apiAs('alice');
    try {
      expect((await alice.get('/api/docs/guides/owner-change')).status()).toBe(404);
      expect((await alice.get('/api/docs/images/owner-change-pick.webp')).status()).toBe(404);
    } finally {
      await alice.dispose();
    }
  },
);
