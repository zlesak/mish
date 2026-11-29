// The route with a 3D scene (@mish/3d-viewer + three, #20) on the release: three and the viewer exist once on the page
// (MF-01 at network level, as the prototype checked), the page is accessible, and the list never loads the scene.
// Since M2-7 the models scene is a real model: the one the warm-up seeded (lib/seed.ts), opened as alice on the stack.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { apps, catalogText, recordJs, texts } from '../lib/release';
import { areaHighlights, expectTexturedModel, modelRendered } from '../lib/scene';
import { AREAS } from '../lib/models';
import { readSeed, SEED_MODEL_NAME } from '../lib/seed';
import { SEED_CHAPTER_NAME } from '../lib/seed-chapter';
import { useSession } from '../lib/session';

/** The seeded model's detail path; the warm-up must have seeded it (it runs before every @stack project). */
function seededPath(): string {
  const id = readSeed().model;
  if (!id) throw new Error('no seeded model: run the warm-up project first (it seeds the stack, lib/seed.ts)');
  return `/models/${id}`;
}

/** The listing as alice, filtered to the seeded model, and the link to its detail. */
async function seededLink(page: Page, context: BrowserContext) {
  await useSession(context, 'alice');
  await page.goto(`/models?hledat=${encodeURIComponent(SEED_MODEL_NAME)}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.models.page.title);
  return page.getByRole('link', { name: SEED_MODEL_NAME, exact: true });
}

/** Downloaded script files that contain code of `pkg` (chunk maps of the release); workers excluded. */
function filesWith(requested: readonly string[], pkg: string): string[] {
  return [...new Set(requested)].filter((file) => {
    const app = apps.find((a) => file.startsWith(a.base) && (a.role === 'remote' || !file.startsWith('/remotes/')));
    const info = app?.chunkMap[file.slice(app.base.length)];
    return !!info && !info.worker && info.packages.includes(pkg);
  });
}

test(
  'the list leads to the scene; three, its addons and the viewer are downloaded once',
  { tag: ['@models', '@platform', '@stack'] },
  async ({ page, context }) => {
    const requested = recordJs(page);
    const link = await seededLink(page, context);
    await expect(link).toBeVisible();
    await page.waitForLoadState('networkidle');
    expect(filesWith(requested, 'three'), 'three on the list').toEqual([]);

    await link.click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(SEED_MODEL_NAME);
    await modelRendered(page);
    await page.waitForLoadState('networkidle');
    // Back to the list and into the scene again: nothing of the scene is fetched a second time.
    await page.goBack();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.models.page.title);
    await page.getByRole('link', { name: SEED_MODEL_NAME, exact: true }).click();
    await expect(page.getByRole('application')).toBeVisible();
    await page.waitForLoadState('networkidle');

    expect(filesWith(requested, 'three'), 'three core').toHaveLength(1);
    expect(filesWith(requested, 'three/examples'), 'three addons').toHaveLength(1);
    expect(filesWith(requested, '@mish/3d-viewer'), 'viewer').toHaveLength(1);
    // The addons sit inside the viewer chunk, not next to three or in a remote's own code.
    expect(filesWith(requested, 'three/examples')).toEqual(filesWith(requested, '@mish/3d-viewer'));
    expect(requested.length, 'no script downloaded twice').toBe(new Set(requested).size);
  },
);

test(
  'the scene route has one h1, its own title and no serious or critical axe violation',
  { tag: ['@models', '@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'alice');
    await page.goto(seededPath());
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(SEED_MODEL_NAME);
    await expectTexturedModel(page);
    // First display of a real uploaded model < 5 s (#140, nfr.md): the viewer's mark after the first frame with it,
    // from navigation start (includes the session restore of a signed-in user).
    const rendered = await page.evaluate(
      () => performance.getEntriesByName('mish:model-rendered')[0]?.startTime ?? Number.POSITIVE_INFINITY,
    );
    console.log(`seeded model first displayed after ${Math.round(rendered)} ms`);
    expect(rendered).toBeLessThan(5_000);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page).toHaveTitle(`${SEED_MODEL_NAME} – ${texts.shell.app.name}`);
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
  },
);

test('an unknown model id is the shell 404 page', { tag: ['@models', '@stack'] }, async ({ page, context }) => {
  await useSession(context, 'alice');
  for (const id of ['neznamy', '665f1c2ab4a3e21f9c0d1e7a']) {
    await page.goto(`/models/${id}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.shell.notFound.title);
  }
});

test(
  'MF-01 over both remotes: the scenes of models and chapters share one three and one viewer',
  { tag: ['@models', '@chapters', '@platform', '@stack'] },
  async ({ page, context }) => {
    const requested = recordJs(page);
    const nav = page.getByRole('navigation', { name: texts.shell.nav.label });
    await (await seededLink(page, context)).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(SEED_MODEL_NAME);
    await modelRendered(page);
    // To the other remote's scene within the same page (client-side navigation, the shell stays).
    await nav.getByRole('link', { name: texts.shell.nav.chapters }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.chapters.page.title);
    // The seeded chapter (seed:chapter, M2-8), found with the listing's search; its first subchapter shows the seeded
    // model again, through the chapters remote.
    await page.getByRole('searchbox', { name: texts.chapters.list.filters.search }).fill(SEED_CHAPTER_NAME);
    await page.getByRole('link', { name: SEED_CHAPTER_NAME, exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(SEED_CHAPTER_NAME);
    await modelRendered(page, 2);
    await expectTexturedModel(page);
    await page.waitForLoadState('networkidle');

    const three = filesWith(requested, 'three');
    expect(three, 'three core: one file for both remotes').toHaveLength(1);
    expect(filesWith(requested, '@mish/3d-viewer'), 'viewer: one file for both remotes').toHaveLength(1);
    // Which app's shared chunk serves it is Module Federation's choice (the first provider loaded); a remote that
    // bundles its own copy shows up as a second file (the W14 mutant).
    console.log(`three served once from ${three.join(', ')}`);
    expect(requested.length, 'no script downloaded twice').toBe(new Set(requested).size);
  },
);

test(
  'the scene route in this browser: the textured model with WebGL 2, otherwise the no-WebGL notice',
  { tag: ['@models', '@cross-browser', '@stack'] },
  async ({ page, context, browserName }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await useSession(context, 'alice');
    await page.goto(seededPath());
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(SEED_MODEL_NAME);
    const webgl2 = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
    test.info().annotations.push({ type: 'webgl2', description: `${browserName}: ${webgl2}` });
    // Expected per engine (DEVCR-V5 m4): Chromium (SwiftShader on Linux) and WebKit draw the scene; headless Firefox
    // on a GPU-less Linux runner has no WebGL 2 (not even with webgl.force-enabled), so there the viewer's notice is
    // what a user gets and what is checked. An engine losing WebGL 2 fails here instead of passing on the notice.
    expect(webgl2, `WebGL 2 in ${browserName}`).toBe(browserName !== 'firefox');
    if (webgl2) await expectTexturedModel(page);
    else await expect(page.getByText(catalogText('viewer:fallback.title'))).toBeVisible();
    expect(errors).toEqual([]);
  },
);

// BUG 1 of the real-model validation: on the release, choosing an area set the button state and the status line, but
// the area-highlight worker threw on start (the Module Federation runtime bundled into it) and the viewer showed its
// error instead of the highlight. The viewer's mark appears only once the highlight is drawn on the texture.
test(
  'choosing an area draws its highlight on the release: the mask worker runs without the federation runtime',
  { tag: ['@models', '@stack'] },
  async ({ page, context }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    const workers: string[] = [];
    page.on('worker', (worker) => workers.push(new URL(worker.url()).pathname));
    await useSession(context, 'alice');
    await page.goto(seededPath());
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(SEED_MODEL_NAME);
    await expectTexturedModel(page);
    expect(await areaHighlights(page)).toBe(0);

    const area = AREAS[0];
    const button = page.getByRole('group', { name: texts.viewer.areas.label }).getByRole('button', { name: area });
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(() => areaHighlights(page), { message: 'the viewer drew no area highlight', timeout: 15_000 })
      .toBe(1);
    await expect(page.getByText(catalogText('viewer:error.title'))).toHaveCount(0);
    // The worker is the isolated script of the release (pluginIsolatedWorkers), not a federated chunk.
    expect(workers).toEqual([
      expect.stringMatching(/^\/remotes\/\w+\/static\/js\/worker\/textureMask\.worker\.\w+\.js$/),
    ]);
    expect(errors).toEqual([]);
  },
);
