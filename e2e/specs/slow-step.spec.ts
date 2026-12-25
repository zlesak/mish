// #821: a step to a page whose code is not here yet says so within a moment, with the old page left as it was; a page
// whose code is here comes with no sign and no loading page. The listing of models stands for every part of the
// application: the sign is the shell's. No stack is needed: the sign-in and the API are answered by the test.
import { expect, test, type Page } from '@playwright/test';
import { settle } from '../lib/routes';
import { catalogText } from '../lib/texts';

const model = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Model s pomalým kódem',
  state: 'published',
  processingState: 'ready',
  ownerId: 'nobody',
  version: 1,
};
/** A teacher's session as Keycloak would answer it: the listing of models is for the signed-in only. */
async function signIn(page: Page) {
  const realm = `${new URL(test.info().project.use.baseURL!).origin}/auth/realms/mish`;
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const jwt = () => {
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: realm, aud: 'mish-spa', sub: 'u', name: 'Alice', iat: now, exp: now + 3600 };
    return `${part({ alg: 'RS256' })}.${part({ ...claims, realm_access: { roles: ['teacher'] } })}.x`;
  };
  await page.route('**/auth/realms/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('openid-configuration'))
      return route.fulfill({
        json: {
          issuer: realm,
          authorization_endpoint: `${realm}/auth`,
          token_endpoint: `${realm}/token`,
          end_session_endpoint: `${realm}/logout`,
        },
      });
    if (url.pathname.endsWith('/token'))
      return route.fulfill({
        json: { access_token: jwt(), id_token: jwt(), refresh_token: 'r', token_type: 'Bearer', expires_in: 3600 },
      });
    const back = `${url.searchParams.get('redirect_uri')}#code=c&state=${url.searchParams.get('state')}`;
    // Not a 302, which WebKit cannot be given; the page's policy allows no script.
    const refresh = `<meta http-equiv="refresh" content="0;url=${back}">`;
    return route.fulfill({ contentType: 'text/html', body: refresh });
  });
}

const LOADING = catalogText('shell:remote.loading');
/** The shell's live region of a step, while it has a text. */
const sign = (page: Page) => page.locator('p[aria-live="polite"]').filter({ hasText: LOADING });
const title = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });

/** Watches from now on for the sign or a loading page, however short. A part's own wait for data is neither. */
const watch = (page: Page) =>
  page.evaluate((loading) => {
    delete document.body.dataset['waited'];
    new MutationObserver(() => {
      const said = [...document.querySelectorAll('p[aria-live="polite"]')].some((p) => p.textContent === loading);
      if (said || document.querySelector('h1')?.textContent === loading) document.body.dataset['waited'] = 'yes';
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  }, LOADING);
const waited = (page: Page) => page.evaluate(() => 'waited' in document.body.dataset);

test(
  '#821: a held page is announced beside the old one; Back and the loaded page come with no sign',
  { tag: ['@shell', '@cross-browser'] },
  async ({ page }) => {
    await signIn(page);
    await page.route('**/api/**', (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/api/models') return route.fulfill({ json: { elements: [model], total: 1, page: 0 } });
      if (pathname === `/api/models/${model.id}`) return route.fulfill({ json: model });
      return route.fulfill({ status: 404, json: { status: 404 } });
    });
    await page.goto('/models');
    await settle(page);
    const listing = catalogText('models:page.title');
    const link = page.getByRole('main').getByRole('link', { name: model.name });
    await expect(link).toBeVisible();

    // From here on only code that the listing did not need is asked for.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(/\.js$/, async (route) => {
      await held;
      await route.continue();
    });
    await link.click();
    // Read in the frame the sign is first there.
    const first = await page.waitForFunction(
      (loading) =>
        [...document.querySelectorAll('p[aria-live="polite"]')].some((p) => p.textContent === loading) && {
          heading: document.querySelector('h1')?.textContent,
          loadingPage: document.querySelector('[data-loading]') !== null,
        },
      LOADING,
      { polling: 'raf' },
    );
    expect(await first.jsonValue()).toEqual({ heading: listing, loadingPage: false });

    // Still held: the loading page takes the place of the listing (#763) and says it itself.
    await expect(title(page, LOADING)).toBeAttached();
    await expect(sign(page)).toHaveCount(0);
    release();
    await expect(title(page, model.name)).toBeVisible();
    await expect(sign(page)).toHaveCount(0);

    await watch(page);
    await page.goBack();
    await expect(title(page, listing)).toBeVisible();
    expect(await waited(page)).toBe(false);

    await link.click();
    await expect(title(page, model.name)).toBeVisible();
    expect(await waited(page)).toBe(false);
  },
);

/** Notes from now on every state of the page: the headings, the number of `main` elements and the tab's title. */
const record = (page: Page) =>
  page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { seen: string[] }).seen = seen;
    // What is there for people: a page left behind stays mounted, inert and out of sight (SlowStep.module.css).
    const note = () => {
      const mains = [...document.querySelectorAll('main')].filter((main) => !main.closest('[inert]'));
      const headings = mains.map((main) => main.querySelector('h1')?.textContent).join('+');
      const state = `${mains.length} ${headings} | ${document.title}`;
      if (seen.at(-1) !== state) seen.push(state);
    };
    note();
    new MutationObserver(note).observe(document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
  });
const recorded = (page: Page) => page.evaluate(() => (window as unknown as { seen: string[] }).seen);

/** Holds every script asked for from now on. */
async function holdCode(page: Page) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\.js$/, async (route) => {
    await held;
    await route.continue();
  });
  return () => release();
}

/** The old page with the sign, then the loading page, then the next one: never two `main`, never a wrong title. */
async function staysThenWaits(page: Page, old: string, next: string, step: () => Promise<unknown>) {
  const release = await holdCode(page);
  await record(page);
  await step();
  await expect(sign(page)).toHaveCount(1);
  await expect(title(page, old)).toBeVisible();
  await expect(title(page, LOADING)).toBeAttached();
  release();
  await expect(title(page, next)).toBeVisible();
  const states = await recorded(page);
  // The next page may show a wait of its own for its data, under its own title.
  expect(states.slice(0, 2)).toEqual([`1 ${old} | MISH – ${old}`, `1 ${LOADING} | MISH – ${LOADING}`]);
  expect(states.at(-1)).toBe(`1 ${next} | MISH – ${next}`);
  expect(states.filter((state) => !/^1 (.+) \| MISH – \1$/.test(state))).toEqual([]);
}

async function answers(page: Page) {
  await signIn(page);
  await page.route('**/api/**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/models') return route.fulfill({ json: { elements: [model], total: 1, page: 0 } });
    if (pathname === `/api/models/${model.id}`) return route.fulfill({ json: model });
    if (pathname.startsWith('/api/chapters')) return route.fulfill({ json: { elements: [], total: 0, page: 0 } });
    return route.fulfill({ status: 404, json: { status: 404 } });
  });
}

test(
  '#827: the first step to another part of the application keeps the page before',
  { tag: ['@shell', '@cross-browser'] },
  async ({ page }) => {
    await answers(page);
    await page.goto('/models');
    await settle(page);
    await staysThenWaits(page, catalogText('models:page.title'), catalogText('chapters:page.title'), () =>
      page.locator('header a[href="/chapters"]').first().click(),
    );
  },
);

// A step of the browser's history shows the loading page at once: the page before it stays in the document, hidden.
test(
  '#823: Back and Forward to a page whose code is not here have one main content, its title and the place',
  { tag: ['@shell', '@cross-browser'] },
  async ({ page }) => {
    const listing = catalogText('info:title');
    const docs = catalogText('docs:title');
    const at = () => page.evaluate(() => Math.round(window.scrollY));
    await page.goto('/info');
    await settle(page);
    await page.evaluate(() => window.scrollTo(0, 500));
    await page.locator('header a[href="/help"]').evaluate((link: HTMLElement) => link.click());
    await expect(title(page, docs)).toBeVisible();

    const stepWhileHeld = async (
      direction: 'back' | 'forward',
      address: RegExp,
      arrived: string,
      whileWaiting?: () => Promise<void>,
    ) => {
      await page.reload();
      await settle(page);
      // Every change of the document from now on: how many elements the id finds, and how many `main` are on screen
      // (by their boxes: WebKit's checkVisibility() answers for the style before the change).
      await page.evaluate(() => {
        const seenWrong = window as unknown as { mains?: string };
        const look = () => {
          const found = document.querySelectorAll('[id="main-content"]').length;
          const seen = [...document.querySelectorAll('main')].filter((main) => main.getClientRects().length).length;
          if (found !== 1 || seen !== 1) seenWrong.mains ??= `${found} ids, ${seen} on screen`;
        };
        new MutationObserver(look).observe(document.body, { subtree: true, childList: true, attributes: true });
      });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      await page.route(/\.js$/, async (route) => {
        await gate;
        await route.continue().catch(() => {});
      });
      await page.evaluate((way) => window.history[way](), direction);
      await expect(page).toHaveURL(address);
      await expect(title(page, LOADING)).toBeAttached();
      await expect(page).toHaveTitle(new RegExp(LOADING));
      await expect(page.getByRole('main')).toHaveCount(1);
      await whileWaiting?.();
      release();
      await page.unroute(/\.js$/);
      await expect(title(page, arrived)).toBeVisible();
      await settle(page);
      await expect(page).toHaveTitle(new RegExp(arrived));
      expect(await page.evaluate(() => (window as unknown as { mains?: string }).mains ?? 'one')).toBe('one');
    };

    await stepWhileHeld('back', /\/info$/, listing);
    await expect.poll(at).toBe(500);
    // The skip link leads to what is on screen.
    await stepWhileHeld('forward', /\/help$/, docs, async () => {
      await page
        .locator('a[href="#main-content"]')
        .filter({ visible: true })
        .first()
        .evaluate((link: HTMLElement) => link.click());
      await expect(page.getByRole('main')).toBeFocused();
    });
  },
);

/** WCAG contrast of two computed colours (`rgb(r, g, b)`). */
function contrast(one: string, other: string): number {
  const luminance = (colour: string) => {
    const [r, g, b] = colour.match(/\d+/g)!.map((part) => {
      const c = Number(part) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [dark, light] = [luminance(one), luminance(other)].sort((a, b) => a - b);
  return (light! + 0.05) / (dark! + 0.05);
}

test(
  '#821: the bar stands out from the header and the page in both themes, and is not printed',
  { tag: ['@shell', '@cross-browser'] },
  async ({ page }) => {
    await page.goto('/info');
    await settle(page);
    // The bar is drawn while the region has a text; here without a step, so that there is time to look.
    const bar = page.locator('p[aria-live="polite"]').first();
    await bar.evaluate((element) => (element.textContent = 'x'));
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      const seen = await bar.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          line: style.borderTopColor,
          edge: style.borderBottomColor,
          header: getComputedStyle(document.querySelector('header')!).backgroundColor,
          page: getComputedStyle(document.body).backgroundColor,
          fades: element
            .getAnimations()
            .some((a) => (a.effect as KeyframeEffect).getKeyframes().some((frame) => 'opacity' in frame)),
        };
      });
      expect(contrast(seen.edge, seen.header), `${colorScheme}: edge on the header`).toBeGreaterThanOrEqual(3);
      expect(contrast(seen.line, seen.page), `${colorScheme}: line on the page`).toBeGreaterThanOrEqual(3);
      expect(contrast(seen.line, seen.edge), `${colorScheme}: line beside its edge`).toBeGreaterThanOrEqual(3);
      expect(seen.fades).toBe(false);
    }
    await expect(bar).toBeVisible();
    await page.emulateMedia({ media: 'print' });
    await expect(bar).toBeHidden();
  },
);
