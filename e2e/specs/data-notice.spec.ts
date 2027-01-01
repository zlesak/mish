// The notice about the data on learning at the first sign-in (AN-070, #1003): a student on a phone meets it after the
// cookie strip and before the offer of the tour, and it leads to the objection.
import { expect, test } from '@playwright/test';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';

test(
  'a new student is told about the data, then offered the tour (AN-070)',
  { tag: ['@stack'] },
  async ({ page, context }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await useSession(context, 'bart', { dataNotice: true });
    await page.goto('/dashboard');
    const notice = page.getByRole('region', { name: catalogText('study:notice.student.title') });
    const offer = page.getByRole('region', { name: catalogText('tour:offer.title') });
    const cookies = page.getByRole('button', { name: catalogText('shell:cookies.ok') });

    // One at a time: the cookie strip, the notice, the offer of the tour.
    await expect(cookies).toBeVisible();
    await expect(notice).toBeHidden();
    await expect(offer).toBeHidden();
    await cookies.click();
    await expect(notice).toBeVisible();
    await expect(offer).toBeHidden();
    await expect(page.getByRole('dialog')).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

    await notice.getByRole('link', { name: catalogText('study:notice.objectionLink') }).click();
    await expect(page).toHaveURL(/\/profile#learning-data$/);
    await expect(page.getByRole('checkbox', { name: catalogText('profile:data.objection.label') })).toBeVisible();

    // Looking is not objecting: the notice is there until it is put away.
    await page.goto('/dashboard');
    await expect(offer).toBeHidden();
    await notice.getByRole('button', { name: catalogText('study:notice.dismiss') }).click();
    await expect(offer).toBeVisible();
    await expect(notice).toBeHidden();
  },
);
