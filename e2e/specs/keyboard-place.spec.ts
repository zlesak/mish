// The keyboard keeps its place (#874): after "Zůstat" in the question about leaving, in the viewer on a phone, and after
// a chapter of a course was dragged. Safari focuses nothing that is pressed, so these run in WebKit too.
import { expect, test, type Page } from '@playwright/test';
import { apiAs, createChapterViaApi, deleteChapterViaApi } from '../lib/api';
import { deleteCourseViaApi } from '../lib/courses';
import { seedGroup } from '../lib/groups';
import { hasWebGL2 } from '../lib/scene';
import { readSeed } from '../lib/seed';
import { useSession } from '../lib/session';

const tags = { tag: ['@cross-browser', '@stack'] };

test.beforeEach(async ({ context }) => useSession(context, 'alice'));

test('"Zůstat" returns the keyboard to the link that was pressed', tags, async ({ page }) => {
  const api = await apiAs('alice');
  const group = await seedGroup(api, `klávesnice ${test.info().project.name} ${Date.now()}`);
  try {
    await page.goto(`/courses/groups/${group.id}`);
    await page.getByRole('textbox', { name: /Název/ }).fill('rozepsaný název');
    const question = page.getByRole('alertdialog');
    for (const link of [
      page.getByRole('main').locator('a[href="/courses/groups"]').last(),
      page.getByRole('banner').locator('a[href="/"]').first(),
    ]) {
      await link.click();
      await question.getByRole('button', { name: 'Zůstat' }).click();
      await expect(question).toBeHidden();
      await expect(link).toBeFocused();
    }
  } finally {
    await api.delete(`/api/groups/${group.id}`);
    await api.dispose();
  }
});

/** What has the keyboard, by where it is seen: `[y, x]`. */
const seenAt = (page: Page) =>
  page.evaluate(() => {
    const { x, y } = document.activeElement!.getBoundingClientRect();
    return [Math.round(y + window.scrollY), Math.round(x)] as const;
  });

test(
  'the viewer on a phone: Tab follows what is seen, and turning the phone keeps the place',
  tags,
  async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/chapters/${readSeed().chapter}`);
    test.skip(!(await hasWebGL2(page)), 'the viewer needs WebGL 2');
    await page.locator('[data-rendered-model]').waitFor();
    const dock = page.locator('[data-viewer-dock]');
    const choice = dock.locator('[data-panel-toggle] button');
    await choice.click();
    await dock.getByRole('button', { name: 'Zobrazit vzhled' }).click();
    await choice.click();
    await dock.getByRole('button', { name: 'Zobrazit ovládání modelu' }).click();
    // Off the bar: the tooltip of a button under a resting mouse would take the first Escape.
    await page.mouse.move(0, 0);
    await choice.focus();
    // Option+Tab is the key that reaches every control in Safari.
    const tab = test.info().project.name === 'webkit' ? 'Alt+Tab' : 'Tab';
    let last = await seenAt(page);
    // The choice, the icons of the bar, then what is open below it.
    for (let step = 0; step < 9; step++) {
      await page.keyboard.press(tab);
      // The help opens with the keyboard on its button; closed, so that the next Tab goes on through the page.
      const help = dock.getByRole('button', { name: 'Nápověda k ovládání' });
      if (await help.evaluate((button) => button === document.activeElement)) {
        // Open first: an Escape before that closes nothing.
        await expect(help).toHaveAttribute('aria-expanded', 'true');
        await page.keyboard.press('Escape');
        await expect(help).toHaveAttribute('aria-expanded', 'false');
      }
      const next = await seenAt(page);
      expect(next[0] > last[0] || (next[0] === last[0] && next[1] > last[1]), `step ${step}: ${last} → ${next}`).toBe(
        true,
      );
      last = next;
    }
    const used = [
      choice,
      dock.getByRole('button', { name: 'Přiblížit' }),
      dock.getByRole('button', { name: /vzhled/ }),
    ];
    for (const control of used) {
      await control.focus();
      for (const [width, height] of [
        [844, 390],
        [390, 844],
        [844, 390],
        [390, 844],
      ] as const) {
        await page.setViewportSize({ width, height });
        await expect(control).toBeFocused();
      }
    }
  },
);

test('the first press after a chapter was dragged works', tags, async ({ page }) => {
  const api = await apiAs('alice');
  const chapters: { id: string; version: number }[] = [];
  const names = ['první', 'druhá'].map((name) => `${name} ${test.info().project.name} ${Date.now()}`);
  let courseId = '';
  try {
    for (const name of names) chapters.push(await createChapterViaApi(api, { name, modelId: readSeed().model! }));
    const created = await api.post('/api/courses', {
      data: { name: `tažení ${names[0]}`, chapterIds: chapters.map((chapter) => chapter.id) },
    });
    courseId = ((await created.json()) as { id: string }).id;
    await page.goto(`/courses/${courseId}/edit`);
    const rows = page.getByRole('list', { name: /Kapitoly/ }).getByRole('listitem');
    const order = rows.locator('p:first-of-type');
    await expect(order).toHaveText(names);
    const from = (await order.nth(0).boundingBox())!;
    const to = (await order.nth(1).boundingBox())!;
    await page.mouse.move(from.x + 5, from.y + 5);
    await page.mouse.down();
    await page.mouse.move(to.x + 10, to.y + 10, { steps: 10 });
    await page.mouse.up();
    await expect(order).toHaveText([names[1]!, names[0]!]);
    await rows.nth(0).getByRole('button', { name: /dolů/ }).click();
    await expect(order).toHaveText(names);
  } finally {
    if (courseId) await deleteCourseViaApi(api, courseId);
    for (const chapter of chapters) await deleteChapterViaApi(api, chapter);
    await api.dispose();
  }
});
