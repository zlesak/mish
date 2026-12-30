// #863: the page of a group – name and join code beside each other from a tablet up, members below, as wide as the
// overview – and the dialogs of a new group and of "Zapsat se kódem" with a real keyboard. Nothing is stored.
import { expect, test } from '@playwright/test';
import { box, expectAsWideAsOverview } from '../lib/layout';
import { readSeed } from '../lib/seed';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';

test.beforeEach(async ({ context }) => {
  await useSession(context, 'alice');
});

const tags = { tag: ['@courses', '@stack'] };

for (const [width, height, beside] of [
  [1280, 800, true],
  [768, 1024, true],
  [390, 844, false],
] as const) {
  test(`the cards of a group at ${width} px`, tags, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(`/courses/groups/${readSeed().group!}`);
    const card = (id: string) => page.locator(`section[aria-labelledby="group-${id}"]`);
    await expect(card('members')).toBeVisible();
    const [edit, code, members] = [await box(card('edit')), await box(card('code')), await box(card('members'))];
    if (beside) {
      expect(Math.abs(code.y - edit.y)).toBeLessThanOrEqual(1);
      expect(code.x).toBeGreaterThan(width / 2);
      expect(Math.abs(members.width - (code.x + code.width - edit.x))).toBeLessThanOrEqual(1);
    } else {
      expect(code.y).toBeGreaterThan(edit.y + edit.height);
      expect(Math.abs(members.width - edit.width)).toBeLessThanOrEqual(1);
    }
    expect(members.y).toBeGreaterThan(Math.max(edit.y + edit.height, code.y + code.height));
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });
}

for (const width of [1280, 1440]) {
  test(`the page of a group is as wide as the overview at ${width} px`, tags, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await expectAsWideAsOverview(page, `/courses/groups/${readSeed().group!}`, 'main section');
  });
}

test('the dialog of a new group: Escape, a press outside, Enter', tags, async ({ page }) => {
  await page.route(/\/api\/groups$/, (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({
          status: 403,
          contentType: 'application/problem+json',
          json: { type: 'about:blank', title: 'x', status: 403, code: 'NOT_PERMITTED' },
        })
      : route.fallback(),
  );
  await page.goto('/courses/groups');
  const open = page.getByRole('button', { name: catalogText('groups:list.create.open') }).first();
  const dialog = page.getByRole('dialog', { name: catalogText('groups:list.create.title') });
  const name = dialog.getByRole('textbox', { name: catalogText('groups:list.create.name') });
  const question = page.getByRole('alertdialog', { name: catalogText('groups:list.leave.title') });
  await open.click();
  await expect(name).toBeFocused();
  await page.mouse.click(5, 5);
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
  await open.click();
  await name.fill('Skupina (e2e)');
  for (const leave of [() => page.keyboard.press('Escape'), () => page.mouse.click(5, 5)]) {
    await leave();
    await question.getByRole('button', { name: catalogText('groups:list.leave.stay') }).click();
    await expect(name).toHaveValue('Skupina (e2e)');
  }
  await name.press('Enter');
  await expect(dialog.getByRole('alert')).toHaveText(catalogText('errors:NOT_PERMITTED'));
});

test('Back closes the dialog opened by its button, and the list stays', tags, async ({ page }) => {
  await page.goto('/courses/groups');
  await expect(page.getByRole('heading', { level: 1, name: catalogText('groups:list.title') })).toBeVisible();
  await page.goto('/courses');
  const open = page.locator('[data-tour="courses-join"]');
  const dialog = page.getByRole('dialog', { name: catalogText('groups:join.title') });
  await open.click();
  await expect(dialog.getByRole('textbox')).toBeFocused();
  await page.goBack();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/courses$/);
  await expect(open).toBeFocused();
  // Closed by Escape: the next Back leaves the list.
  await open.click();
  await expect(dialog.getByRole('textbox')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL(/\/courses\/groups$/);
});

test('a search still being typed stays with the list under the dialog', tags, async ({ page }) => {
  await page.goto('/courses');
  const open = page.locator('[data-tour="courses-join"]');
  await expect(open).toBeVisible();
  const dialog = page.getByRole('dialog', { name: catalogText('groups:join.title') });
  const search = page.getByRole('searchbox');
  await search.fill('Uk');
  await open.click();
  await expect(dialog.getByRole('textbox')).toBeFocused();
  await expect(page).toHaveURL(/\/courses\?q=Uk$/);
  await page.goBack();
  await expect(dialog).toBeHidden();
  await expect(search).toHaveValue('Uk');
  await page.goBack();
  await expect(page).toHaveURL(/\/courses$/);
  await expect(dialog).toBeHidden();
});

test(
  '"/courses/join" is the list with the dialog; closing leaves "/courses" with no extra step',
  tags,
  async ({ page }) => {
    await page.goto('/courses/groups');
    await expect(page.getByRole('heading', { level: 1, name: catalogText('groups:list.title') })).toBeVisible();
    await page.goto('/courses/join');
    const dialog = page.getByRole('dialog', { name: catalogText('groups:join.title') });
    await expect(dialog.getByRole('textbox')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/\/courses$/);
    await expect(page.locator('[data-tour="courses-join"]')).toBeFocused();
    await page.goBack();
    await expect(page).toHaveURL(/\/courses\/groups$/);
  },
);
