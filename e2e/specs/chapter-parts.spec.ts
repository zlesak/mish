// Editing a chapter by subchapter (#866, CH-060) on the compose stack: switching with unsaved text and keeping the
// place, the list and Previous/Next, undo across subchapters, a finding, a version conflict and a restored local draft,
// on a desktop and on a phone. Every test has a chapter of its own and deletes it.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { apiAs } from '../lib/api';
import { createOwnChapter, deleteChapters, editorBox, openEditor, type OwnChapter } from '../lib/editor';
import { acceptLeaveQuestion, draftKeys } from '../lib/local-draft';
import { useSession } from '../lib/session';
import { texts } from '../lib/texts';

const t = texts.chapters.editor;
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const tags = { tag: ['@chapters', '@stack', '@cross-browser'] };
const SIZES = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
];

let own: OwnChapter;
test.beforeEach(async ({ context }) => {
  await useSession(context, 'alice');
  own = await createOwnChapter(`Editing by subchapter (e2e) ${Date.now().toString(36)}`);
});
test.afterEach(async () => {
  await deleteChapters([own.id]);
});

const whole = (page: Page) => page.getByRole('button', { name: t.parts.whole, exact: true });
/** The choice above the text (the toolbar has one of the same name). */
const byPart = (page: Page) =>
  page.getByRole('group', { name: t.parts.view }).getByRole('button', { name: t.parts.byPart, exact: true });
const list = (page: Page) => page.getByRole('navigation', { name: t.parts.list });
const line = (page: Page, text: string) => editorBox(page).getByText(text);
const step = (page: Page, key: 'previousOf' | 'nextOf', row: string) =>
  page.getByRole('button', { name: t.parts[key].replace('{row}', row), exact: true });
const row = (n: number) => `${n}. ${own.subchapters[n - 1]!}`;
/** The list is folded on a narrow screen. */
async function choose(page: Page, name: string) {
  const toggle = list(page).locator('[aria-expanded]');
  if (await toggle.isVisible()) await toggle.click();
  await list(page).getByRole('button', { name, exact: true }).click();
}
/** Types at the end of the line with `text`. */
async function typeAfter(page: Page, text: string, added: string) {
  await line(page, text).click();
  await page.keyboard.press('End');
  await page.keyboard.type(added);
}

for (const { name, width, height } of SIZES) {
  test(`switches with unsaved text and walks the subchapters (${name})`, tags, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openEditor(page, `/chapters/${own.id}/edit`);
    await typeAfter(page, 'Tělo je prohnuté', ' Nepsáno.');
    await byPart(page).click();
    await expect(line(page, 'Tělo je prohnuté. Nepsáno.')).toBeVisible();
    await expect(line(page, 'Dva hrboly.')).toBeHidden();
    // The model of the shown subchapter stands with it, the others do not.
    await expect(page.locator('[data-row="e2"]')).toBeVisible();
    await expect(page.locator('[data-row="e1"]')).toHaveCount(0);

    await step(page, 'nextOf', row(3)).click();
    await expect(line(page, 'Dva hrboly.')).toBeVisible();
    await choose(page, row(1));
    await expect(line(page, 'Hlavice nese')).toBeVisible();
    await expect(line(page, 'Dva hrboly.')).toBeHidden();

    await whole(page).click();
    await expect(line(page, 'Tělo je prohnuté. Nepsáno.')).toBeVisible();
    await expect(line(page, 'Dva hrboly.')).toBeVisible();
    // The way of editing is kept for the next visit.
    await byPart(page).click();
    acceptLeaveQuestion(page);
    await openEditor(page, `/chapters/${own.id}/edit`);
    await expect(byPart(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(list(page)).toBeVisible();
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(sideways).toBeLessThanOrEqual(0);
    const { violations } = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
    expect(violations).toEqual([]);
  });
}

test('one undo history: undo opens the subchapter it changes', tags, async ({ page }) => {
  await openEditor(page, `/chapters/${own.id}/edit`);
  await byPart(page).click();
  await choose(page, row(2));
  await typeAfter(page, 'Tělo je prohnuté', ' Přidáno.');
  await choose(page, row(3));
  await page.getByRole('toolbar').getByRole('button', { name: t.toolbar.undo, exact: true }).click();
  await expect(line(page, 'Tělo je prohnuté.')).toBeVisible();
  await expect(line(page, 'Přidáno.')).toHaveCount(0);
  await expect(line(page, 'Dva hrboly.')).toBeHidden();
});

test('a block added at either edge stays in the shown subchapter, under its heading', tags, async ({ page }) => {
  await openEditor(page, `/chapters/${own.id}/edit`);
  await byPart(page).click();
  await choose(page, row(2));
  const table = async () => {
    await page.getByRole('toolbar').getByRole('button', { name: t.toolbar.insert }).click();
    await page.getByRole('menuitem', { name: new RegExp(`^${t.toolbar.table}`) }).click();
  };
  // With the caret in the heading: the table goes under it, the heading stays whole.
  await line(page, own.subchapters[1]!).click();
  await page.keyboard.press('Home');
  await table();
  await expect(editorBox(page).locator('[data-bid="e2"]')).toHaveText(own.subchapters[1]!);
  await expect(editorBox(page).locator('[data-bid="e2"] + .tableWrapper')).toBeVisible();
  // A pasted table at the end: the view stays, with a line under it to write on.
  await line(page, 'Tělo je prohnuté').click();
  await page.keyboard.press('End');
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData('text/html', '<table><tbody><tr><td>vloženo</td></tr></tbody></table>');
    const paste = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
    // Firefox hands over an empty clipboard when it comes in the event's options.
    Object.defineProperty(paste, 'clipboardData', { value: data });
    document.querySelector('.ProseMirror')!.dispatchEvent(paste);
  });
  await page.keyboard.type('pokračování');
  await expect(line(page, 'pokračování')).toBeVisible();
  await expect(line(page, 'vloženo')).toBeVisible();
  await expect(line(page, 'Dva hrboly.')).toBeHidden();
});

/** A table ends the second subchapter: pasted over its text, and the line that came with it removed. */
async function tableEndsSecond(page: Page) {
  await byPart(page).click();
  await choose(page, row(2));
  await line(page, 'Tělo je prohnuté').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData('text/html', '<table><tbody><tr><td>buňka</td></tr></tbody></table>');
    const paste = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: data });
    document.querySelector('.ProseMirror')!.dispatchEvent(paste);
  });
  await editorBox(page).locator('.tableWrapper + p:not([hidden])').click();
  await page.keyboard.press('Backspace');
  await expect(editorBox(page).locator('.tableWrapper + p:not([hidden])')).toHaveCount(0);
  // What comes next is its own step of the history (Undo takes edits of half a second together).
  await page.waitForTimeout(600);
}
const underTable = async (page: Page) => {
  const wrapper = editorBox(page).locator('.tableWrapper');
  // Clear of the save bar, which would take the press.
  await wrapper.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const table = (await wrapper.boundingBox())!;
  return [table.x + 20, table.y + table.height + 8] as const;
};
const endLine = (page: Page) => editorBox(page).locator('.ProseMirror-gapcursor');
const nextName = (page: Page) => editorBox(page).locator('[data-bid="e3"]');

test('a line under a table that ends a subchapter, saved only when written on', tags, async ({ page }) => {
  await openEditor(page, `/chapters/${own.id}/edit`);
  await tableEndsSecond(page);
  await page.mouse.click(...(await underTable(page)));
  await expect(endLine(page)).toHaveCount(1);
  await expect(editorBox(page).locator('.tableWrapper + p:not([hidden])')).toHaveCount(0);
  await page.keyboard.type('pod tabulkou');
  await expect(line(page, 'pod tabulkou')).toBeVisible();
  await expect(line(page, 'Dva hrboly.')).toBeHidden();
});

test('undo, redo and undo around that line leave the next name alone', tags, async ({ page }) => {
  await openEditor(page, `/chapters/${own.id}/edit`);
  await tableEndsSecond(page);
  await page.mouse.click(...(await underTable(page)));
  await page.keyboard.type('ab');
  await page.keyboard.press('ControlOrMeta+z');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(line(page, 'ab')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(line(page, 'ab')).toHaveCount(0);
  await expect(line(page, 'Dva hrboly.')).toBeHidden();
  await page.keyboard.type('TEXT');
  await expect(line(page, 'TEXT')).toBeVisible();
  await expect(nextName(page)).toHaveText(own.subchapters[2]!);
});

test('a longer chain of undo and redo never reaches the next name', tags, async ({ page }) => {
  await openEditor(page, `/chapters/${own.id}/edit`);
  await tableEndsSecond(page);
  await page.mouse.click(...(await underTable(page)));
  await page.keyboard.type('cd');
  await page.waitForTimeout(600);
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData('text/html', '<table><tbody><tr><td>druhá</td></tr></tbody></table>');
    const paste = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: data });
    document.querySelector('.ProseMirror')!.dispatchEvent(paste);
  });
  await expect(line(page, 'druhá')).toBeVisible();
  for (const keys of ['ControlOrMeta+z', 'ControlOrMeta+Shift+z', 'ControlOrMeta+z']) await page.keyboard.press(keys);
  await expect(line(page, 'druhá')).toHaveCount(0);
  await page.keyboard.type('TEXT');
  await expect(line(page, 'TEXT')).toBeVisible();
  await expect(line(page, 'Dva hrboly.')).toBeHidden();
  await expect(nextName(page)).toHaveText(own.subchapters[2]!);
});

test('on that line no key reaches the next name, and formatting works', tags, async ({ page }) => {
  await openEditor(page, `/chapters/${own.id}/edit`);
  await tableEndsSecond(page);
  await whole(page).click();
  await page.mouse.click(...(await underTable(page)));
  await page.keyboard.press('Shift+End');
  await page.keyboard.press('Shift+ArrowUp');
  await page.getByRole('toolbar').getByRole('button', { name: t.toolbar.bold, exact: true }).click();
  // The button hands the focus back in the next frame.
  await expect(editorBox(page)).toBeFocused();
  await page.keyboard.type('tučně');
  await expect(editorBox(page).locator('.tableWrapper + p strong')).toHaveText('tučně');
  await expect(nextName(page)).toHaveText(own.subchapters[2]!);
});

test('switching the way of editing keeps the line', tags, async ({ page }) => {
  await openEditor(page, `/chapters/${own.id}/edit`);
  await tableEndsSecond(page);
  for (const [to, written] of [
    [whole, 'jedna'],
    [byPart, 'dvě'],
  ] as const) {
    await page.mouse.click(...(await underTable(page)));
    await expect(endLine(page)).toHaveCount(1);
    await to(page).click();
    await editorBox(page).focus();
    await page.keyboard.type(written);
    await expect(line(page, written)).toBeVisible();
    await expect(nextName(page)).toHaveText(own.subchapters[2]!);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(line(page, written)).toHaveCount(0);
  }
});

test.describe('by touch', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('a tap under the table gives the line', tags, async ({ page }) => {
    await openEditor(page, `/chapters/${own.id}/edit`);
    await tableEndsSecond(page);
    for (const view of [byPart, whole]) {
      await view(page).click();
      const [x, y] = await underTable(page);
      await page.touchscreen.tap(x, y);
      await expect(endLine(page)).toHaveCount(1);
      await page.keyboard.type('klep');
      await expect(line(page, 'klep')).toBeVisible();
      await expect(nextName(page)).toHaveText(own.subchapters[2]!);
      await page.keyboard.press('ControlOrMeta+z');
      await expect(line(page, 'klep')).toHaveCount(0);
    }
  });
});

test('a finding opens its subchapter', tags, async ({ page }) => {
  await openEditor(page, `/chapters/${own.id}/edit`);
  await byPart(page).click();
  await choose(page, row(3));
  // Subchapter 1 has no model of its own: "Assign" goes to it.
  await page.getByRole('button', { name: t.check.assign }).first().click();
  await expect(line(page, 'Hlavice nese')).toBeVisible();
  await expect(line(page, 'Dva hrboly.')).toBeHidden();
  await expect(page.locator('[data-row="e1"]')).toBeVisible();
});

test('a version conflict: the current version loads and the way of editing stays', tags, async ({ page }) => {
  await openEditor(page, `/chapters/${own.id}/edit`);
  await byPart(page).click();
  await choose(page, row(2));
  await typeAfter(page, 'Tělo je prohnuté', ' Moje.');
  const api = await apiAs('alice');
  try {
    const current = (await (await api.get(`/api/chapters/${own.id}`)).json()) as Record<string, unknown>;
    const response = await api.put(`/api/chapters/${own.id}`, {
      data: {
        name: `${own.name} odjinud`,
        content: current['content'],
        mainModelId: current['mainModelId'],
        version: current['version'],
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
  } finally {
    await api.dispose();
  }
  await page.locator('[data-mish-save-bar] [data-opens="draft"]').click();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByRole('button', { name: t.conflict.reload }).click();
  await expect(page.getByText(t.reloaded.title)).toBeVisible();
  await expect(byPart(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(line(page, 'Hlavice nese')).toBeVisible();
  await expect(line(page, 'Dva hrboly.')).toBeHidden();
});

test('a restored local draft opens by subchapter as it was left', tags, async ({ page }) => {
  await openEditor(page, `/chapters/${own.id}/edit`);
  await byPart(page).click();
  await choose(page, row(3));
  await typeAfter(page, 'Dva hrboly', ' Rozepsáno.');
  await expect.poll(() => draftKeys(page)).not.toEqual([]);
  acceptLeaveQuestion(page);
  await openEditor(page, `/chapters/${own.id}/edit`);
  await page.getByRole('button', { name: t.localDraft.restore }).click();
  await expect(page.getByText(t.restored.title)).toBeVisible();
  await choose(page, row(3));
  await expect(line(page, 'Dva hrboly. Rozepsáno.')).toBeVisible();
  await expect(line(page, 'Tělo je prohnuté.')).toBeHidden();
});
