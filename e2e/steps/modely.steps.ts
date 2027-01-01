// Steps of features/modely.feature (M2-7). Texts by "<namespace>:<key>" of the cs catalogs (lib/texts.ts); files from
// e2e/fixtures/models (lib/models.ts). Each scenario uploads its own model under a unique name.
import { expect, type Page } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { apiAs } from '../lib/api';
import type { TestUser } from '../lib/keycloak';
import { AREAS, uploadModel } from '../lib/models';
import { chooseArea, modelRendered, showTexture } from '../lib/scene';
import { useSession } from '../lib/session';
import { catalogText, texts } from '../lib/texts';
import { test as base } from './prihlaseni.steps';

const test = base.extend<{ model: { id: string; name: string } }>({
  // Playwright reads the fixture's dependencies from the destructuring pattern; this one has none.
  // eslint-disable-next-line no-empty-pattern
  model: async ({}, use) => use({ id: '', name: '' }),
});
export { test };

const { Given, When, Then } = createBdd(test);
const h1 = (page: Page) => page.getByRole('heading', { level: 1 });
const uniqueName = (what: string) => `${what} ${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;

const upload = (publish: boolean) =>
  async function ({ page, model }: { page: Page; model: { id: string; name: string } }) {
    model.name = uniqueName(publish ? 'Koule publikovaná' : 'Koule koncept');
    model.id = await uploadModel(page, { name: model.name, publish });
  };
When('nahraje model z OBJ, JPG a CSV a publikuje ho', upload(true));
Given('nahraje model z OBJ, JPG a CSV jako koncept', upload(false));

Then(
  'detail modelu ukazuje stav {string} a {int} pojmenované oblasti',
  async ({ page }, state: string, areas: number) => {
    await expect(page.getByText(catalogText(state), { exact: true }).first()).toBeVisible();
    await expect(page.getByText(new RegExp(`${areas} pojmenované oblasti`))).toBeVisible();
  },
);

const listed = (page: Page, name: string) => page.getByRole('link', { name, exact: true });
async function searchListing(page: Page, name: string) {
  await page.goto(`/models?q=${encodeURIComponent(name)}`);
  await expect(h1(page)).toHaveText(texts.models.page.title);
  await expect(page.getByRole('status').filter({ hasText: /^(\d+ model|Žádný model$)/ })).toBeVisible();
}
Then('model je ve výpisu modelů', async ({ page, model }) => {
  await searchListing(page, model.name);
  await expect(listed(page, model.name)).toBeVisible();
});
Then('model není ve výpisu modelů', async ({ page, model }) => {
  await searchListing(page, model.name);
  await expect(page.getByText(texts.models.list.noMatch.title)).toBeVisible();
  await expect(listed(page, model.name)).toHaveCount(0);
});

When('se přihlásí uživatel {string} a otevře ten model', async ({ page, context, model }, user: TestUser) => {
  // Another user in this browser context: the warm-up session of that user replaces the current one.
  await context.clearCookies();
  await useSession(context, user);
  await page.goto(`/models/${model.id}`);
  await expect(page.getByRole('button', { name: new RegExp(user, 'i') })).toBeVisible();
});

Then('vidí model ve 3D scéně', async ({ page, model, browserName }) => {
  await expect(h1(page)).toHaveText(model.name);
  // Firefox on a Linux runner has no WebGL 2: the viewer shows its fallback with the area list (lib/scene.ts, W14).
  if (browserName === 'firefox') return;
  await modelRendered(page);
});

Then('nevidí, kde se model používá', async ({ page }) => {
  // model.read-usage is teachers' and admins' only: a student gets neither the section nor its request.
  await expect(page.getByRole('heading', { name: texts.models.detail.usage.title })).toHaveCount(0);
});

Then('přepne na texturu {string}', async ({ page }, name: string) => {
  await showTexture(page, new RegExp(name), texts.viewer.textures.label);
});

Then('vybere oblast {string}', async ({ page }, area: string) => {
  expect(AREAS).toContain(area);
  await chooseArea(page, texts.viewer.areas.label, area);
  await expect(page.getByText(catalogText('viewer:areas.selected').replace('{name}', area))).toBeVisible();
});

Then('vidí stránku {string}', async ({ page }, title: string) => {
  await expect(h1(page)).toHaveText(catalogText(title));
});

Then('detail nenabízí úpravy, publikování ani smazání', async ({ page, model }) => {
  await expect(h1(page)).toHaveText(model.name);
  for (const name of [texts.models.detail.edit, texts.models.detail.publish, texts.models.detail.delete])
    await expect(
      page.getByRole('main').getByRole(name === texts.models.detail.edit ? 'link' : 'button', { name, exact: true }),
    ).toHaveCount(0);
});

Then('stránka úprav modelu jí řekne, že model upraví jen vlastník nebo správce', async ({ page, model }) => {
  await page.goto(`/models/${model.id}/edit`);
  await expect(page.getByText(texts.models.edit.notOwner.text)).toBeVisible();
  await expect(page.getByRole('button', { name: texts.models.form.publish })).toHaveCount(0);
});

Then('server jí publikování odmítne s hláškou {string}', async ({ page, model }, message: string) => {
  // The UI hides the button (hiding is not protection, AUTH-012): this page is made to believe dana owns the model by
  // rewriting the detail response, so the real server decides the publish – and refuses it (D1, permissions.yaml).
  await page.route(`**/api/models/${model.id}`, async (route) => {
    const authorization = route.request().headers().authorization ?? '';
    const token = authorization.replace(/^Bearer /, '');
    const sub = (JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as { sub: string }).sub;
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), ownerId: sub } });
  });
  await page.goto(`/models/${model.id}`);
  const publish = page.getByRole('button', { name: texts.models.detail.publish, exact: true });
  const answer = page.waitForResponse((r) => r.url().endsWith(`/api/models/${model.id}/publish`));
  await publish.click();
  expect((await answer).status()).toBe(403);
  // The rewritten ownerId also mounts the "Problémové oblasti" panel (AN-5), whose own call is refused with the same
  // message in its own alert: the one of the publish action is the page's first (above the sections).
  await expect(
    page
      .getByRole('alert')
      .filter({ hasText: catalogText(message) })
      .first(),
  ).toBeVisible();
});

// PV-14 (#296, MOD-034): the orientation in the real edit form; what the server stored is read through the API as alice.
async function saveEdit(page: Page, name: string) {
  const saved = page.waitForResponse((r) => r.request().method() === 'PUT' && /\/api\/models\/[^/]+$/.test(r.url()));
  await page.getByRole('button', { name: texts.models.form.saveDraft, exact: true }).click();
  expect((await saved).status()).toBe(202);
  await expect(h1(page)).toHaveText(name, { timeout: 60_000 });
}
async function storedOrientation(id: string): Promise<unknown> {
  const api = await apiAs('alice');
  try {
    const response = await api.get(`/api/models/${id}`);
    if (!response.ok()) throw new Error(`model: ${response.status()} ${await response.text()}`);
    return ((await response.json()) as { orientation?: unknown }).orientation;
  } finally {
    await api.dispose();
  }
}

When(
  'v úpravách modelu nastaví orientaci dopředu {string} a nahoru {string} a uloží',
  async ({ page, model }, front: string, up: string) => {
    await page.goto(`/models/${model.id}/edit`);
    await expect(page.getByText(texts.models.form.orientation.none)).toBeVisible();
    await page.getByRole('button', { name: texts.models.form.orientation.set }).click();
    await page.getByRole('combobox', { name: texts.models.form.orientation.up }).selectOption(up);
    await page.getByRole('combobox', { name: texts.models.form.orientation.front }).selectOption(front);
    await saveEdit(page, model.name);
  },
);

Then('model má orientaci dopředu {string} a nahoru {string}', async ({ model }, front: string, up: string) => {
  expect(await storedOrientation(model.id)).toEqual({ front, up });
});

When('v úpravách modelu orientaci smaže a uloží', async ({ page, model }) => {
  await page.goto(`/models/${model.id}/edit`);
  await page.getByRole('button', { name: texts.models.form.orientation.clear }).click();
  await expect(page.getByText(texts.models.form.orientation.none)).toBeVisible();
  await saveEdit(page, model.name);
});

Then('model nemá orientaci', async ({ model }) => {
  expect(await storedOrientation(model.id)).toBeNull();
});

/** The detail's viewer with its view cube opened (#302: it starts folded); false where the browser has no WebGL 2. */
async function openDetailCube(page: Page, id: string, browserName: string): Promise<boolean> {
  await page.goto(`/models/${id}`);
  if (browserName === 'firefox') return false;
  await modelRendered(page);
  await page.getByRole('button', { name: texts.viewer.controls.cubeShow }).click();
  return true;
}
/** The view `axis` ("−X") of the cube by the name it has: "Zepředu (anterior), Ant". */
const namedView = (page: Page, name: string, axis: string) =>
  page.locator(`button[data-view="${axis.replace('−', '-').toLowerCase()}"][aria-label="${name}"]`);

Then(
  'kostka pohledů v detailu modelu pojmenuje pohled z {string} {string}',
  async ({ page, model, browserName }, axis: string, name: string) => {
    if (!(await openDetailCube(page, model.id, browserName))) return;
    await expect(namedView(page, name, axis)).toHaveCount(1);
  },
);

Then(
  'kostka pohledů v detailu modelu nepojmenuje žádný pohled {string}',
  async ({ page, model, browserName }, name: string) => {
    await page.goto(`/models/${model.id}`);
    if (browserName === 'firefox') return;
    await modelRendered(page);
    // #1001: without an orientation there is no cube, only the way back to the default view.
    await expect(page.getByRole('button', { name: texts.viewer.controls.reset }).first()).toBeAttached();
    await expect(page.locator('button[data-view]')).toHaveCount(0);
    await expect(page.getByRole('button', { name })).toHaveCount(0);
  },
);
