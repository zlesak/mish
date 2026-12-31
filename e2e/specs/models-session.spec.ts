// Session ended during an upload (M2-7 Done, W10 open point 7, #44): the upload gets 401, the token refresh is refused
// (invalid_grant: Keycloak ended the session), the shell's dialog asks to sign in again in a popup, and after it the
// upload is repeated with the same Idempotency-Key; the form keeps the name and every picked file. Keycloak's end of
// the session is simulated at the token endpoint only; the re-login itself is the real popup flow against the stack.
// Another person signing in there starts the page over, on their overview. Signing out in one tab ends the other tabs,
// and with unsaved changes it asks first.
import { expect, test, type BrowserContext, type Request } from '@playwright/test';
import { apiAs, createChapterViaApi } from '../lib/api';
import { signIn } from '../lib/keycloak';
import { draftKeys } from '../lib/local-draft';
import { allModelFiles, expectFilesClean, fileInput, pickFiles, fileRow } from '../lib/models';
import { readSeed } from '../lib/seed';
import { expectSignedIn, signInFromShell, useSession } from '../lib/session';
import { texts } from '../lib/texts';
import { waitOutUploadLimit } from '../lib/upload-limit';

/** "Keycloak" refuses the next token refresh: the session of the page ends. */
async function refuseNextRefresh(context: BrowserContext): Promise<() => boolean> {
  let refused = false;
  const isRefresh = (request: Request) => /grant_type=refresh_token/.test(request.postData() ?? '');
  await context.route('**/protocol/openid-connect/token', async (route) => {
    if (refused || !isRefresh(route.request())) return route.continue();
    refused = true;
    await route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"invalid_grant"}' });
  });
  return () => refused;
}

test(
  'session expiry during an upload: dialog W10, re-login, the form and the picked files stay',
  { tag: ['@models', '@stack', '@cross-browser'] },
  async ({ page, context }) => {
    test.setTimeout(120_000);
    await useSession(context, 'alice');
    await waitOutUploadLimit(page);
    await page.goto('/models/new');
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
    const refusedRefresh = await refuseNextRefresh(context);

    const [first, ...others] = allModelFiles();
    await pickFiles(fileInput(page), [first!]);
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
    expect(refusedRefresh()).toBe(true);
    // The repeat after the re-login is the same upload: the same Idempotency-Key, no second stored file.
    expect(uploadKeys.length).toBeGreaterThanOrEqual(2);
    expect(new Set(uploadKeys).size).toBe(1);

    // The form goes on as if nothing happened: more files, then saving works.
    await pickFiles(fileInput(page), others);
    await expectFilesClean(
      page,
      others.map((f) => f.name),
    );
    await expect(page.getByRole('textbox', { name: texts.models.form.name })).toHaveValue(name);
    await page.getByRole('button', { name: texts.models.form.saveDraft }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(name, { timeout: 60_000 });
  },
);

test(
  'another person signs in at the re-login: the page starts over on their overview, nothing of the form stays',
  { tag: ['@models', '@stack', '@cross-browser'] },
  async ({ page, context }) => {
    test.setTimeout(120_000);
    await useSession(context, 'alice');
    await page.goto('/models/new');
    await page.getByRole('textbox', { name: texts.models.form.name }).fill('Rozepsaný model');
    await page.route('**/api/models/uploads', (route) =>
      route.fulfill({
        status: 401,
        contentType: 'application/problem+json',
        body: JSON.stringify({
          type: '/problems/unauthorized',
          title: 'Unauthorized',
          status: 401,
          code: 'UNAUTHENTICATED',
        }),
      }),
    );
    await refuseNextRefresh(context);
    await pickFiles(fileInput(page), [allModelFiles()[0]!]);
    const dialog = page.getByRole('alertdialog', { name: texts.shell.session.expiredTitle });
    await expect(dialog).toBeVisible();

    // A question whether to leave would be a browser dialog (Chromium asks listeners in the order they were added).
    let asked = 0;
    page.on('dialog', (question) => {
      asked++;
      void question.dismiss();
    });
    // Keycloak has forgotten the first person, so its form is shown in the popup.
    await context.clearCookies();
    const popupPromise = context.waitForEvent('page');
    await dialog.getByRole('button', { name: texts.shell.session.signInAgain }).click();
    const popup = await popupPromise;
    // The app closes the popup as soon as Keycloak sends it back, possibly before the helper has seen that address.
    // Any failure with the popup still open (a rejected password, no form) stays a failure.
    await signIn(popup, 'bart').catch((error: unknown) => {
      if (!popup.isClosed()) throw error;
    });

    // The form has unsaved changes, and still nobody is asked whether to leave.
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.shell.nav.dashboard);
    await expectSignedIn(page, 'bart');
    await expect(page.getByRole('textbox', { name: texts.models.form.name })).toHaveCount(0);
    expect(asked).toBe(0);
  },
);

test(
  'signing out in one tab ends the other one: start page, signed out, no question, no draft left',
  { tag: ['@auth', '@stack', '@cross-browser'] },
  async ({ page, context }) => {
    test.setTimeout(120_000);
    // A sign-in of its own, not the warm-up session: signing out ends the session in Keycloak.
    await signInFromShell(page, 'alice');

    const editor = await context.newPage();
    let asked = 0;
    editor.on('dialog', (question) => {
      asked++;
      void question.dismiss();
    });
    await editor.goto('/chapters/new');
    const name = editor.getByRole('textbox', { name: new RegExp(`^${texts.chapters.editor.basics.name}`) });
    // Touched by the user first: without that the browser asks nobody whether to leave.
    await name.click();
    await name.fill('Rozepsaná kapitola');
    await expect.poll(() => draftKeys(editor), { timeout: 20_000 }).toHaveLength(1);
    // Typed since the last write: still due when the sign-out comes.
    await name.fill('Rozepsaná kapitola, pokračování');
    await expect(name).toHaveValue('Rozepsaná kapitola, pokračování');
    // The editor's guard is up: leaving would ask.
    expect(await editor.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);

    await page.getByRole('button', { name: /alice/i }).click();
    await page.getByRole('menuitem', { name: texts.shell.account.signOut }).click();

    await expect.poll(() => new URL(editor.url()).pathname).toBe('/');
    await expect(editor.getByRole('banner').getByRole('link', { name: texts.shell.account.signIn })).toBeVisible();
    await expect(name).toHaveCount(0);
    const values = await editor
      .locator('input, textarea')
      .evaluateAll((fields) => fields.map((f) => (f as HTMLInputElement).value));
    expect(values.filter((value) => value.includes('Rozepsaná'))).toEqual([]);
    expect(asked).toBe(0);
    // Neither database is there, and a late write would have shown by now.
    await editor.waitForTimeout(6_000);
    const databases = await editor.evaluate(async () => (await indexedDB.databases()).map((db) => db.name));
    expect(databases.filter((db) => db?.startsWith('mish-'))).toEqual([]);
    expect(new URL(page.url()).search).toBe('');
  },
);

test(
  'signing out with unsaved changes asks first: "stay" keeps everything and the form saves',
  { tag: ['@auth', '@stack', '@cross-browser'] },
  async ({ page }) => {
    test.setTimeout(120_000);
    // A sign-in of its own: the second half of the scenario ends the session in Keycloak.
    await signInFromShell(page, 'alice');
    let asked = 0;
    page.on('dialog', (question) => {
      asked++;
      void question.dismiss();
    });
    // A chapter that can be saved: a new one without a model and content is refused.
    const api = await apiAs('alice');
    const chapter = await createChapterViaApi(api, { name: 'Kapitola před odhlášením', modelId: readSeed().model! });
    await api.dispose();
    await page.goto(`/chapters/${chapter.id}/edit`);
    const name = page.getByRole('textbox', { name: new RegExp(`^${texts.chapters.editor.basics.name}`) });
    await name.click();
    await name.fill('Kapitola uložená po zůstání');
    await expect.poll(() => draftKeys(page), { timeout: 20_000 }).toHaveLength(1);

    const signOut = async () => {
      await page.getByRole('button', { name: /alice/i }).click();
      await page.getByRole('menuitem', { name: texts.shell.account.signOut }).click();
    };
    await signOut();
    const question = page.getByRole('alertdialog', { name: texts.shell.account.signOutAsk.title });
    await expect(question).toContainText(texts.shell.account.signOutAsk.unsaved);
    await question.getByRole('button', { name: texts.shell.account.signOutAsk.stay }).click();
    await expect(question).toHaveCount(0);
    await expect(name).toHaveValue('Kapitola uložená po zůstání');
    expect(await draftKeys(page)).toHaveLength(1);
    await page.getByRole('button', { name: texts.chapters.editor.actions.saveDraft }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Kapitola uložená po zůstání', {
      timeout: 30_000,
    });

    // Changed again, and this time signed out: the app has asked, the browser does not ask again.
    await page.goto(`/chapters/${chapter.id}/edit`);
    await name.click();
    await name.fill('Neuložená změna');
    await signOut();
    await question.getByRole('button', { name: texts.shell.account.signOut }).click();
    await expect.poll(() => new URL(page.url()).pathname).toBe('/');
    await expect(page.getByRole('banner').getByRole('link', { name: texts.shell.account.signIn })).toBeVisible();
    expect(asked).toBe(0);
  },
);
