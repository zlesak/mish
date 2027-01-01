// The chapter editor in the e2e suite (M2-10): opening it, typing into Tiptap, the model picker and the area dialog,
// and draft chapters of the test's own, created and deleted through the API. Shared by features/kapitoly-tvorba.feature
// (steps/tvorba.steps.ts) and specs/chapter-crud.spec.ts.
import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { apiAs } from './api';
import { readSeed, SEED_MODEL_NAME } from './seed';
import { areaIdIn, type TextureWithAreas } from './areas';
import { SEED_CHAPTER_MODELS } from './seed-chapter';
import { settle } from './routes';
import { catalogText, texts } from './texts';

const t = texts.chapters.editor;

/** In a draft's publish dialog: everybody signed in reads it. By default publishing adds nobody (CRS-013). */
export async function chooseAllSignedIn(page: Page, dialog: Locator): Promise<void> {
  await dialog.getByRole('button', { name: new RegExp(catalogText('access:publish.audience')) }).click();
  await page.getByRole('option', { name: catalogText('access:publish.audiences.all'), exact: true }).click();
}

/** The id of a model by its exact name (the seeded ones have unique names). */
export async function modelIdByName(api: APIRequestContext, name: string): Promise<string> {
  const response = await api.get(`/api/models?name=${encodeURIComponent(name)}&size=50`);
  expect(response.ok(), `models named ${name}`).toBe(true);
  const page = (await response.json()) as { elements: { id: string; name: string }[] };
  const model = page.elements.find((m) => m.name === name);
  if (!model) throw new Error(`no model named ${name}: run the warm-up project first (lib/seed.ts)`);
  return model.id;
}

/** The seeded models: main (with areas), second (published), draft (unpublished by the warm-up). */
export async function seededModels(api: APIRequestContext) {
  const main = readSeed().model;
  if (!main) throw new Error('no seeded model: run the warm-up project first (lib/seed.ts)');
  const detail = (await (await api.get(`/api/models/${main}`)).json()) as { otherTextures: TextureWithAreas[] };
  return {
    main,
    areasTextureId: detail.otherTextures[0]!.id!,
    /** The stable id of the seed's first area (#ff0000) in it (ADR 0009 R88). */
    areaId: areaIdIn(detail.otherTextures[0], '#ff0000'),
    second: await modelIdByName(api, SEED_CHAPTER_MODELS.second),
    names: { main: SEED_MODEL_NAME, second: SEED_CHAPTER_MODELS.second, draft: SEED_CHAPTER_MODELS.draft },
  };
}

export interface OwnChapter {
  id: string;
  name: string;
  subchapters: readonly string[];
}

/**
 * A draft chapter of alice's: three subchapters (H1 `e1`, `e2`, `e3`), the main model, the second model on
 * subchapter 3, and in subchapter 1 a link to an area of the main model.
 */
export async function createOwnChapter(name: string): Promise<OwnChapter> {
  const api = await apiAs('alice');
  try {
    const models = await seededModels(api);
    const subchapters = ['Hlavice', 'Tělo kosti', 'Distální konec'] as const;
    const link = `<mark class="texture-link" data-model-id="${models.main}" data-texture-id="${models.areasTextureId}" data-area-id="${models.areaId}">úpon</mark>`;
    const response = await api.post('/api/chapters', {
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      data: {
        name,
        mainModelId: models.main,
        subchapterModels: [{ headingBlockId: 'e3', modelId: models.second }],
        content: {
          blocks: [
            { id: 'e1', type: 'header', data: { text: subchapters[0], level: 1 } },
            { id: 'q1', type: 'paragraph', data: { text: `Hlavice nese ${link} svalu.` } },
            { id: 'e2', type: 'header', data: { text: subchapters[1], level: 1 } },
            { id: 'q2', type: 'paragraph', data: { text: 'Tělo je prohnuté.' } },
            { id: 'e3', type: 'header', data: { text: subchapters[2], level: 1 } },
            { id: 'q3', type: 'paragraph', data: { text: 'Dva hrboly.' } },
          ],
        },
      },
    });
    expect(response.status(), `create chapter ${name}: ${await response.text()}`).toBe(201);
    const { id } = (await response.json()) as { id: string };
    return { id, name, subchapters };
  } finally {
    await api.dispose();
  }
}

/** Deletes chapters by id with their current version (ignores ones already gone). */
export async function deleteChapters(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const api = await apiAs('alice');
  try {
    for (const id of ids) {
      const current = await api.get(`/api/chapters/${id}`);
      if (current.status() === 404) continue;
      const { version } = (await current.json()) as { version: number };
      await api.delete(`/api/chapters/${id}?version=${version}`);
    }
  } finally {
    await api.dispose();
  }
}

export const editorBox = (page: Page) => page.getByRole('textbox', { name: t.content.label });

/** Opens the editor at `path` and waits until Tiptap is ready. */
export async function openEditor(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await settle(page);
  await expect(page.locator('[data-editor-ready="true"]')).toBeVisible({ timeout: 30_000 });
}

/** Sets the block type of the block with the caret (paragraph or heading 1–4) with the toolbar select. */
export const setBlockType = (page: Page, value: 'p' | '1' | '2' | '3' | '4') =>
  page.getByLabel(t.toolbar.blockType).selectOption(value);

/** Types a new chapter of subchapters (each a level-1 heading followed by a paragraph) into an empty editor. */
export async function typeSubchapters(page: Page, subchapters: readonly { title: string; text: string }[]) {
  await editorBox(page).click();
  for (const [i, sub] of subchapters.entries()) {
    if (i > 0) await page.keyboard.press('Enter');
    await setBlockType(page, '1');
    await editorBox(page).focus();
    await page.keyboard.type(sub.title);
    await page.keyboard.press('Enter');
    await page.keyboard.type(sub.text);
  }
  // The page hears of the text a moment after the last key. Its check then changes its height, and WebKit, which does
  // not hold the scroll position through that, moves what stands below: a press on the way there hits nothing.
  const last = subchapters.length;
  if (last) await expect(modelControl(page, rowLabel(last, subchapters[last - 1]!.title))).toBeVisible();
}

/**
 * The control of a row's model (CH-061): the button "Vybrat model: …" while there is nothing else to do with it,
 * otherwise the button that opens the menu of its actions.
 */
export const modelControl = (page: Page, row: string) =>
  page.getByRole('button', {
    name: new RegExp(
      `^${literal(chooseFor(row))}$|${literal(t.models.optionsOf.replace('{shown}', '').replace('{row}', row))}$`,
    ),
  });

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Opens a subchapter from the outline of the chapter editor: its model stands there under it (CH-060). In a narrow
 * window the outline is a panel behind a button.
 */
export async function showPart(page: Page, row: string) {
  const list = page.getByRole('navigation', { name: t.parts.list });
  const panel = page.locator('[data-outline-toggle]');
  await expect(panel.or(list)).toBeVisible();
  if ((await panel.isVisible()) && !(await list.isVisible())) await panel.click();
  await list.getByRole('button', { name: row, exact: true }).click();
}

/** Chooses the model of a row: in the picker its control opens, or the one behind "change" of its menu. */
export async function pickModel(page: Page, row: string, model: string) {
  // A subchapter's row is there while the subchapter is the shown one.
  if (/^\d+\. /.test(row)) await showPart(page, row);
  const control = modelControl(page, row);
  const menu = (await control.getAttribute('aria-haspopup')) !== 'dialog';
  await control.click();
  if (menu)
    await page
      .getByRole('menuitem', {
        name: new RegExp(`^(${[t.models.change, t.models.chooseOwn, t.models.choose].map(literal).join('|')})$`),
      })
      .click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('searchbox', { name: t.picker.search }).fill(model.slice(0, 12));
  await dialog.getByRole('button', { name: model, exact: true }).click();
  await dialog.getByRole('button', { name: t.picker.confirm }).click();
  await expect(dialog).toBeHidden();
}

/** The label of a subchapter row, as in the models panel ("2. Tělo kosti"). */
export const rowLabel = (n: number, title: string) =>
  t.models.row.replace('{number, number}', String(n)).replace('{title}', title);
export const chooseFor = (row: string) => t.models.chooseOf.replace('{row}', row);
