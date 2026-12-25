// The models listing (#91, M2-7 Done): the filter state lives in the URL (a link opens the same listing, Back returns
// the previous filter), the teacher's Moje is remembered on the device, the Filtry panel loads its date fields only
// when opened, and LCP of the signed-in listing on the reference network (nfr.md) at p75.
import { expect, test } from '@playwright/test';
import { apiAs, createModelViaApi } from '../lib/api';
import { CARD_HEIGHT, CARD_WIDTHS, card, expectCard } from '../lib/list-cards';
import { deleteModels } from '../lib/quiz-editor-fixture';
import { SEED_MODEL_NAME } from '../lib/seed';
import { useSession } from '../lib/session';
import { texts } from '../lib/texts';
import {
  REFERENCE_NETWORK,
  SAMPLES,
  observeVitals,
  readVitals,
  vitalsProblems,
  type VitalsSample,
} from '../lib/vitals';

const scopeButton = (page: import('@playwright/test').Page, label: string) =>
  page.getByRole('group', { name: texts.models.filters.scope.label }).getByRole('button', { name: label, exact: true });

test(
  'filters in the URL: a link opens the same listing, Back returns the previous filter, Moje is remembered',
  { tag: ['@models', '@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'alice');
    await page.goto(`/models?q=${encodeURIComponent(SEED_MODEL_NAME)}`);
    await expect(page.getByRole('searchbox', { name: texts.models.filters.search })).toHaveValue(SEED_MODEL_NAME);
    await expect(page.getByRole('link', { name: SEED_MODEL_NAME, exact: true })).toBeVisible();

    await scopeButton(page, texts.models.filters.scope.mine).click();
    await expect.poll(() => new URL(page.url()).searchParams.get('scope')).toBe('mine');
    await expect(scopeButton(page, texts.models.filters.scope.mine)).toHaveAttribute('aria-pressed', 'true');
    // The seeded model is alice's: still listed under Moje.
    await expect(page.getByRole('link', { name: SEED_MODEL_NAME, exact: true })).toBeVisible();

    await page.goBack();
    await expect.poll(() => new URL(page.url()).searchParams.get('scope')).toBeNull();
    await expect(scopeButton(page, texts.models.filters.scope.all)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('searchbox', { name: texts.models.filters.search })).toHaveValue(SEED_MODEL_NAME);

    // #57: the last choice is remembered on this device for a listing opened without a scope.
    await scopeButton(page, texts.models.filters.scope.mine).click();
    await page.goto('/models');
    await expect.poll(() => new URL(page.url()).searchParams.get('scope')).toBe('mine');
  },
);

test(
  'the Filtry panel loads its date fields on the first open; a day filter becomes a removable chip',
  { tag: ['@models', '@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'alice');
    await page.goto('/models');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.models.page.title);
    await page.waitForLoadState('networkidle');
    await expect(page.getByLabel(texts.models.filters.updatedFrom)).toHaveCount(0);
    await page.getByRole('button', { name: texts.models.filters.panel }).click();
    const from = page.getByLabel(texts.models.filters.updatedFrom);
    await expect(from).toBeVisible();
    await from.fill('2026-01-01');
    await expect.poll(() => new URL(page.url()).searchParams.get('from')).toBe('2026-01-01');
    const chipLabel = texts.models.filters.chip.from.replace('{date}', '1. 1. 2026');
    const remove = page.getByRole('button', { name: texts.models.filters.remove.replace('{label}', chipLabel) });
    await expect(remove).toBeVisible();
    await remove.click();
    await expect.poll(() => new URL(page.url()).searchParams.get('from')).toBeNull();
  },
);

test(
  'LCP of the signed-in models listing < 2.5 s at p75 on the reference network',
  { tag: ['@models', '@stack', '@perf'] },
  async ({ browser, baseURL }) => {
    test.setTimeout(180_000);
    const samples: VitalsSample[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const context = await browser.newContext({ baseURL, ignoreHTTPSErrors: true, locale: 'cs-CZ' });
      await useSession(context, 'alice');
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
      await page.goto('/models');
      await expect(page.getByRole('link', { name: SEED_MODEL_NAME, exact: true }).first()).toBeVisible({
        timeout: 30_000,
      });
      await page.waitForLoadState('networkidle');
      samples.push(await readVitals(page));
      await context.close();
    }
    console.log(`/models (alice): LCP ${samples.map((s) => Math.round(s.lcp ?? -1)).join(' / ')} ms`);
    expect(vitalsProblems('/models (alice)', samples)).toEqual([]);
  },
);

// #856: each row has the picture of its model, the same card as in the list of chapters (MOD-041).
test.describe('the cards of the models', () => {
  // One worker: the models are uploaded once, under the upload limit of one user.
  test.describe.configure({ mode: 'default' });
  const token = `karty${Date.now().toString(36)}`;
  const names = { pictured: `S obrázkem ${token}`, plain: `Bez obrázku ${token}` };
  const models: string[] = [];
  test.beforeAll(async () => {
    const api = await apiAs('alice');
    try {
      for (const pictured of [true, false])
        models.push(
          await createModelViaApi(api, {
            name: pictured ? names.pictured : names.plain,
            publish: false,
            pictured,
          }),
        );
    } finally {
      await api.dispose();
    }
  });
  test.afterAll(async () => {
    await deleteModels(models);
  });

  for (const colorScheme of ['light', 'dark'] as const)
    for (const width of CARD_WIDTHS)
      test(`${width} px, ${colorScheme}`, { tag: ['@models', '@stack'] }, async ({ page, context }) => {
        await useSession(context, 'alice');
        await page.emulateMedia({ colorScheme });
        await page.setViewportSize({ width, height: CARD_HEIGHT });
        await page.goto(`/models?q=${token}`);
        const badge = texts.models.state.draft;
        await expectCard(card(page, names.pictured), { width, badge, pictured: true });
        await expectCard(card(page, names.plain), { width, badge, pictured: false });
      });
});
