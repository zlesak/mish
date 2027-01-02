// #1061 (AUTH-028): the administrator finds a person and sees what they own. carol (admin) searches for alice by login,
// opens her page (a link to her chapter, the guide), on a desktop and at 320 px, with axe and without a scroll sideways.
// The same for the summary of use and its download (AN-071).
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { apiAs, createChapterViaApi, createModelViaApi, deleteChapterViaApi } from '../lib/api';
import { settle } from '../lib/routes';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

async function accessible(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test('carol finds alice and reaches what she owns', { tag: ['@a11y', '@stack'] }, async ({ page, context }) => {
  test.setTimeout(180_000);
  const alice = await apiAs('alice');
  let chapter: { id: string; version: number } | undefined;
  try {
    const modelId = await createModelViaApi(alice, { name: `Model osoby ${Date.now()}`, publish: true });
    const name = `Kapitola s velmi dlouhým názvem ${'nepřerušované'.repeat(6)} ${randomUUID().slice(0, 8)}`;
    chapter = await createChapterViaApi(alice, { name, modelId });

    await useSession(context, 'carol');
    for (const size of [
      { width: 1280, height: 800 },
      { width: 320, height: 720 },
    ]) {
      await page.setViewportSize(size);
      await page.goto('/people');
      await settle(page);
      await page.getByRole('searchbox', { name: catalogText('people:list.search') }).fill('alice');
      const person = page.getByRole('link', { name: /\(alice\)$/ });
      await expect(person).toBeVisible();
      await accessible(page);
      await person.press('Enter');
      await settle(page);
      await expect(page.getByRole('link', { name })).toHaveAttribute('href', `/chapters/${chapter.id}`);
      await expect(page.getByRole('link', { name: catalogText('people:person.guide') })).toHaveAttribute(
        'href',
        '/help/teacher-leaving',
      );
      await accessible(page);
    }
  } finally {
    if (chapter) await deleteChapterViaApi(alice, chapter);
    await alice.dispose();
  }
});

test('carol reads the summary of use and downloads it', { tag: ['@a11y', '@stack'] }, async ({ page, context }) => {
  await useSession(context, 'carol');
  for (const size of [
    { width: 1280, height: 800 },
    { width: 320, height: 720 },
  ]) {
    await page.setViewportSize(size);
    await page.goto('/use-summary');
    await settle(page);
    await expect(page.getByRole('heading', { level: 1, name: catalogText('usage:title') })).toBeVisible();
    const download = page.getByRole('button', { name: catalogText('usage:download') });
    await expect(download).toBeVisible();
    await accessible(page);
    const file = page.waitForEvent('download');
    await download.click();
    expect((await file).suggestedFilename()).toMatch(/^mish-souhrn-uzivani-\d{4}-\d{2}-\d{2}\.csv$/);
  }
});
