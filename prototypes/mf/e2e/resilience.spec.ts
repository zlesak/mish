import { expect, test } from '@playwright/test';
import { writeResult } from './lib';

// MF-06: an unreachable remote does not take the shell (or the other remote) down.
test('unreachable remoteEntry shows a message, shell and other remote keep working', async ({ page }) => {
  await page.route('**/remotes/chapters/remoteEntry.js', (r) => r.abort());
  await page.goto('/chapters');
  const alert = page.getByRole('alert');
  await expect(alert).toBeVisible({ timeout: 30_000 });
  const message = await alert.textContent();
  await page.getByRole('navigation').getByRole('link', { name: 'Modely' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Modely' })).toBeVisible();
  writeResult('resilience', { chaptersRemoteBlocked: true, shellMessage: message, modelsStillWorks: true });
});
