// Editing a chapter by subchapter (#866, CH-060) on the compose stack: switching with unsaved text and keeping the
// place, the list and Previous/Next, undo across subchapters, a finding, a version conflict and a restored local draft,
// on a desktop and on a phone. Every test has a chapter of its own and deletes it.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { apiAs } from '../lib/api';
import { axeOn } from '../lib/axe';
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
/** The choice in the outline. */
const byPart = (page: Page) =>
  page.getByRole('group', { name: t.parts.view }).getByRole('button', { name: t.parts.byPart, exact: true });
const list = (page: Page) => page.getByRole('navigation', { name: t.parts.list });
const line = (page: Page, text: string) => editorBox(page).getByText(text);
const step = (page: Page, key: 'previousOf' | 'nextOf', row: string) =>
  page.getByRole('button', { name: t.parts[key].replace('{row}', row), exact: true });
const row = (n: number) => `${n}. ${own.subchapters[n - 1]!}`;
/** In a narrow window the outline is a panel: opened where it is not in sight. */
async function outline(page: Page) {
  const toggle = page.locator('[data-outline-toggle]');
  await expect(toggle.or(list(page))).toBeVisible();
  if ((await toggle.isVisible()) && !(await list(page).isVisible())) await toggle.click();
  await expect(list(page)).toBeVisible();
}
/** Closes the panel of a narrow window, if it is open. */
async function closeOutline(page: Page) {
  const panel = page.getByRole('dialog', { name: t.parts.outline });
  if (await panel.isVisible()) await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
}
/** A press in the panel of a narrow window closes it: what comes next must not find it on its way out. */
const panelGone = (page: Page) => expect(page.getByRole('dialog', { name: t.parts.outline })).toBeHidden();
/** A subchapter's button in the list: its name, followed by the mark it may carry for a moment or for good. */
const listed = (page: Page, name: string) => {
  const marks = [t.parts.warned, t.models.faulty].join('|');
  const exact = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return list(page).getByRole('button', { name: new RegExp(`^${exact}( ?(${marks}))?$`) });
};
/** The list's code loads when it is first shown. */
async function choose(page: Page, name: string) {
  await outline(page);
  await listed(page, name).click();
  await panelGone(page);
}
/** Switches the way of editing in the outline; the panel of a narrow window closes by it. */
async function switchTo(page: Page, choice: Locator) {
  await outline(page);
  await choice.click();
  await panelGone(page);
}
/** axe finds nothing on the page as it is. */
async function accessible(page: Page) {
  const { violations } = await (await axeOn(page)).withTags(AXE_TAGS).analyze();
  expect(violations).toEqual([]);
}
/** The page has come to rest: Firefox glides to the line just written, and what is on the screen slides with it. */
const atRest = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => {
        let [top, frames] = [window.scrollY, 0];
        const look = () => {
          frames = window.scrollY === top ? frames + 1 : 0;
          top = window.scrollY;
          if (frames < 15) requestAnimationFrame(look);
          else done();
        };
        look();
      }),
  );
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
    // The switch keeps what is in sight, so on a phone the line with the caret has to be on the screen at that moment:
    // the button is brought up above it and pressed where it stands (a locator's click may scroll the page first).
    if (width < 1024) {
      const toggle = page.locator('[data-outline-toggle]');
      await atRest(page);
      await toggle.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 120));
      await expect(line(page, 'Tělo je prohnuté. Nepsáno.')).toBeInViewport();
      const box = (await toggle.boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await byPart(page).click();
      await panelGone(page);
    } else await switchTo(page, byPart(page));
    // First what holds only once the view is switched.
    await expect(line(page, 'Dva hrboly.')).toBeHidden();
    await expect(line(page, 'Tělo je prohnuté. Nepsáno.')).toBeVisible();
    // The model of the shown subchapter stands with it, the others do not.
    await outline(page);
    await expect(page.locator('[data-row="e2"]')).toBeVisible();
    await expect(page.locator('[data-row="e1"]')).toHaveCount(0);
    await closeOutline(page);

    await step(page, 'nextOf', row(3)).click();
    await expect(line(page, 'Dva hrboly.')).toBeVisible();
    await choose(page, row(1));
    await expect(line(page, 'Hlavice nese')).toBeVisible();
    await expect(line(page, 'Dva hrboly.')).toBeHidden();

    await switchTo(page, whole(page));
    await expect(line(page, 'Tělo je prohnuté. Nepsáno.')).toBeVisible();
    await expect(line(page, 'Dva hrboly.')).toBeVisible();
    // The way of editing is kept for the next visit.
    await switchTo(page, byPart(page));
    // The panel of a narrow window closes first, then the choice is made and stored.
    await expect.poll(() => page.evaluate(() => localStorage.getItem('mish.chapters.editorByPart'))).toBe('1');
    acceptLeaveQuestion(page);
    await openEditor(page, `/chapters/${own.id}/edit`);
    await outline(page);
    await expect(byPart(page)).toHaveAttribute('aria-pressed', 'true');
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(sideways).toBeLessThanOrEqual(0);
    // The last control under the text comes out from under the save bar when the keyboard reaches it.
    await closeOutline(page);
    const next = step(page, 'nextOf', row(2));
    await next.focus();
    await expect
      .poll(async () => {
        const bar = (await page.locator('[data-mish-save-bar]').boundingBox())!;
        const button = (await next.boundingBox())!;
        return button.y + button.height - bar.y;
      })
      .toBeLessThanOrEqual(0);
    // axe looks at the page's end, where the bar covers nothing.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await accessible(page);
    // The panel of a narrow window hides the page behind it: looked at apart. A wide window has no panel.
    if (await page.locator('[data-outline-toggle]').isVisible()) {
      await outline(page);
      // It fades in: its colours are looked at once it is there.
      await page.evaluate(() => Promise.allSettled(document.getAnimations().map((animation) => animation.finished)));
      await accessible(page);
    }
  });
}

test('a subchapter is moved from its menu, by Alt with an arrow and by its grip', tags, async ({ page }) => {
  await openEditor(page, `/chapters/${own.id}/edit`);
  await byPart(page).click();
  await choose(page, row(1));
  const names = list(page).locator('.mish-parts-item');
  const [first, second, third] = own.subchapters;
  const order = (...titles: string[]) => titles.map((title, i) => `${i + 1}. ${title}`);
  const menu = (name: string) =>
    list(page).getByRole('button', { name: t.parts.menuOf.replace('{row}', name), exact: true });
  await menu(row(1)).click();
  await page.getByRole('menuitem', { name: new RegExp(`^${t.parts.down}`) }).click();
  await expect(names).toHaveText(order(second!, first!, third!));
  // The keyboard stays with the moved subchapter.
  await expect(menu(`2. ${first!}`)).toBeFocused();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(names).toHaveText(order(second!, third!, first!));
  await expect(line(page, 'Hlavice nese')).toBeVisible();
  // The grip of the last one, dropped above the first.
  const grips = list(page).locator('[data-drag-handle]');
  await grips.last().hover();
  // Measured after the hover, which may scroll the page.
  const to = (await grips.first().boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y, { steps: 5 });
  await page.mouse.up();
  await expect(names).toHaveText(order(first!, second!, third!));
  await page.getByRole('button', { name: t.parts.undo, exact: true }).click();
  await expect(names).toHaveText(order(second!, third!, first!));
});

test('the first letter after a switch from the list goes where the press was', tags, async ({ page }) => {
  await openEditor(page, `/chapters/${own.id}/edit`);
  await byPart(page).click();
  const name = editorBox(page).locator('[data-bid="e1"]');
  // The caret was in the text, then in the name of the other subchapter.
  for (const [before, key, expected] of [
    ['Tělo je prohnuté', null, `${own.subchapters[0]!}XY`],
    [own.subchapters[1]!, 'Shift+ArrowLeft', `${own.subchapters[0]!.slice(0, -1)}XY`],
  ] as const) {
    await choose(page, row(2));
    await editorBox(page).getByText(before).click();
    await choose(page, row(1));
    // The list focuses its row a frame after the choice; a press before that would lose the focus to it.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    // Right of the name's last letter.
    const end = await name.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const box = range.getBoundingClientRect();
      return { x: box.right + 20, y: box.top + box.height / 2 };
    });
    await page.mouse.click(end.x, end.y);
    // The browser may put a caret of its own at the start first; the editor moves it a moment later.
    await expect
      .poll(() =>
        name.evaluate((el) => (el.contains(getSelection()!.anchorNode) ? getSelection()!.anchorOffset : null)),
      )
      .toBe(own.subchapters[0]!.length);
    if (key) await page.keyboard.press(key);
    await page.keyboard.type('XY');
    await expect(name).toHaveText(expected);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(name).toHaveText(own.subchapters[0]!);
  }
});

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

/** The shown second subchapter emptied by the editor's own "select all", its empty line taken away too. */
async function emptySecond(page: Page) {
  await line(page, 'Tělo je prohnuté').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await expect(editorBox(page).locator('[data-bid="e2"] + [data-bid="e3"]')).toHaveCount(1);
}

/** Pastes HTML at the caret (Firefox hands over an empty clipboard when it comes in the event's options). */
const paste = (page: Page, html: string) =>
  page.evaluate((content) => {
    const data = new DataTransfer();
    data.setData('text/html', content);
    const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: data });
    document.querySelector('.ProseMirror')!.dispatchEvent(event);
  }, html);

const PICTURE =
  '<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==">';
const pictures = (page: Page) => editorBox(page).locator('img:not(.ProseMirror-separator)');
/** Puts the caret behind the last letter of the paragraph with `text`. */
async function caretAfter(page: Page, text: string) {
  await line(page, text).click();
  await page.keyboard.press('End');
}

test(
  'by subchapter nothing of another one is in sight, and switching the view replaces nothing',
  tags,
  async ({ page }) => {
    await openEditor(page, `/chapters/${own.id}/edit`);
    await whole(page).click();
    await caretAfter(page, 'Hlavice nese');
    await paste(page, `${PICTURE}<table><tbody><tr><td>cizí</td></tr></tbody></table>`);
    await expect(pictures(page)).toHaveCount(1);
    await byPart(page).click();
    await choose(page, row(2));
    await expect(pictures(page)).toBeHidden();
    await expect(editorBox(page).locator('.tableWrapper')).toBeHidden();
    // By keyboard neither: not with the arrows, not with Tab out of the text or back into it.
    const inHidden = () =>
      page.evaluate(() => !!(getSelection()?.anchorNode?.parentElement ?? null)?.closest('[hidden]'));
    await caretAfter(page, 'Tělo je prohnuté');
    for (const key of [
      'ArrowUp',
      'ArrowUp',
      'ArrowUp',
      'ArrowLeft',
      'ArrowDown',
      'ArrowDown',
      'ArrowDown',
      'ArrowRight',
    ]) {
      await page.keyboard.press(key);
      // The browser moves its caret first and the editor brings it back a moment later (WebKit does walk into a hidden
      // block); one that stayed there would fail this.
      await expect.poll(inHidden).toBe(false);
    }
    for (const key of ['Tab', 'Shift+Tab', 'Shift+Tab', 'Tab']) {
      await page.keyboard.press(key);
      expect(await page.evaluate(() => !!document.activeElement?.closest('.ProseMirror [hidden]'))).toBe(false);
    }
    await caretAfter(page, 'Tělo je prohnuté');
    await page.keyboard.press('Enter');
    await paste(page, PICTURE);
    await expect(pictures(page)).toHaveCount(2);
    await page.keyboard.type('pod');
    await whole(page).click();
    await editorBox(page).focus();
    await page.keyboard.type('dál');
    await expect(line(page, 'poddál')).toBeVisible();
    await expect(pictures(page)).toHaveCount(2);
  },
);

test('typing after a pasted table at the end of a subchapter leaves the next name alone', tags, async ({ page }) => {
  await openEditor(page, `/chapters/${own.id}/edit`);
  await whole(page).click();
  await caretAfter(page, 'Tělo je prohnuté');
  await paste(page, '<table><tbody><tr><td>vloženo</td></tr></tbody></table>');
  await expect(line(page, 'vloženo')).toBeVisible();
  await page.keyboard.type('X');
  await expect(line(page, 'X')).toBeVisible();
  await expect(nextName(page)).toHaveText(own.subchapters[2]!);
});

test('after the pictures of a subchapter are deleted, typing stays in it', tags, async ({ page }) => {
  await openEditor(page, `/chapters/${own.id}/edit`);
  await whole(page).click();
  await caretAfter(page, 'Tělo je prohnuté');
  await paste(page, PICTURE);
  await expect(pictures(page)).toHaveCount(1);
  // The picture is stored meanwhile.
  await expect(pictures(page)).toHaveAttribute('src', /^blob:/);
  await pictures(page).click();
  await page.keyboard.press('Backspace');
  await expect(pictures(page)).toHaveCount(0);
  await page.keyboard.type('k');
  await expect(line(page, 'Tělo je prohnuté.')).toBeVisible();
  await expect(nextName(page)).toHaveText(own.subchapters[2]!);
  await expect(editorBox(page).locator('[data-bid="e2"]')).toHaveText(own.subchapters[1]!);
});

test('a click under the name of an empty subchapter gives its line', tags, async ({ page }) => {
  await openEditor(page, `/chapters/${own.id}/edit`);
  // The second subchapter emptied by the editor's own "select all", then its empty line taken away. No triple click:
  // what it selects right after another click differs between browsers and systems.
  await byPart(page).click();
  await choose(page, row(2));
  await emptySecond(page);
  const name = editorBox(page).locator('[data-bid="e2"]');
  for (const view of [whole, byPart]) {
    await view(page).click();
    if (view === byPart) await choose(page, row(2));
    await name.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const box = (await name.boundingBox())!;
    await page.mouse.click(box.x + 20, box.y + box.height + 4);
    await expect(endLine(page)).toHaveCount(1);
    await page.keyboard.type('řádek');
    await expect(line(page, 'řádek')).toBeVisible();
    await expect(name).toHaveText(own.subchapters[1]!);
    await expect(nextName(page)).toHaveText(own.subchapters[2]!);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(line(page, 'řádek')).toHaveCount(0);
  }
  // Low in the window, just above the bar with the buttons, the press may move the page: it still counts where it was.
  await whole(page).click();
  await name.evaluate((el) => {
    el.scrollIntoView({ block: 'end' });
    window.scrollBy(0, 100);
  });
  const low = (await name.boundingBox())!;
  await page.mouse.click(low.x + 20, low.y + low.height + 4);
  await expect(endLine(page)).toHaveCount(1);
  await page.keyboard.type('nízko');
  await expect(name).toHaveText(own.subchapters[1]!);
  await expect(nextName(page)).toHaveText(own.subchapters[2]!);
  await page.keyboard.press('ControlOrMeta+z');
  await byPart(page).click();
  await choose(page, row(2));
  // A double click there, or a click soon after another one: the same line, not a word of the next name.
  await name.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const box = (await name.boundingBox())!;
  await page.mouse.dblclick(box.x + 20, box.y + box.height + 4);
  await expect(endLine(page)).toHaveCount(1);
  await page.keyboard.type('dvakrát');
  await expect(name).toHaveText(own.subchapters[1]!);
  await expect(nextName(page)).toHaveText(own.subchapters[2]!);
});

test('a press for the menu under an empty subchapter selects nothing of the next name', tags, async ({ page }) => {
  await openEditor(page, `/chapters/${own.id}/edit`);
  await byPart(page).click();
  await choose(page, row(2));
  await emptySecond(page);
  const name = editorBox(page).locator('[data-bid="e2"]');
  for (const view of [whole, byPart]) {
    await view(page).click();
    if (view === byPart) await choose(page, row(2));
    // Ctrl+click opens the menu on a Mac; elsewhere it is a click, as Shift+click is everywhere.
    for (const press of [{ button: 'right' }, { modifiers: ['Control'] }, { modifiers: ['Shift'] }] as const) {
      await name.click();
      await name.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      const box = (await name.boundingBox())!;
      const [x, y] = [box.x + 40, box.y + box.height + 4];
      if ('button' in press) await page.mouse.click(x, y, press);
      else {
        await page.keyboard.down(press.modifiers[0]);
        await page.mouse.click(x, y);
        await page.keyboard.up(press.modifiers[0]);
      }
      await page.keyboard.press('Escape');
      await page.keyboard.type('řádek');
      await expect(line(page, 'řádek')).toHaveText('řádek');
      await expect(nextName(page)).toHaveText(own.subchapters[2]!);
      await page.keyboard.press('ControlOrMeta+z');
      await expect(line(page, 'řádek')).toHaveCount(0);
    }
  }
});

test('a subchapter without text moves as a whole when its name is cut', tags, async ({ page }) => {
  await openEditor(page, `/chapters/${own.id}/edit`);
  await byPart(page).click();
  await choose(page, row(2));
  await emptySecond(page);
  await whole(page).click();
  const name = (text: string) => editorBox(page).getByRole('heading', { name: text });
  await name(own.subchapters[1]!).click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.keyboard.press('ControlOrMeta+x');
  await expect(editorBox(page).getByRole('heading')).toHaveCount(2);
  await name(own.subchapters[0]!).click();
  await page.keyboard.press('Home');
  await page.keyboard.press('ControlOrMeta+v');
  await expect(name(own.subchapters[1]!)).toHaveAttribute('data-bid', 'e2');
  await expect(editorBox(page).getByRole('heading')).toHaveCount(3);
});

test('a name copied and pasted further down takes the typing', tags, async ({ page }) => {
  await openEditor(page, `/chapters/${own.id}/edit`);
  await whole(page).click();
  await line(page, own.subchapters[1]!).click({ clickCount: 3 });
  await page.keyboard.press('ControlOrMeta+c');
  await caretAfter(page, 'Dva hrboly.');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ControlOrMeta+v');
  await page.keyboard.type('X');
  await expect(editorBox(page).getByRole('heading', { name: `${own.subchapters[1]!}X` })).toBeVisible();
  await expect(line(page, 'Dva hrboly.')).toHaveText('Dva hrboly.');
});

test('a subchapter cut and pasted elsewhere keeps its id, and nothing stays behind', tags, async ({ page }) => {
  const last = own.subchapters[2]!;
  const name = (text: string) => editorBox(page).getByRole('heading', { name: text });
  await openEditor(page, `/chapters/${own.id}/edit`);
  await whole(page).click();
  // Subchapter 3, the one with a model of its own: from the start of its name to the end of its text.
  await name(last).click();
  await page.keyboard.press('Home');
  await line(page, 'Dva hrboly.').click({ modifiers: ['Shift'] });
  await page.keyboard.press('Shift+End');
  await page.keyboard.press('ControlOrMeta+x');
  await expect(name(last)).toHaveCount(0);
  await expect(editorBox(page).getByRole('heading')).toHaveCount(2);
  await name(own.subchapters[0]!).click();
  await page.keyboard.press('Home');
  await page.keyboard.press('ControlOrMeta+v');
  await expect(name(last)).toHaveAttribute('data-bid', 'e3');
  await expect(editorBox(page).getByRole('heading')).toHaveCount(3);
});

test('Delete on an empty line above a name leaves the caret at its place, out of the names', tags, async ({ page }) => {
  await openEditor(page, `/chapters/${own.id}/edit`);
  await whole(page).click();
  await caretAfter(page, 'Tělo je prohnuté');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Delete');
  await expect(endLine(page)).toHaveCount(1);
  await page.keyboard.press('Alt+ArrowRight');
  await expect(endLine(page)).toHaveCount(1);
  // What comes next is its own step of the history (Undo takes edits of half a second together).
  await page.waitForTimeout(600);
  await page.keyboard.type('zpět');
  await expect(line(page, 'zpět')).toHaveText('zpět');
  await expect(nextName(page)).toHaveText(own.subchapters[2]!);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(endLine(page)).toHaveCount(1);
  await page.keyboard.press('Backspace');
  await page.keyboard.type('!');
  await expect(line(page, 'Tělo je prohnuté.!')).toBeVisible();
  await expect(nextName(page)).toHaveText(own.subchapters[2]!);
});

/** A table ends the second subchapter: pasted over its text, and the line that came with it removed. */
async function tableEndsSecond(page: Page) {
  await switchTo(page, byPart(page));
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
      await switchTo(page, view(page));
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
  // Subchapter 1 has no model of its own: "Assign" goes to it. The list of the check opens only when asked, and of
  // several findings of one kind it may show the group only.
  const panel = page.getByRole('region', { name: t.check.title, exact: true });
  await panel.getByRole('button', { name: t.check.list }).click();
  const group = panel.getByRole('button', { name: /podkapitola bez modelu/ });
  if ((await group.count()) > 0 && (await group.getAttribute('aria-expanded')) === 'false') await group.click();
  await panel.getByRole('button', { name: t.check.assign }).first().click();
  await expect(line(page, 'Hlavice nese')).toBeVisible();
  await expect(line(page, 'Dva hrboly.')).toBeHidden();
  const its = page.locator('[data-row="e1"]');
  await expect(its).toBeInViewport();
  await expect(its).toBeFocused();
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
