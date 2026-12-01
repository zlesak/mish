// The chapters listing (M2-8: #25, #91, #57; boards KVypis, Filtry) on the compose stack: what a student and a teacher
// see, filters in the URL (a link opens the same listing, Back returns the previous filter), the listing's own shared
// JS. The published chapter is the seeded one (`seed:chapter`); the draft is the spec's own (lib/chapters.ts). M2-14
// (old search-listing): the search text is trimmed and the sort is by name unless another is chosen.
import { expect, test, type Page } from '@playwright/test';
import { unexpectedListingUiEntries } from '@mish/mf-config/checks';
import { apiAs, createChapterViaApi } from '../lib/api';
import { disposeReading, readingFixture, type ReadingFixture } from '../lib/chapters';
import { deleteChapters } from '../lib/editor';
import { readSeed } from '../lib/seed';
import { recordJs, uiEntriesIn } from '../lib/release';
import { settle } from '../lib/routes';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';

let reading: ReadingFixture;
test.beforeAll(async () => {
  reading = await readingFixture();
});
test.afterAll(async () => {
  await disposeReading(reading);
});

const rows = (page: Page) => page.getByRole('listitem').filter({ has: page.getByRole('heading', { level: 2 }) });

async function listing(page: Page, query = '') {
  await page.goto(`/chapters${query}`);
  await settle(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(catalogText('chapters:page.title'));
}

test(
  'a student sees the published chapter and not the draft, without state badges; the row leads to the reader',
  { tag: ['@chapters', '@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'bart');
    // The draft exists (alice's), but a student's listing never has it (D7).
    await listing(page, `?hledat=${encodeURIComponent(reading.draft.name)}`);
    await expect(
      page.getByRole('heading', { level: 2, name: catalogText('chapters:list.noMatch.title') }),
    ).toBeVisible();
    await listing(page, `?hledat=${encodeURIComponent(reading.published.name)}`);
    await expect(rows(page)).toHaveCount(1);
    await expect(page.getByText(catalogText('chapters:list.state.published'))).toHaveCount(0);
    await rows(page).getByRole('link', { name: reading.published.name, exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(reading.published.name);
    // The reader may add `?podkapitola=` (it resumes on the last subchapter this user read, CH-031).
    await expect(page).toHaveURL(new RegExp(`/chapters/${reading.published.id}(\\?podkapitola=[^/]*)?$`));
  },
);

test(
  'a teacher sees drafts too (R35) with their state; Moje koncepty and the search are in the URL, Back returns',
  { tag: ['@chapters', '@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'alice');
    await listing(page, `?hledat=${encodeURIComponent(reading.draft.name)}`);
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page)).toContainText(catalogText('chapters:list.state.draft'));
    await listing(page, `?hledat=${encodeURIComponent(reading.published.name)}`);
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page)).toContainText(catalogText('chapters:list.state.published'));
    // Moje koncepty: alice's drafts only, so the published seeded chapter goes away.
    await page
      .getByRole('button', { name: catalogText('chapters:list.filters.scope.mineDrafts'), exact: true })
      .click();
    await expect(page).toHaveURL(/rozsah=mine-drafts/);
    await expect(rows(page)).toHaveCount(0);
    // Back returns the previous filter (within the page: the listing stays mounted).
    await page.goBack();
    await expect(page).not.toHaveURL(/rozsah=mine-drafts/);
    await expect(rows(page)).toHaveCount(1);
  },
);

test(
  'a shared link with filters opens the same listing',
  { tag: ['@chapters', '@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'alice');
    await listing(page, `?hledat=${encodeURIComponent(reading.draft.name)}&rozsah=mine-drafts`);
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).getByRole('link', { name: reading.draft.name })).toBeVisible();
    await expect(
      page.getByRole('button', { name: catalogText('chapters:list.filters.scope.mineDrafts'), exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
  },
);

test(
  'the signed-in listing downloads only the listing @mish/ui entries on first load (no date-field, no text-field)',
  { tag: ['@chapters', '@stack', '@platform'] },
  async ({ page, context }) => {
    await useSession(context, 'alice');
    const requested = recordJs(page);
    await listing(page);
    await expect(rows(page).first()).toBeVisible();
    expect(unexpectedListingUiEntries(uiEntriesIn(requested))).toEqual([]);
  },
);

// Old system search-listing SRC-013 (the query is trimmed), SRC-016 (by name, ascending, by default), SRC-018 (another
// sort can be chosen; dates newest first, filters.ts) on the real listing: two drafts of alice's sharing a token.
test(
  'the search text is trimmed; the listing is by name unless "Nejnovější" is chosen (SRC-013, SRC-016, SRC-018)',
  { tag: ['@chapters', '@stack'] },
  async ({ page, context }) => {
    const token = `razeni${Date.now().toString(36)}`;
    const api = await apiAs('alice');
    const created: string[] = [];
    try {
      const modelId = readSeed().model!;
      // Created A first, then B: by name A is first, newest first (created or updated) B is.
      for (const name of [`A ${token}`, `B ${token}`])
        created.push((await createChapterViaApi(api, { name, modelId })).id);
      await useSession(context, 'alice');
      const names = async () =>
        (await rows(page).getByRole('heading', { level: 2 }).allTextContents()).map((n) => n.trim());
      await listing(page, `?hledat=${encodeURIComponent(`   ${token}  `)}`);
      await expect(rows(page)).toHaveCount(2);
      expect(await names()).toEqual([`A ${token}`, `B ${token}`]);
      for (const razeni of ['created', 'updated']) {
        await listing(page, `?hledat=${encodeURIComponent(token)}&razeni=${razeni}`);
        await expect(rows(page)).toHaveCount(2);
        expect(await names(), razeni).toEqual([`B ${token}`, `A ${token}`]);
      }
    } finally {
      await api.dispose();
      await deleteChapters(created);
    }
  },
);
