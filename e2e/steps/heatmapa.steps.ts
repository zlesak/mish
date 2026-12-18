// Steps of features/heatmapa.feature (PV-9, #326; ADR 0009 R90; AN-066…AN-069). Each scenario makes its own published
// model as alice through the API (fixtures/models: the areas texture "Oblasti" is three horizontal bands, red "Severní
// pól" on top, green "Rovník", blue "Jižní pól"), so nobody has clicked on it before; the fixture deletes it at the end.
// Texts by "<namespace>:<key>" of the cs catalogs (lib/texts.ts).
import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { contrastRatio } from '@mish/tokens/wcag';
import { apiAs, createModelViaApi } from '../lib/api';
import type { TestUser } from '../lib/keycloak';
import { deleteModels } from '../lib/quiz-editor-fixture';
import { settle } from '../lib/routes';
import { seedAreaSelections } from '../lib/seed-analytics';
import { switchColorScheme } from '../lib/color-scheme';
import { backdateAreaPicks } from '../lib/stack-db';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';
import { test as base } from './prihlaseni.steps';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const t = (ref: string) => catalogText(ref);

interface HeatmapModel {
  modelId: string;
  textureId: string;
}

const test = base.extend<{ heatmapModel: { data?: HeatmapModel } }>({
  heatmapModel: [
    // eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies by destructuring
    async ({}, use) => {
      const state: { data?: HeatmapModel } = {};
      await use(state);
      if (state.data) await deleteModels([state.data.modelId]);
    },
    { scope: 'test' },
  ],
});
export { test };

const { Given, When, Then } = createBdd(test);

const section = (page: Page): Locator =>
  page.locator('section', { has: page.getByRole('heading', { level: 2, name: t('analytics:heatmap.title') }) });
const heatmapPath = (data: HeatmapModel) =>
  `/api/analytics/models/${data.modelId}/selection-heatmap?textureId=${data.textureId}`;

Given('učitelka {string} má nový publikovaný model s texturou oblastí', async ({ heatmapModel }, user: TestUser) => {
  const api = await apiAs(user);
  try {
    const modelId = await createModelViaApi(api, { name: `Heatmapa ${Date.now()} (e2e)`, publish: true });
    heatmapModel.data = { modelId, textureId: '' };
    const model = (await (await api.get(`/api/models/${modelId}`)).json()) as {
      otherTextures?: { id?: string; name?: string }[];
    };
    const texture = model.otherTextures?.find((x) => x.name === 'Oblasti');
    if (!texture?.id) throw new Error('the new model has no areas texture "Oblasti"');
    heatmapModel.data.textureId = texture.id;
  } finally {
    await api.dispose();
  }
});

Given(
  'na texturu oblastí dnes kliklo 5 syntetických studentů v bodě 0,3 × 0,7 a 4 jiní v bodě 0,5 × 0,5',
  async ({ heatmapModel }) => {
    const data = heatmapModel.data!;
    // Synthetic students 21–25 and 26–29 (k6-student-021…, perf/k6/create-users.sh); one click each.
    await seedAreaSelections(data, [
      { uv: [0.3, 0.7], students: 5, from: 20 },
      { uv: [0.5, 0.5], students: 4, from: 25 },
    ]);
    // Stored synchronously by the ingest, but today: the daily cut-off (midnight Europe/Prague) leaves them out until
    // tomorrow, so the owner's API shows nothing yet – not even the count (PV-9 round 3, DEVCR-PV-9 MAJOR-1).
    const api = await apiAs('alice');
    try {
      const body = (await (await api.get(heatmapPath(data))).json()) as Record<string, unknown>;
      expect(body).toMatchObject({ learnerCount: null, cells: [] });
    } finally {
      await api.dispose();
    }
  },
);

When('ty výběry přejdou denní uzávěrkou', async ({ heatmapModel }) => {
  const data = heatmapModel.data!;
  // Stands in for tomorrow: the picks of this fresh model are moved two days back in the stack's database.
  expect(backdateAreaPicks(data.modelId)).toBe(9);
  const api = await apiAs('alice');
  try {
    const body = (await (await api.get(heatmapPath(data))).json()) as {
      learnerCount: string | null;
      cells: { x: number; y: number; learners: string }[];
    };
    // Bands, never exact numbers: 9 learners on the texture and 5 in the cell are both 5-9; the cell of 4 is absent.
    expect(body.learnerCount).toBe('5-9');
    expect(body.cells).toEqual([{ x: 9, y: 22, learners: '5-9', areaId: null }]);
  } finally {
    await api.dispose();
  }
});

When('uživatel {string} otevře detail nového modelu', async ({ page, context, heatmapModel }, user: TestUser) => {
  await useSession(context, user);
  await page.goto(`/models/${heatmapModel.data!.modelId}`);
  await settle(page);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});

When('zapne „Zobrazit výběry studentů“', async ({ page }) => {
  const toggle = section(page).getByRole('button', { name: t('analytics:heatmap.show') });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
});

Then('heatmapa hlásí, že je zatím málo dat, bez počtu a bez tabulky', async ({ page }) => {
  const heatmap = section(page);
  await expect(heatmap.getByText(t('analytics:heatmap.insufficient.title'))).toBeVisible();
  await expect(heatmap.getByRole('table')).toHaveCount(0);
  await expect(heatmap.locator('svg[data-heatmap-layer]')).toHaveCount(0);
});

Then(
  'heatmapa ukazuje {string} studentů a jedinou buňku {string} s oblastí {string} a {string} studenty',
  async ({ page }, learners: string, position: string, area: string, inCell: string) => {
    const heatmap = section(page);
    await expect(heatmap.getByText(t('analytics:heatmap.learners').replace('{band}', learners))).toBeVisible();
    const table = heatmap.getByRole('table', { name: t('analytics:heatmap.caption') });
    await expect(table).toBeVisible();
    const rows = table.locator('tbody tr');
    await expect(rows).toHaveCount(1);
    await expect(rows.first().locator('th')).toHaveText(position);
    // The area comes from the mask in the browser (the server leaves areaId null).
    await expect(rows.first().locator('td').first()).toHaveText(area, { timeout: 15_000 });
    await expect(rows.first().locator('td').last()).toHaveText(inCell);
  },
);

Then('mapa má nad obrázkem textury stejnou buňku jako tabulka', async ({ page }) => {
  const heatmap = section(page);
  const picture = heatmap.locator('img');
  await expect(picture).toBeVisible();
  // The picture really loaded (a blob: URL of downloadModelFile with the token).
  expect(await picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  const rects = heatmap.locator('svg[data-heatmap-layer] rect[data-cell]');
  await expect(rects).toHaveCount(1);
  await expect(rects.first()).toHaveAttribute('data-cell', '9,22');
  await expect(rects.first()).toHaveAttribute('data-learners', '5–9');
  // Drawn 31 − y cells from the top: where the viewer reads v = 0.7 on the picture (the red band, "Severní pól").
  await expect(rects.first()).toHaveAttribute('y', '9');
  // #387 (WCAG 1.4.11): on the red band the fill alone blended in. The cell's dark edge and the light line over it
  // resolve to the heat-edge / heat-halo tokens in the real tokens.css (computed style) …
  const halo = heatmap.locator('svg[data-heatmap-layer] rect[data-halo="9,22"]');
  await expect(halo).toHaveCount(1);
  const stroke = (rect: Locator) =>
    rect.evaluate((el) => {
      const [r, g, b] = getComputedStyle(el).stroke.match(/\d+/g)!.map(Number);
      return `#${[r, g, b].map((c) => c!.toString(16).padStart(2, '0')).join('')}`;
    });
  const [edge, line] = [await stroke(rects.first()), await stroke(halo)];
  expect(Math.max(contrastRatio(edge, '#ff0000'), contrastRatio(line, '#ff0000'))).toBeGreaterThanOrEqual(3);
  expect(contrastRatio(edge, line)).toBeGreaterThanOrEqual(3);
  // … and the screen shows them: one row of screenshot pixels through the cell's middle, from two cells left of it to
  // two right. Anti-aliased lines (DEVCR-387 MAJOR-1) blurred into colours under 3:1 at 1x; crisp edges keep the
  // tokens, so the first pixel visibly unlike the texture stands out from it at 3:1.
  const box = (await heatmap.locator('svg[data-heatmap-layer]').boundingBox())!;
  const unit = box.width / 32;
  const shot = await page.screenshot({
    clip: {
      x: Math.round(box.x + 7 * unit),
      y: Math.round(box.y + 9.5 * unit),
      width: Math.round(5 * unit),
      height: 1,
    },
  });
  const row = await page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [bitmap.width, bitmap.height];
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    const data = ctx.getImageData(0, 0, bitmap.width, 1).data;
    return Array.from(
      { length: bitmap.width },
      (_, i) => `#${[0, 1, 2].map((c) => data[i * 4 + c]!.toString(16).padStart(2, '0')).join('')}`,
    );
  }, shot.toString('base64'));
  const texture = row[0]!;
  expect(contrastRatio(texture, '#ff0000'), `texture ${texture}`).toBeLessThan(1.1);
  // The texture is a JPEG: its red band holds near-equal pixels (#fe0000, #fe0100 …), so the border is the first
  // pixel visibly different from the texture, not merely unequal (DEVCR-387 round 2 MAJOR-2).
  const border = row.find((px) => contrastRatio(px, texture) >= 1.2);
  expect(border, row.join(' ')).toBeDefined();
  expect(contrastRatio(texture, border!), `${texture} → ${border} in ${row.join(' ')}`).toBeGreaterThanOrEqual(3);
  expect(row, row.join(' ')).toEqual(expect.arrayContaining([edge, line]));
});

Then('sekce heatmapy nemá vážné nálezy axe ve světlém ani tmavém režimu', async ({ page }) => {
  // Reduced motion makes the theme's colour transitions instant, so axe never reads the section mid-transition (V11-11).
  for (const scheme of ['light', 'dark'] as const) {
    await switchColorScheme(page, scheme, { reducedMotion: 'reduce' });
    const axe = await new AxeBuilder({ page })
      .include('section[aria-labelledby="selection-heatmap-title"]')
      .withTags(AXE_TAGS)
      .analyze();
    expect(
      axe.violations
        .filter((v) => v.impact === 'serious' || v.impact === 'critical')
        .map((v) => `${scheme} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
    ).toEqual([]);
  }
  await switchColorScheme(page, 'light');
});

Then(
  'heatmapu nového modelu přes API vidí {string} a {string}, ale {string} a student {string} dostanou 403',
  async ({ heatmapModel }, owner: TestUser, admin: TestUser, foreign: TestUser, student: TestUser) => {
    const path = heatmapPath(heatmapModel.data!);
    const statuses: number[] = [];
    for (const user of [owner, admin, foreign, student]) {
      const api = await apiAs(user);
      try {
        statuses.push((await api.get(path)).status());
      } finally {
        await api.dispose();
      }
    }
    expect(statuses).toEqual([200, 200, 403, 403]);
    // Nobody clicked: not even the count (R91), no cell (AN-067).
    const api = await apiAs(owner);
    try {
      const body = (await (await api.get(path)).json()) as Record<string, unknown>;
      expect(body).toMatchObject({ learnerCount: null, cells: [], grid: 32 });
      // Only the last day counted, a date; nothing finer about time.
      expect(body['lastDay']).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    } finally {
      await api.dispose();
    }
  },
);

Then('kontext kvízu API odmítne jako plánovaný', async ({ heatmapModel }) => {
  const api = await apiAs('alice');
  try {
    const res = await api.get(`${heatmapPath(heatmapModel.data!)}&context=quiz&quizId=qz-e2e`);
    expect(res.status()).toBe(400);
    expect(await res.json()).toMatchObject({
      code: 'REQUEST_INVALID',
      errors: expect.arrayContaining([{ parameter: 'context', code: 'PLANNED' }]),
    });
  } finally {
    await api.dispose();
  }
});

Then('detail modelu nemá sekci heatmapy', async ({ page }) => {
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: t('analytics:heatmap.title') })).toHaveCount(0);
});
