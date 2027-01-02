// Steps of features/kapitoly-tvorba.feature (M2-10). Texts from the cs catalogs (lib/texts.ts); the editor helpers and
// the scenario's own draft chapters in lib/editor.ts. Every chapter a scenario creates is deleted afterwards.
import { expect, type Page } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import {
  chooseAllSignedIn,
  chooseFor,
  createOwnChapter,
  deleteChapters,
  editorBox,
  openEditor,
  pickModel,
  showPart,
  rowLabel,
  typeSubchapters,
  type OwnChapter,
} from '../lib/editor';
import type { TestUser } from '../lib/keycloak';
import { AREAS } from '../lib/models';
import { SEED_MODEL_NAME } from '../lib/seed';
import { SEED_CHAPTER_MODELS } from '../lib/seed-chapter';
import { settle } from '../lib/routes';
import { useSession } from '../lib/session';
import { texts } from '../lib/texts';
import { test as base } from './prihlaseni.steps';

const t = texts.chapters.editor;

interface Editing {
  /** Chapters to delete after the scenario. */
  created: string[];
  own?: OwnChapter;
  /** POST/PUT requests to /api/chapters since the editor opened. */
  writes: string[];
  name: string;
  second?: Page;
}

const test = base.extend<{ editing: Editing }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies by destructuring
  editing: async ({}, use) => {
    const editing: Editing = { created: [], writes: [], name: '' };
    await use(editing);
    await deleteChapters(editing.created);
  },
});
export { test };

const { Given, When, Then } = createBdd(test);

const modelName = (key: string) => ({ hlavni: SEED_MODEL_NAME, podkapitola: SEED_CHAPTER_MODELS.second })[key]!;
const unique = (what: string) => `${what} (e2e) ${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
const nameField = (page: Page) => page.getByRole('textbox', { name: new RegExp(`^${t.basics.name}`) });
const mainRow = t.models.main;

function watchWrites(page: Page, editing: Editing) {
  page.on('request', (request) => {
    if (['POST', 'PUT'].includes(request.method()) && new URL(request.url()).pathname.startsWith('/api/chapters'))
      editing.writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
}

/** Selects the first occurrence of `word` in the editor as a user would by dragging over it. */
async function selectWord(page: Page, word: string) {
  await editorBox(page).evaluate((root, text) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(text) ?? -1;
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + text.length);
      (root as HTMLElement).focus();
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    throw new Error(`"${text}" is not in the editor`);
  }, word);
}

async function saveDraft(page: Page) {
  await page.getByRole('button', { name: t.actions.saveDraft }).click();
}

Given('učitelka {string} otevře editor nové kapitoly', async ({ page, context, editing }, user: TestUser) => {
  await useSession(context, user);
  watchWrites(page, editing);
  await openEditor(page, '/chapters/new');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t.title.create);
});

Given(
  'učitelka {string} otevře svůj koncept kapitoly v editoru',
  async ({ page, context, editing }, user: TestUser) => {
    await useSession(context, user);
    editing.own ??= await createOwnChapter(unique('Koncept editoru'));
    if (!editing.created.includes(editing.own.id)) editing.created.push(editing.own.id);
    editing.writes.length = 0;
    watchWrites(page, editing);
    await openEditor(page, `/chapters/${editing.own.id}/edit`);
  },
);

Given(
  'učitelka {string} otevře svůj koncept kapitoly v editoru ve dvou oknech',
  async ({ page, context, editing }, user: TestUser) => {
    await useSession(context, user);
    editing.own = await createOwnChapter(unique('Dvě okna'));
    editing.created.push(editing.own.id);
    await openEditor(page, `/chapters/${editing.own.id}/edit`);
    editing.second = await context.newPage();
    await openEditor(editing.second, `/chapters/${editing.own.id}/edit`);
  },
);

When('napíše kapitolu se třemi podkapitolami', async ({ page, editing }) => {
  editing.name = unique('Stehenní kost');
  await nameField(page).fill(editing.name);
  await typeSubchapters(page, [
    { title: 'Hlavice', text: 'Hlavici drží úpon svalu.' },
    { title: 'Tělo kosti', text: 'Tělo je prohnuté.' },
    { title: 'Distální konec', text: 'Dva hrboly.' },
  ]);
});

When('propojí slovo {string} s první oblastí výchozího modelu', async ({ page }, word: string) => {
  // The area dialog offers the areas of the chapter's models: the main model first.
  await pickModel(page, mainRow, SEED_MODEL_NAME);
  await selectWord(page, word);
  await page.keyboard.press('ControlOrMeta+Shift+KeyA');
  const dialog = page.getByRole('dialog', { name: t.area.title });
  await dialog.getByRole('combobox', { name: t.area.model, exact: true }).selectOption({ label: SEED_MODEL_NAME });
  await dialog.getByRole('combobox', { name: t.area.texture, exact: true }).selectOption({ index: 1 });
  await dialog.getByRole('combobox', { name: t.area.area, exact: true }).selectOption({ label: AREAS[0] });
  await dialog.getByRole('button', { name: t.area.confirm }).click();
  await expect(dialog).toBeHidden();
  await expect(editorBox(page).locator('mark.texture-link')).toHaveText(word);
});

When(
  'vybere výchozí model {string} a pro podkapitolu {int} model {string}',
  async ({ page }, main: string, n: number, sub: string) => {
    const mainButton = page.getByRole('button', { name: chooseFor(mainRow) });
    if (await mainButton.isVisible()) await pickModel(page, mainRow, modelName(main));
    await expect(page.locator('[data-row="main"]')).toContainText(modelName(main));
    await pickModel(page, rowLabel(n, 'Tělo kosti'), modelName(sub));
  },
);

When('uloží kapitolu jako koncept', async ({ page }) => saveDraft(page));

Then('zůstane v editoru uložené kapitoly a přejde na její stránku', async ({ page, editing }) => {
  // CH-077: the editor goes on under the new chapter's address, and its bar leads to the chapter.
  await expect(page).toHaveURL(/\/chapters\/(?!new\/)[^/]+\/edit$/);
  editing.created.push(new URL(page.url()).pathname.split('/')[2]!);
  await expect(page.getByText(t.toast.created, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: t.actions.show }).click();
  await expect(page).toHaveURL(/\/chapters\/(?!new$)[^/]+$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(editing.name);
});

When('ji v editoru publikuje přes dialog s upozorněními', async ({ page, editing }) => {
  await page.getByRole('link', { name: texts.chapters.reader.edit }).click();
  await expect(page.locator('[data-editor-ready="true"]')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: t.actions.publish }).click();
  // A draft's publish dialog is a form (#248: who reads it), with the warnings on top.
  const dialog = page.getByRole('dialog', { name: t.publishDialog.title });
  // Subchapters 1 and 3 have no own model: a warning, not an error.
  await expect(dialog).toContainText('Distální konec');
  await chooseAllSignedIn(page, dialog);
  await dialog.getByRole('button', { name: t.publishDialog.confirm }).click();
  // The reader may add `?subchapter=` (it resumes on the last subchapter this user read, CH-031).
  await expect(page).toHaveURL(new RegExp(`/chapters/${editing.created.at(-1)}(\\?subchapter=[^/]*)?$`));
});

Then(
  'student {string} kapitolu otevře a odkaz {string} zvýrazní oblast',
  async ({ browser, editing }, user: TestUser, word: string) => {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    try {
      await useSession(context, user);
      const page = await context.newPage();
      await page.goto(`/chapters/${editing.created.at(-1)}`);
      await settle(page);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(editing.name);
      await expect(page.locator('[data-viewer-state]')).toHaveAttribute('data-viewer-state', /idle|fallback/, {
        timeout: 30_000,
      });
      await page.locator('section[data-step-content]:not([hidden])').getByRole('button', { name: word }).click();
      await expect(page.getByRole('status').filter({ hasText: AREAS[0] })).toContainText(
        texts.viewer.areas.selected.replace('{name}', AREAS[0]),
      );
    } finally {
      await context.close();
    }
  },
);

When('zkusí kapitolu publikovat', async ({ page }) => {
  await page.getByRole('button', { name: t.actions.publish }).click();
});

When('zkusí kapitolu uložit jako koncept', async ({ page }) => saveDraft(page));

Then('vidí, že kapitolu nejde uložit, protože chybí název i obsah', async ({ page }) => {
  const alert = page.locator('div[tabindex="-1"]').filter({ hasText: t.blocked.title });
  await expect(alert).toContainText(t.findings.CHAPTER_TITLE_EMPTY);
  await expect(alert).toContainText(t.findings.CHAPTER_CONTENT_EMPTY);
  await expect(alert).toBeFocused();
});

Then(
  'vidí, že kapitolu nejde uložit, protože odkaz {string} míří na neexistující oblast',
  async ({ page }, word: string) => {
    const alert = page.locator('div[tabindex="-1"]').filter({ hasText: t.blocked.title });
    await expect(alert).toContainText(t.findings.AREA_LINK_MISSING.replace('{text}', word));
  },
);

When('v Kontrole přejde na rozbitý odkaz {string}', async ({ page }, word: string) => {
  await page.getByRole('button', { name: t.check.list, exact: true }).click();
  await page
    .getByRole('listitem')
    .filter({ hasText: t.findings.AREA_LINK_MISSING.replace('{text}', word) })
    .getByRole('button', { name: t.check.goTo })
    .first()
    .click();
});

// #390: "Přejít" selects the broken link itself, so the shortcut opens the area dialog for it (not a hint to select).
Then(
  'je odkaz {string} v editoru vybraný a zkratka Ctrl+Shift+A ho nabídne k opravě',
  async ({ page }, word: string) => {
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(word);
    await page.keyboard.press('ControlOrMeta+Shift+KeyA');
    await expect(page.getByRole('dialog', { name: t.area.title })).toBeVisible();
  },
);

// Asserted after the refusal is on screen: a save would have been sent before it.
Then('na server se nic neodeslalo', ({ editing }) => {
  expect(editing.writes).toEqual([]);
});

When('změní výchozí model na {string}', async ({ page }, model: string) => {
  await pickModel(page, mainRow, modelName(model));
  await expect(page.locator('[data-row="main"]')).toContainText(modelName(model));
});

When('přepíše nadpis podkapitoly {int} na {string}', async ({ page, editing }, n: number, title: string) => {
  await selectWord(page, editing.own!.subchapters[n - 1]!);
  await page.keyboard.type(title);
});

Then(
  'podkapitola {int} {string} má stále model {string}',
  async ({ page }, n: number, title: string, model: string) => {
    await showPart(page, rowLabel(n, title));
    const row = page.locator('[data-row]').filter({ hasText: rowLabel(n, title) });
    await expect(row).toContainText(modelName(model));
  },
);

When('smaže nadpis podkapitoly {int}', async ({ page }, n: number) => {
  await selectWord(page, 'Kolenní konec');
  await page.keyboard.press('Backspace');
  // The empty heading joins the paragraph before it: the subchapter is gone (the outline lists the others).
  await page.keyboard.press('Backspace');
  await expect(page.locator('.mish-parts-row[data-part]')).toHaveCount(n - 1);
});

Then('vidí upozornění, že podkapitola {string} měla model {string}', async ({ page }, title: string, model: string) => {
  const text = t.findings.SUBCHAPTER_MODEL_ORPHANED.replace('{title}', title).replace('{model}', modelName(model));
  // In the models panel and in Kontrola.
  await page.getByRole('button', { name: t.check.list, exact: true }).click();
  await expect(page.getByText(text)).toHaveCount(2);
});

When('ve výběru výchozího modelu hledá {string}', async ({ page }, query: string) => {
  await page.getByRole('button', { name: chooseFor(mainRow) }).click();
  await page.getByRole('dialog').getByRole('searchbox', { name: t.picker.search }).fill(query);
});

const offered = (page: Page, name: string) =>
  page.getByRole('dialog').getByRole('list', { name: t.picker.list }).getByRole('button', { name, exact: true });

Then(
  'nabídka obsahuje model {string} i {string} a svůj koncept modelu označený jako koncept',
  async ({ page }, a: string, b: string) => {
    await expect(offered(page, modelName(a))).toBeVisible();
    await expect(offered(page, modelName(b))).toBeVisible();
    // The mark under the name; the name itself has "koncept" in lower case only.
    await expect(offered(page, SEED_CHAPTER_MODELS.draft)).toContainText(texts.chapters.list.state.draft);
  },
);

Then('učitelce {string} výběr modelu tento cizí koncept nenabídne', async ({ browser }, user: TestUser) => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    await useSession(context, user);
    const page = await context.newPage();
    await openEditor(page, '/chapters/new');
    await page.getByRole('button', { name: chooseFor(mainRow) }).click();
    await page.getByRole('dialog').getByRole('searchbox', { name: t.picker.search }).fill('Ukázková koule');
    // The count of the search is said once both lists have come.
    await expect(page.getByRole('dialog').getByRole('status').first()).not.toHaveText(t.picker.loading);
    await expect(offered(page, SEED_MODEL_NAME)).toBeVisible();
    await expect(offered(page, SEED_CHAPTER_MODELS.draft)).toHaveCount(0);
  } finally {
    await context.close();
  }
});

When('v prvním okně změní název a uloží koncept', async ({ page }) => {
  await nameField(page).fill(unique('První okno'));
  await saveDraft(page);
  await expect(page.getByText(t.toast.saved, { exact: true })).toBeVisible();
});

When('ve druhém okně změní název a uloží koncept', async ({ editing }) => {
  const second = editing.second!;
  await nameField(second).fill(unique('Druhé okno'));
  await saveDraft(second);
});

Then('druhé okno ukáže dialog {string}', async ({ editing }, title: string) => {
  await expect(editing.second!.getByRole('alertdialog', { name: title })).toBeVisible();
});
