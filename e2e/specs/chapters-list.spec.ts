// The chapters listing (M2-8: #25, #91, #57; boards KVypis, Filtry) on the compose stack: what a student and a teacher
// see, filters in the URL (a link opens the same listing, Back returns the previous filter), the listing's own shared
// JS. The published chapter is the seeded one (`seed:chapter`); the draft is the spec's own (lib/chapters.ts). M2-14
// (old search-listing): the search text is trimmed and the sort is by name unless another is chosen.
import { expect, test, type Page } from '@playwright/test';
import { unexpectedListingUiEntries } from '@mish/mf-config/checks';
import { apiAs, createChapterViaApi, createModelViaApi } from '../lib/api';
import { disposeReading, readingFixture, type ReadingFixture } from '../lib/chapters';
import { deleteChapters } from '../lib/editor';
import { readSeed } from '../lib/seed';
import { CARD_HEIGHT, CARD_WIDTHS, card, expectCard } from '../lib/list-cards';
import { deleteModels } from '../lib/quiz-editor-fixture';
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
    await listing(page, `?q=${encodeURIComponent(reading.draft.name)}`);
    await expect(
      page.getByRole('heading', { level: 2, name: catalogText('chapters:list.noMatch.title') }),
    ).toBeVisible();
    await listing(page, `?q=${encodeURIComponent(reading.published.name)}`);
    await expect(rows(page)).toHaveCount(1);
    await expect(page.getByText(catalogText('chapters:list.state.published'))).toHaveCount(0);
    await rows(page).getByRole('link', { name: reading.published.name, exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(reading.published.name);
    // The searched word goes with the reader (#1058); it may add `subchapter=` (it resumes where this user read, CH-031).
    await expect(page).toHaveURL(new RegExp(`/chapters/${reading.published.id}\\?(.*&)?q=`));
  },
);

test(
  'a teacher sees drafts too (R35) with their state; Moje koncepty and the search are in the URL, Back returns',
  { tag: ['@chapters', '@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'alice');
    await listing(page, `?q=${encodeURIComponent(reading.draft.name)}`);
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page)).toContainText(catalogText('chapters:list.state.draft'));
    await listing(page, `?q=${encodeURIComponent(reading.published.name)}`);
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page)).toContainText(catalogText('chapters:list.state.published'));
    // Moje koncepty: alice's drafts only, so the published seeded chapter goes away.
    await page
      .getByRole('button', { name: catalogText('chapters:list.filters.scope.mineDrafts'), exact: true })
      .click();
    await expect(page).toHaveURL(/scope=mine-drafts/);
    await expect(rows(page)).toHaveCount(0);
    // Back returns the previous filter (within the page: the listing stays mounted).
    await page.goBack();
    await expect(page).not.toHaveURL(/scope=mine-drafts/);
    await expect(rows(page)).toHaveCount(1);
  },
);

test(
  'a shared link with filters opens the same listing',
  { tag: ['@chapters', '@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'alice');
    await listing(page, `?q=${encodeURIComponent(reading.draft.name)}&scope=mine-drafts`);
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
      await listing(page, `?q=${encodeURIComponent(`   ${token}  `)}`);
      await expect(rows(page)).toHaveCount(2);
      expect(await names()).toEqual([`A ${token}`, `B ${token}`]);
      for (const order of ['created', 'updated']) {
        await listing(page, `?q=${encodeURIComponent(token)}&sort=${order}`);
        await expect(rows(page)).toHaveCount(2);
        expect(await names(), order).toEqual([`B ${token}`, `A ${token}`]);
      }
      // zlesak/mish#391: a ?q= over the API's 200 characters is cut before it is sent (no 400, no retries) and the
      // page says the search uses only its beginning.
      const sent: string[] = [];
      page.on('request', (request) => {
        const url = new URL(request.url());
        if (url.pathname === '/api/chapters') sent.push(url.searchParams.get('searchText') ?? '');
      });
      const answer = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/chapters');
      await listing(page, `?q=${encodeURIComponent(`${token} ${'slovo '.repeat(40)}`)}`);
      expect((await answer).status()).toBe(200);
      await expect(
        page.getByText(catalogText('common:searchNotice.shortened').replace('{max, number}', '200')),
      ).toBeVisible();
      await expect(page.getByText(catalogText('chapters:list.error'))).toHaveCount(0);
      expect(sent.length).toBeGreaterThan(0);
      for (const text of sent) expect(text.length).toBeLessThanOrEqual(200);
    } finally {
      await api.dispose();
      await deleteChapters(created);
    }
  },
);

// #856: the card on a phone and on a wide screen, with and without a picture of the main model (CH-055).
test.describe('the cards of the chapters', () => {
  // One worker: the models are uploaded once, under the upload limit of one user.
  test.describe.configure({ mode: 'default' });
  const token = `karty${Date.now().toString(36)}`;
  const names = { pictured: `S obrázkem ${token}`, plain: `Bez obrázku ${token}` };
  const chapters: string[] = [];
  const models: string[] = [];
  test.beforeAll(async () => {
    const api = await apiAs('alice');
    try {
      for (const pictured of [true, false]) {
        const name = pictured ? names.pictured : names.plain;
        const modelId = await createModelViaApi(api, { name: `Model ${name}`, publish: false, pictured });
        models.push(modelId);
        chapters.push((await createChapterViaApi(api, { name, modelId })).id);
      }
    } finally {
      await api.dispose();
    }
  });
  test.afterAll(async () => {
    await deleteChapters(chapters);
    await deleteModels(models);
  });

  for (const colorScheme of ['light', 'dark'] as const)
    for (const width of CARD_WIDTHS)
      test(`${width} px, ${colorScheme}`, { tag: ['@chapters', '@stack'] }, async ({ page, context }) => {
        await useSession(context, 'alice');
        await page.emulateMedia({ colorScheme });
        await page.setViewportSize({ width, height: CARD_HEIGHT });
        await listing(page, `?q=${token}`);
        await expect(rows(page)).toHaveCount(2);
        const badge = catalogText('chapters:list.state.draft');
        await expectCard(card(page, names.pictured), { width, badge, pictured: true });
        await expectCard(card(page, names.plain), { width, badge, pictured: false });
      });
});
