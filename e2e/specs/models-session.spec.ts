// Session ended during an upload (M2-7 Done, W10 open point 7, #44): the upload gets 401, the token refresh is refused
// (invalid_grant: Keycloak ended the session), the shell's dialog asks to sign in again in a popup, and after it the
// upload is repeated with the same Idempotency-Key; the form keeps the name and every picked file. Keycloak's end of
// the session is simulated at the token endpoint only; the re-login itself is the real popup flow against the stack.
import { expect, test, type Request } from '@playwright/test';
import { signIn } from '../lib/keycloak';
import { allModelFiles, expectFilesClean, fileInput, fileRow } from '../lib/models';
import { useSession } from '../lib/session';
import { texts } from '../lib/texts';

test(
  'session expiry during an upload: dialog W10, re-login, the form and the picked files stay',
  { tag: ['@models', '@stack', '@cross-browser'] },
  async ({ page, context }) => {
    test.setTimeout(120_000);
    await useSession(context, 'alice');
    await page.goto('/models/novy');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.models.create.title);
    const name = 'Koule po vypršení přihlášení';
    await page.getByRole('textbox', { name: texts.models.form.name }).fill(name);

    // The first upload is refused as unauthenticated and the refresh that follows is refused by "Keycloak".
    const uploadKeys: string[] = [];
    let refusedUpload = false;
    await page.route('**/api/models/uploads', async (route) => {
      uploadKeys.push(route.request().headers()['idempotency-key'] ?? '');
      if (refusedUpload) return route.continue();
      refusedUpload = true;
      await route.fulfill({
        status: 401,
        contentType: 'application/problem+json',
        body: JSON.stringify({
          type: '/problems/unauthorized',
          title: 'Unauthorized',
          status: 401,
          code: 'UNAUTHENTICATED',
        }),
      });
    });
    let refusedRefresh = false;
    const isRefresh = (request: Request) => /grant_type=refresh_token/.test(request.postData() ?? '');
    await context.route('**/protocol/openid-connect/token', async (route) => {
      if (refusedRefresh || !isRefresh(route.request())) return route.continue();
      refusedRefresh = true;
      await route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"invalid_grant"}' });
    });

    const [first, ...others] = allModelFiles();
    await fileInput(page).setInputFiles([first!]);
    const dialog = page.getByRole('alertdialog', { name: texts.shell.session.expiredTitle });
    await expect(dialog).toBeVisible();
    // While the dialog is open the page stays: name and the picked file are still in the form.
    await expect(page.getByRole('textbox', { name: texts.models.form.name })).toHaveValue(name);
    await expect(fileRow(page, first!.name)).toBeVisible();

    const popupPromise = context.waitForEvent('page');
    await dialog.getByRole('button', { name: texts.shell.session.signInAgain }).click();
    const popup = await popupPromise;
    // Keycloak's SSO session is alive (only the refresh was refused), so the popup usually completes by itself; if
    // Keycloak asks, sign in there.
    const closed = popup.waitForEvent('close').then(() => 'closed' as const);
    const form = popup
      .locator('#username')
      .waitFor({ timeout: 30_000 })
      .then(
        () => 'form' as const,
        () => 'closed' as const, // the popup closed before Keycloak showed its form
      );
    if ((await Promise.race([closed, form])) === 'form') await signIn(popup, 'alice');
    await expect(dialog).toHaveCount(0);

    await expectFilesClean(page, [first!.name]);
    expect(refusedRefresh).toBe(true);
    // The repeat after the re-login is the same upload: the same Idempotency-Key, no second stored file.
    expect(uploadKeys.length).toBeGreaterThanOrEqual(2);
    expect(new Set(uploadKeys).size).toBe(1);

    // The form goes on as if nothing happened: more files, then saving works.
    await fileInput(page).setInputFiles(others);
    await expectFilesClean(
      page,
      others.map((f) => f.name),
    );
    await expect(page.getByRole('textbox', { name: texts.models.form.name })).toHaveValue(name);
    await page.getByRole('button', { name: texts.models.form.saveDraft }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(name, { timeout: 60_000 });
  },
);
