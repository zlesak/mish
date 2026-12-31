// Steps of features/exit-m2.feature (M2-14c, #22): the M2 acceptance path on the staging-like stack with the seed data
// of scripts/seed. One scenario, in order, as the exit runbook describes it (docs/history/m2-exit.md); every user acts
// in a browser context of their own. Texts from the cs catalogs (lib/texts.ts); what the path creates is removed by
// the administrator at the end, so the scenario can run again on the same stack.
import { expect, type Browser, type Page } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { book, BOOK_TITLE } from '../fixtures/moodle/archives';
import { apiAs } from '../lib/api';
import {
  chooseAllSignedIn,
  chooseFor,
  editorBox,
  openEditor,
  pickModel,
  rowLabel,
  typeSubchapters,
} from '../lib/editor';
import type { TestUser } from '../lib/keycloak';
import { AREAS, uploadModel } from '../lib/models';
import { settle } from '../lib/routes';
import { useSession } from '../lib/session';
import { catalogText, texts } from '../lib/texts';
import { test as base } from './prihlaseni.steps';

const t = texts.chapters;

/** The staging seed's published chapter and models (scripts/seed/data.ts). */
const SEED_CHAPTER = 'Základní tvary (ukázka)';

interface ExitPath {
  stamp: string;
  model: { id: string; name: string };
  chapter: { id: string; name: string; word: string };
  imported?: string;
}

const test = base.extend<{ exit: ExitPath }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies by destructuring
  exit: async ({}, use) => {
    const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
    const path: ExitPath = {
      stamp,
      model: { id: '', name: `Exit M2 koule ${stamp}` },
      // A made-up term, so the full-text search finds exactly this chapter.
      chapter: { id: '', name: `Exit M2 kapitola ${stamp}`, word: `ekvatorion${stamp.replace(/\d/g, '')}` },
    };
    test.setTimeout(600_000);
    await use(path);
    await cleanUp(path);
  },
});
export { test };

const { Given, When, Then } = createBdd(test);
const h1 = (page: Page) => page.getByRole('heading', { level: 1 });

/** A page signed in as `user` in a context of its own (closed by the caller through `page.context()`). */
async function pageAs(browser: Browser, user: TestUser): Promise<Page> {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  await useSession(context, user);
  return context.newPage();
}

async function withPage(browser: Browser, user: TestUser, body: (page: Page) => Promise<void>) {
  const page = await pageAs(browser, user);
  try {
    await body(page);
  } finally {
    await page.context().close();
  }
}

/** The administrator removes the chapters and the model the path created (the chapter belongs to dana by then). */
async function cleanUp(path: ExitPath) {
  const carol = await apiAs('carol');
  try {
    for (const id of [path.chapter.id, path.imported ?? '']) {
      if (!id) continue;
      const current = await carol.get(`/api/chapters/${id}`);
      if (!current.ok()) continue;
      const { version } = (await current.json()) as { version: number };
      await carol.delete(`/api/chapters/${id}?version=${version}`);
    }
    if (path.model.id) {
      const current = await carol.get(`/api/models/${path.model.id}`);
      if (current.ok()) {
        const { version } = (await current.json()) as { version: number };
        await carol.delete(`/api/models/${path.model.id}?version=${version}`);
      }
    }
  } finally {
    await carol.dispose();
  }
}

Given('staging-like stack má seed data', async () => {
  const bart = await apiAs('bart');
  try {
    const response = await bart.get(`/api/chapters?name=${encodeURIComponent(SEED_CHAPTER)}&size=50`);
    expect(response.ok()).toBe(true);
    const { elements } = (await response.json()) as { elements: { name: string }[] };
    expect(
      elements.map((c) => c.name),
      'seed data missing: run SEED=1 infra/deploy/deploy.sh or node scripts/seed/seed.ts (docs/history/m2-exit.md)',
    ).toContain(SEED_CHAPTER);
  } finally {
    await bart.dispose();
  }
});

When(
  'učitelka {string} nahraje model z OBJ, JPG a CSV a publikuje ho',
  async ({ page, context, exit }, user: TestUser) => {
    await useSession(context, user);
    exit.model.id = await uploadModel(page, { name: exit.model.name, publish: true });
    await expect(page.getByText(texts.models.state.published, { exact: true }).first()).toBeVisible();
  },
);

When(
  'napíše kapitolu se dvěma podkapitolami, hledaným slovem a odkazem na oblast {string} nahraného modelu',
  async ({ page, exit }, area: string) => {
    expect(AREAS).toContain(area);
    await openEditor(page, '/chapters/new');
    await page.getByRole('textbox', { name: new RegExp(`^${t.editor.basics.name}`) }).fill(exit.chapter.name);
    await typeSubchapters(page, [
      { title: 'Střed koule', text: `Kolem středu běží rovník, latinsky ${exit.chapter.word}.` },
      { title: 'Válec', text: 'Válec má dva konce a střed.' },
    ]);
    // The area dialog offers the areas of the chapter's models: the uploaded model is the main one.
    await pickModel(page, chooseFor(t.editor.models.main), exit.model.name);
    await editorBox(page).evaluate((root) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent?.indexOf('rovník') ?? -1;
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + 'rovník'.length);
        (root as HTMLElement).focus();
        window.getSelection()!.removeAllRanges();
        window.getSelection()!.addRange(range);
        return;
      }
      throw new Error('"rovník" is not in the editor');
    });
    await page.keyboard.press('ControlOrMeta+Shift+KeyA');
    const dialog = page.getByRole('dialog', { name: t.editor.area.title });
    await dialog
      .getByRole('combobox', { name: t.editor.area.model, exact: true })
      .selectOption({ label: exit.model.name });
    await dialog.getByRole('combobox', { name: t.editor.area.texture, exact: true }).selectOption({ index: 1 });
    await dialog.getByRole('combobox', { name: t.editor.area.area, exact: true }).selectOption({ label: area });
    await dialog.getByRole('button', { name: t.editor.area.confirm }).click();
    await expect(dialog).toBeHidden();
    await expect(editorBox(page).locator('mark.texture-link')).toHaveText('rovník');
  },
);

When('druhé podkapitole vybere seed model {string}', async ({ page }, model: string) => {
  await pickModel(page, chooseFor(rowLabel(2, 'Válec')), model);
  await expect(page.locator('[data-row]').filter({ hasText: rowLabel(2, 'Válec') })).toContainText(model);
});

When('kapitolu publikuje přes dialog s upozorněními', async ({ page, exit }) => {
  await page.getByRole('button', { name: t.editor.actions.publish, exact: true }).click();
  // Subchapter 1 has no model of its own (the main one shows): a warning, asked about before publishing.
  // A draft's publish dialog is a form (#248: who reads it), with the warnings on top.
  const dialog = page.getByRole('dialog', { name: t.editor.publishDialog.title });
  await expect(dialog).toContainText('Střed koule');
  await chooseAllSignedIn(page, dialog);
  await dialog.getByRole('button', { name: t.editor.publishDialog.confirm }).click();
  await expect(page).toHaveURL(/\/chapters\/(?!new$)[^/]+$/, { timeout: 30_000 });
  exit.chapter.id = new URL(page.url()).pathname.split('/')[2]!;
  await expect(h1(page)).toHaveText(exit.chapter.name);
  const alice = await apiAs('alice');
  try {
    const chapter = (await (await alice.get(`/api/chapters/${exit.chapter.id}`)).json()) as { state: string };
    expect(chapter.state).toBe('published');
  } finally {
    await alice.dispose();
  }
});

Then('student {string} kapitolu najde fulltextem podle slova z textu', async ({ browser, exit }, user: TestUser) => {
  await withPage(browser, user, async (page) => {
    // The word is only in the text, not in the name: the listing finds it through the full-text index (M2-9),
    // which follows the publication shortly after (an outbox projection), hence the polling.
    await expect
      .poll(
        async () => {
          await page.goto(`/chapters?q=${encodeURIComponent(exit.chapter.word)}`);
          await settle(page);
          return page.getByRole('link', { name: exit.chapter.name, exact: true }).count();
        },
        { timeout: 60_000, intervals: [1_000, 2_000, 5_000] },
      )
      .toBe(1);
    await expect(page.getByRole('link', { name: SEED_CHAPTER, exact: true })).toHaveCount(0);
  });
});

Then('otevře ji a odkaz zvýrazní oblast {string}', async ({ browser, exit }, area: string) => {
  await withPage(browser, 'bart', async (page) => {
    await page.goto(`/chapters/${exit.chapter.id}`);
    await settle(page);
    await expect(h1(page)).toHaveText(exit.chapter.name);
    await expect(page.locator('[data-viewer-state]')).toHaveAttribute('data-viewer-state', /idle|fallback/, {
      timeout: 30_000,
    });
    await page.locator('section[data-step-content]:not([hidden])').getByRole('button', { name: 'rovník' }).click();
    await expect(page.getByRole('status').filter({ hasText: area })).toContainText(
      texts.viewer.areas.selected.replace('{name}', area),
    );
  });
});

Then('v druhé podkapitole vidí model {string}', async ({ browser, exit }, model: string) => {
  await withPage(browser, 'bart', async (page) => {
    await page.goto(`/chapters/${exit.chapter.id}`);
    await settle(page);
    // The progress bar's step for subchapter 2 ("2. Válec").
    await page
      .getByRole('navigation', { name: /Podkapitoly/ })
      .getByRole('button', {
        name: t.reader.progress.step.replace('{number, number}', '2').replace('{title}', 'Válec'),
      })
      .click();
    await expect(page.getByRole('heading', { name: t.reader.model.title.replace('{name}', model) })).toBeVisible();
  });
});

When('učitelka {string} importuje knihu z Moodle s nahraným modelem', async ({ browser, exit }, user: TestUser) => {
  await withPage(browser, user, async (page) => {
    await page.goto('/chapters');
    await settle(page);
    await page.getByRole('button', { name: t.import.open }).first().click();
    const dialog = page.getByRole('dialog', { name: t.import.title });
    await dialog.getByRole('button', { name: t.import.model.choose }).click();
    const select = page.getByRole('dialog', { name: t.editor.picker.titleMain });
    await select.getByRole('searchbox', { name: t.editor.picker.search }).fill(exit.model.name);
    await select.getByRole('button', { name: exit.model.name, exact: true }).click();
    await select.getByRole('button', { name: t.editor.picker.confirm }).click();
    await expect(select).toBeHidden();
    // The archive is built here (fixtures/moodle): no Moodle export and no user content is in the repository.
    await dialog.locator('input[type="file"]').setInputFiles(book());
    await dialog.getByRole('button', { name: t.import.start, exact: true }).click();
    const summary = page.getByRole('dialog', { name: t.import.done.titleWarnings });
    await expect(summary).toBeVisible({ timeout: 60_000 });
    await expect(summary).toContainText(`„${BOOK_TITLE}“`);
    await summary.getByRole('button', { name: t.import.done.openEditor }).click();
    await expect(page).toHaveURL(/\/chapters\/[^/]+\/edit$/);
    exit.imported = new URL(page.url()).pathname.split('/')[2]!;
    await openEditor(page, `/chapters/${exit.imported}/edit`);
    await expect(page.getByText(t.list.state.draft, { exact: true }).first()).toBeVisible();
  });
});

Then(
  'vznikne koncept importované kapitoly, který student {string} nevidí',
  async ({ browser, exit }, user: TestUser) => {
    const api = await apiAs(user);
    try {
      expect((await api.get(`/api/chapters/${exit.imported}`)).status()).toBe(404);
    } finally {
      await api.dispose();
    }
    await withPage(browser, user, async (page) => {
      await page.goto(`/chapters/${exit.imported}`);
      await expect(h1(page)).toHaveText(catalogText('common:unavailable.title'));
    });
  },
);

When(
  'správkyně {string} předá kapitolu učitelce {string}',
  async ({ browser, exit }, admin: TestUser, teacher: TestUser) => {
    const known = await apiAs(teacher); // R32: only a teacher who signed in at least once is offered
    await known.get('/api/chapters?size=1');
    await known.dispose();
    const name = teacher === 'dana' ? 'Dana' : teacher;
    await withPage(browser, admin, async (page) => {
      await page.goto(`/chapters/${exit.chapter.id}`);
      await settle(page);
      await page.getByRole('button', { name: t.owner.button }).click();
      const picker = page.getByRole('dialog', { name: new RegExp(exit.chapter.name) });
      await picker.getByRole('searchbox').fill(name);
      await picker.getByRole('button', { name: new RegExp(name) }).click();
      await picker.getByRole('button', { name: t.owner.pick }).click();
      await page
        .getByRole('alertdialog', { name: t.owner.confirm.title })
        .getByRole('button', { name: t.owner.confirm.button })
        .click();
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
    });
  },
);

Then(
  'učitelka {string} kapitolu může upravit a učitelka {string} už ne',
  async ({ browser, exit }, owner: TestUser, former: TestUser) => {
    await withPage(browser, owner, async (page) => {
      await openEditor(page, `/chapters/${exit.chapter.id}/edit`);
      await expect(page.getByText(t.editor.notOwner.title)).toHaveCount(0);
    });
    await withPage(browser, former, async (page) => {
      await page.goto(`/chapters/${exit.chapter.id}/edit`);
      await settle(page);
      await expect(page.getByText(t.editor.notOwner.title)).toBeVisible();
    });
  },
);

Then(
  'dokumentace ukáže návod {string} učitelce {string} a studentovi {string} ne',
  async ({ browser }, title: string, teacher: TestUser, student: TestUser) => {
    const card = (page: Page) => page.getByRole('list').getByRole('heading', { level: 3, name: title });
    await withPage(browser, teacher, async (page) => {
      await page.goto('/help');
      await settle(page);
      await expect(card(page)).toHaveCount(1);
      await page.getByRole('link', { name: title }).click();
      await expect(h1(page)).toHaveText(title);
      const picture = page.locator('figure img').first();
      await picture.scrollIntoViewIfNeeded();
      await expect
        .poll(() => picture.evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : 0)))
        .toBeGreaterThan(0);
    });
    await withPage(browser, student, async (page) => {
      await page.goto('/help');
      await settle(page);
      await expect(page.getByRole('list').getByRole('heading', { level: 3 }).first()).toBeVisible();
      await expect(card(page)).toHaveCount(0);
      await page.goto('/help/chapter-create');
      await expect(h1(page)).toHaveText(catalogText('shell:notFound.title'));
    });
  },
);
