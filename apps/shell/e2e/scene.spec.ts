// The route with a 3D scene (@mish/3d-viewer + three, #20) on the release: three and the viewer exist once on the page
// (MF-01 at network level, as the prototype checked), the page is accessible, and the list never loads the scene.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { apps, recordJs, texts } from './release';

const MODEL_RENDERED = 'mish:model-rendered';
const modelRendered = (page: Page) =>
  page.waitForFunction((mark) => performance.getEntriesByName(mark).length > 0, MODEL_RENDERED, { timeout: 30_000 });

/** Downloaded script files that contain code of `pkg` (chunk maps of the release); workers excluded. */
function filesWith(requested: readonly string[], pkg: string): string[] {
  return [...new Set(requested)].filter((file) => {
    const app = apps.find((a) => file.startsWith(a.base) && (a.role === 'remote' || !file.startsWith('/remotes/')));
    const info = app?.chunkMap[file.slice(app.base.length)];
    return !!info && !info.worker && info.packages.includes(pkg);
  });
}

test('the list leads to the scene; three, its addons and the viewer are downloaded once', async ({ page }) => {
  const requested = recordJs(page);
  await page.goto('/models');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.models.page.title);
  await page.waitForLoadState('networkidle');
  expect(filesWith(requested, 'three'), 'three on the list').toEqual([]);

  await page.getByRole('link', { name: texts.models.sample.open }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.models.sample.name);
  await modelRendered(page);
  await page.waitForLoadState('networkidle');
  // Back to the list and into the scene again: nothing of the scene is fetched a second time.
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.models.page.title);
  await page.getByRole('link', { name: texts.models.sample.open }).click();
  await expect(page.getByRole('application')).toBeVisible();
  await page.waitForLoadState('networkidle');

  expect(filesWith(requested, 'three'), 'three core').toHaveLength(1);
  expect(filesWith(requested, 'three/examples'), 'three addons').toHaveLength(1);
  expect(filesWith(requested, '@mish/3d-viewer'), 'viewer').toHaveLength(1);
  // The addons sit inside the viewer chunk, not next to three or in a remote's own code.
  expect(filesWith(requested, 'three/examples')).toEqual(filesWith(requested, '@mish/3d-viewer'));
  expect(requested.length, 'no script downloaded twice').toBe(new Set(requested).size);
});

test('the scene route has one h1, its own title and no serious or critical axe violation', async ({ page }) => {
  await page.goto('/models/ukazka');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.models.sample.name);
  await modelRendered(page);
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page).toHaveTitle(`${texts.models.sample.name} – ${texts.shell.app.name}`);
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
});

test('an unknown model id is the shell 404 page', async ({ page }) => {
  await page.goto('/models/neznamy');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.shell.notFound.title);
});
