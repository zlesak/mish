// The quiz editor (M3-8: #90; board KvizEditor) on the compose stack, the parts the Czech feature
// (features/kvizy-tvorba.feature) does not cover: the first-load budgets of its route (nfr.md: shared JS ≤ 270 kB; with
// the viewer ≤ 600 kB; the viewer and three only when the author asks for the model), no scripts after the network went
// idle, the two views of the editor with the outline beside them, and axe on the editor with every card shown and with
// the outline's panel closed and open (light and dark).
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { checkRouteBudget } from '@mish/mf-config/checks';
import { lateScripts } from '../lib/late-scripts';
import { apiAs } from '../lib/api';
import { seededModels } from '../lib/editor';
import { acceptLeaveQuestion, draftKeys } from '../lib/local-draft';
import { measure, recordJs } from '../lib/release';
import { settle } from '../lib/routes';
import {
  card,
  nameField,
  openBasics,
  openQuestion,
  openQuizEditor,
  outline,
  showScene,
  startsWith,
  t,
} from '../lib/quiz-editor';
import { createOwnQuiz, deleteQuizzes, quizName, readStoredQuiz, type OwnQuiz } from '../lib/quiz-editor-fixture';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const SETTLE_MS = 3000;
/** performance mark of @mish/3d-viewer after the first frame with the model (MODEL_RENDERED_MARK). */
const MODEL_RENDERED = 'mish:model-rendered';

/**
 * The viewer's texture-mask worker (an isolated worker asset: not in any chunk map, its own realm) runs at once when a
 * question's area is already chosen; it is not a row of the budgets, so it is left out of the measurement.
 */
const withoutWorkers = (requested: readonly string[]) =>
  requested.filter((file) => !file.includes('/static/js/worker/'));

let own: OwnQuiz;
test.beforeAll(async () => {
  const api = await apiAs('alice');
  try {
    const models = await seededModels(api);
    own = await createOwnQuiz(quizName('Editor spec'), { modelId: models.main, textureId: models.areasTextureId });
  } finally {
    await api.dispose();
  }
});
test.afterAll(async () => {
  if (own) await deleteQuizzes([own.id]);
});
test.beforeEach(async ({ context }) => {
  await useSession(context, 'alice');
});

function save(name: string, result: unknown, files: unknown): void {
  const dir = path.resolve(import.meta.dirname, '../test-results/route-budgets');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ ...(result as object), files }, null, 2));
}

test(
  'the new quiz route stays within the nfr.md budgets and loads no viewer',
  { tag: ['@platform', '@stack'] },
  async ({ page }) => {
    const requested = recordJs(page);
    await page.goto('/quizzes/new');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(t.create.title);
    await expect(page.getByRole('textbox', { name: startsWith(t.basics.name) })).toBeVisible({ timeout: 30_000 });
    await page.waitForLoadState('networkidle');
    const idle = requested.length;
    await page.waitForTimeout(SETTLE_MS);
    const files = measure(withoutWorkers(requested));
    const result = checkRouteBudget('/quizzes/new', files);
    save('quizzes_new', result, files);
    console.log(
      `quizzes_new: total ${(result.totals.total / 1000).toFixed(1)} kB = shell ${(result.totals.shell / 1000).toFixed(1)} + shared ${(result.totals.shared / 1000).toFixed(1)} + remoteEntry ${(result.totals.remoteEntry / 1000).toFixed(1)} + remote ${(result.totals.remote / 1000).toFixed(1)} + scene ${(result.totals.scene / 1000).toFixed(1)}`,
    );
    expect.soft(lateScripts(requested, idle), 'scripts requested after the network went idle').toEqual([]);
    expect.soft(result.totals.scene, 'the viewer is downloaded only when the model is asked for').toBe(0);
    expect.soft(result.violations).toEqual([]);
  },
);

test(
  'the edit route with a model on screen stays within the scene budgets',
  { tag: ['@platform', '@stack'] },
  async ({ page }) => {
    const requested = recordJs(page);
    await openQuizEditor(page, `/quizzes/${own.id}/edit`, t.edit.title);
    await openQuestion(page, 2);
    await showScene(page);
    await page.waitForFunction((mark) => performance.getEntriesByName(mark).length > 0, MODEL_RENDERED, {
      timeout: 60_000,
    });
    await page.waitForLoadState('networkidle');
    const idle = requested.length;
    await page.waitForTimeout(SETTLE_MS);
    const files = measure(withoutWorkers(requested));
    const result = checkRouteBudget(`/quizzes/${own.id}/edit`, files);
    save('quizzes_edit', result, files);
    console.log(
      `quizzes_edit: total ${(result.totals.total / 1000).toFixed(1)} kB = shell ${(result.totals.shell / 1000).toFixed(1)} + shared ${(result.totals.shared / 1000).toFixed(1)} + remoteEntry ${(result.totals.remoteEntry / 1000).toFixed(1)} + remote ${(result.totals.remote / 1000).toFixed(1)} + scene ${(result.totals.scene / 1000).toFixed(1)}`,
    );
    expect.soft(lateScripts(requested, idle), 'scripts requested after the network went idle').toEqual([]);
    expect.soft(result.totals.scene, 'the viewer is part of this route').toBeGreaterThan(0);
    expect.soft(result.violations).toEqual([]);
  },
);

async function expectNoViolation(page: Page): Promise<void> {
  await settle(page);
  // The outline's panel fades in: its colours are read once it has.
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
}

for (const scheme of ['light', 'dark'] as const) {
  test(
    `axe finds no violation in the editor with every card shown (${scheme})`,
    { tag: '@stack' },
    async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await openQuizEditor(page, `/quizzes/${own.id}/edit`, t.edit.title);
      await expectNoViolation(page);
      await page.getByRole('button', { name: t.outline.whole, exact: true }).click();
      for (const n of [1, 2]) await expect(card(page, n)).toBeVisible();
      await expectNoViolation(page);
    },
  );

  test(
    `axe finds no violation with the outline's panel closed and open (${scheme})`,
    { tag: '@stack' },
    async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: scheme });
      await openQuizEditor(page, `/quizzes/${own.id}/edit`, t.edit.title);
      await expectNoViolation(page);
      await page.locator('[data-outline-toggle]').click();
      await expect(outline(page)).toBeVisible();
      await expectNoViolation(page);
    },
  );
}

test(
  'one question at a time or the whole quiz: the choice survives a reload, typing survives switching (QZ-052)',
  { tag: ['@quizzes', '@stack'] },
  async ({ page }) => {
    acceptLeaveQuestion(page);
    await openQuizEditor(page, `/quizzes/${own.id}/edit`, t.edit.title);
    await expect(card(page, 1)).toHaveCount(0);
    await openQuestion(page, 1);
    await expect(nameField(page)).toHaveCount(0);
    const text = card(page, 1).getByRole('textbox', { name: t.card.text });
    const changed = `${await text.inputValue()} Přepnuto.`;
    await text.fill(changed);
    await openQuestion(page, 2);
    await expect(card(page, 1)).toHaveCount(0);
    await openBasics(page);
    await openQuestion(page, 1);
    await expect(text).toHaveValue(changed);
    await page.getByRole('button', { name: t.outline.whole, exact: true }).click();
    for (const n of [1, 2]) await expect(card(page, n)).toBeVisible();
    await expect(nameField(page)).toBeVisible();
    await page.reload();
    await settle(page);
    for (const n of [1, 2]) await expect(card(page, n)).toBeVisible({ timeout: 30_000 });
  },
);

test(
  'a changed quiz survives a reload: the local draft is offered and restored (R57, NAV-007)',
  { tag: '@stack' },
  async ({ page }) => {
    acceptLeaveQuestion(page);
    await openQuizEditor(page, `/quizzes/${own.id}/edit`, t.edit.title);
    const changed = `${await nameField(page).inputValue()} rozepsáno`;
    await nameField(page).fill(changed);
    await expect.poll(() => draftKeys(page), { timeout: 20_000 }).toEqual([expect.stringMatching(/^[^:]+:quiz:/)]);
    await page.reload();
    await settle(page);
    const offer = page.getByRole('button', { name: t.localDraft.restore });
    await expect(offer).toBeVisible({ timeout: 30_000 });
    await offer.click();
    await expect(nameField(page)).toHaveValue(changed);
    await page.getByRole('button', { name: t.bar.saveDraft, exact: true }).click();
    await expect(page.getByText(t.toast.saved, { exact: true })).toBeVisible();
    await expect.poll(() => draftKeys(page)).toEqual([]);
  },
);

test(
  'a save in one window keeps the text typed in another, which is offered there after a reload (NAV-007, #1080)',
  { tag: '@stack' },
  async ({ page, context }) => {
    const other = await context.newPage();
    acceptLeaveQuestion(other);
    await openQuizEditor(page, `/quizzes/${own.id}/edit`, t.edit.title);
    await openQuizEditor(other, `/quizzes/${own.id}/edit`, t.edit.title);
    const stored = await nameField(page).inputValue();
    const theirs = `${stored} druhé okno`;
    await nameField(other).fill(theirs);
    await expect.poll(() => draftKeys(other), { timeout: 20_000 }).toHaveLength(1);
    await nameField(page).fill(`${stored} první okno`);
    await expect.poll(() => draftKeys(page), { timeout: 20_000 }).toHaveLength(2);
    await page.getByRole('button', { name: t.bar.saveDraft, exact: true }).click();
    await expect(page.getByText(t.toast.saved, { exact: true })).toBeVisible();
    await expect.poll(() => draftKeys(page)).toHaveLength(1);
    await other.reload();
    await settle(other);
    await expect(other.getByText(t.localDraft.outdated)).toBeVisible({ timeout: 30_000 });
    await other.getByRole('button', { name: t.localDraft.restore }).click();
    await expect(nameField(other)).toHaveValue(theirs);
  },
);

test(
  'leaving with changes offers Uložit koncept, which saves and goes on (NAV-006)',
  { tag: '@stack' },
  async ({ page }) => {
    await openQuizEditor(page, `/quizzes/${own.id}/edit`, t.edit.title);
    const changed = `${await nameField(page).inputValue()} koncept`;
    await nameField(page).fill(changed);
    await page.getByRole('button', { name: t.bar.cancel, exact: true }).click();
    const dialog = page.getByRole('alertdialog', { name: t.leave.title });
    await expect(dialog.getByRole('button', { name: t.leave.stay })).toBeVisible();
    await dialog.getByRole('button', { name: t.leave.saveDraft }).click();
    await expect(page).toHaveURL(new RegExp(`/quizzes/${own.id}$`));
    const api = await apiAs('alice');
    try {
      expect((await readStoredQuiz(api, own.id)).name).toBe(changed);
    } finally {
      await api.dispose();
    }
  },
);

test(
  'Back with changes asks first; staying keeps the text, leaving goes back (NAV-006)',
  { tag: ['@stack', '@cross-browser'] },
  async ({ page }) => {
    await openQuizEditor(page, `/quizzes/${own.id}/edit`, t.edit.title);
    // Zrušit úpravy goes to the detail and Back returns: the editor now has an entry of the app after it, for Forward.
    await page.getByRole('button', { name: t.bar.cancel, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/quizzes/${own.id}$`));
    await page.goBack();
    const changed = `${await nameField(page).inputValue()} zpět`;
    await nameField(page).fill(changed);
    const dialog = page.getByRole('alertdialog', { name: t.leave.title });
    await page.goForward();
    await dialog.getByRole('button', { name: t.leave.stay }).click();
    await expect(page).toHaveURL(new RegExp(`/quizzes/${own.id}/edit$`));
    await expect(nameField(page)).toHaveValue(changed);
    await page.goForward();
    await dialog.getByRole('button', { name: t.leave.leave }).click();
    await expect(page).toHaveURL(new RegExp(`/quizzes/${own.id}$`));
  },
);

// #875: the scene stands in the window with the fields above it, and in a low window the notice of the bar with the
// button that was pressed.
test(
  'the model of a question is not too high for the window (1280×800)',
  { tag: ['@quizzes', '@stack'] },
  async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openQuizEditor(page, `/quizzes/${own.id}/edit`, t.edit.title);
    const webgl2 = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
    test.skip(!webgl2, 'no WebGL 2 here');
    await openQuestion(page, 2);
    await showScene(page);
    const scene = page.getByRole('region', { name: t.texture.sceneLabel });
    // The model itself: the region has the line with the hint under it too.
    const model = scene.locator('canvas');
    await expect(model).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await model.boundingBox())!.height).toBeLessThanOrEqual(490);
  },
);

// #875, #994: a low window (the bar stands in the page) and a small phone, with a finger's taller controls (the bar is
// let go when its row is high).
for (const size of [
  { width: 844, height: 390, hasTouch: false },
  { width: 320, height: 568, hasTouch: true },
]) {
  test.describe(() => {
    test.use({ hasTouch: size.hasTouch });
    test(
      `in a low window the reasons and the pressed button are in the window together (${size.width}×${size.height})`,
      { tag: ['@quizzes', '@stack'] },
      async ({ page }) => {
        await page.setViewportSize(size);
        await openQuizEditor(page, '/quizzes/new', t.create.title);
        await page.getByRole('button', { name: catalogText('shell:cookies.ok') }).click();
        const publish = page.getByRole('button', { name: t.bar.publish });
        await publish.click();
        const bar = page.locator('[data-mish-save-bar]');
        // The notice takes the focus, and with it the page scrolls; only then is the window looked at.
        await expect(bar.locator(':focus')).toContainText(t.blocked.titlePublish);
        // The bar scrolls two frames after it has grown: both are looked at once that is over.
        await page.evaluate(async () => {
          for (let i = 0; i < 10; i += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
        });
        await expect(bar.getByText(t.blocked.titlePublish)).toBeInViewport({ ratio: 1 });
        await expect(publish).toBeInViewport({ ratio: 1 });
        await expect(page.getByRole('button', { name: t.bar.saveDraft, exact: true })).toBeInViewport({ ratio: 1 });
      },
    );
  });
}
