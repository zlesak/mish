// Steps of features/kvizy-tvorba.feature (M3-8). Texts from the cs catalog `quiz-editor` (lib/texts.ts); the editor
// helpers in lib/quiz-editor.ts and the scenario's own quizzes and models in lib/quiz-editor-fixture.ts. Everything a
// scenario creates is deleted afterwards.
import { expect, type Page } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { apiAs } from '../lib/api';
import type { TestUser } from '../lib/keycloak';
import {
  addQuestion,
  card,
  chooseCorrectArea,
  descriptionField,
  fill,
  nameField,
  openBasics,
  openQuestion,
  openQuizEditor,
  startsWith,
  pickModel,
  t,
  watchQuizWrites,
} from '../lib/quiz-editor';
import {
  createOwnModel,
  createOwnQuiz,
  deleteModels,
  deleteQuizzes,
  quizName,
  readStoredQuiz,
  seededDraftModel,
  unpublishModel,
  type OwnQuiz,
  type StoredQuiz,
} from '../lib/quiz-editor-fixture';
import { expectSaved, pressStart } from '../lib/quiz-player-fixture';
import { SEED_MODEL_NAME } from '../lib/seed';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';
import { test as base } from './prihlaseni.steps';

interface Quizzing {
  quizzes: string[];
  models: string[];
  own?: OwnQuiz;
  writes: string[];
  name: string;
  second?: Page;
  /** The quiz as it was stored when the editor opened (ids to compare after saving). */
  before?: StoredQuiz;
}

const test = base.extend<{ quizzing: Quizzing }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies by destructuring
  quizzing: async ({}, use) => {
    const quizzing: Quizzing = { quizzes: [], models: [], writes: [], name: '' };
    await use(quizzing);
    await deleteQuizzes(quizzing.quizzes);
    await deleteModels(quizzing.models);
  },
});
export { test };

const { Given, When, Then } = createBdd(test);

const edit = (own: OwnQuiz) => `/quizzes/${own.id}/edit`;
const saveDraft = (page: Page) => page.getByRole('button', { name: t.bar.saveDraft }).click();
const publish = (page: Page) => page.getByRole('button', { name: t.bar.publish }).click();
const idOf = (page: Page) => new URL(page.url()).pathname.split('/')[2]!;

async function ownQuizOpen(
  { page, context, quizzing }: { page: Page; context: Parameters<typeof useSession>[0]; quizzing: Quizzing },
  user: TestUser,
  prepare: () => Promise<OwnQuiz>,
) {
  await useSession(context, user);
  quizzing.own = await prepare();
  quizzing.quizzes.push(quizzing.own.id);
  quizzing.writes = watchQuizWrites(page);
  await openQuizEditor(page, edit(quizzing.own), t.edit.title);
}

Given('učitelka {string} otevře editor nového kvízu', async ({ page, context, quizzing }, user: TestUser) => {
  await useSession(context, user);
  quizzing.writes = watchQuizWrites(page);
  await openQuizEditor(page, '/quizzes/new', t.create.title);
});

Given('učitelka {string} otevře svůj koncept kvízu v editoru', async ({ page, context, quizzing }, user: TestUser) =>
  ownQuizOpen({ page, context, quizzing }, user, async () => {
    const own = await createOwnQuiz(quizName('Koncept editoru'));
    const api = await apiAs('alice');
    try {
      quizzing.before = await readStoredQuiz(api, own.id);
    } finally {
      await api.dispose();
    }
    return own;
  }),
);

Given(
  'učitelka {string} otevře svůj koncept kvízu s modelem v konceptu v editoru',
  async ({ page, context, quizzing }, user: TestUser) =>
    ownQuizOpen({ page, context, quizzing }, user, async () => {
      const draft = await seededDraftModel();
      return createOwnQuiz(quizName('Model v konceptu'), draft);
    }),
);

Given(
  'učitelka {string} otevře koncept kvízu s vlastním publikovaným modelem v editoru',
  async ({ page, context, quizzing }, user: TestUser) =>
    ownQuizOpen({ page, context, quizzing }, user, async () => {
      const model = await createOwnModel(quizName('Koule editoru'));
      quizzing.models.push(model.modelId);
      return createOwnQuiz(quizName('Vlastní model'), model);
    }),
);

Given(
  'učitelka {string} otevře svůj koncept kvízu v editoru ve dvou oknech',
  async ({ page, context, quizzing }, user: TestUser) => {
    await ownQuizOpen({ page, context, quizzing }, user, () => createOwnQuiz(quizName('Dvě okna')));
    quizzing.second = await context.newPage();
    await openQuizEditor(quizzing.second, edit(quizzing.own!), t.edit.title);
  },
);

When('vyplní základ kvízu', async ({ page, quizzing }) => {
  quizzing.name = quizName('Všechny typy');
  await nameField(page).fill(quizzing.name);
  await descriptionField(page).fill('Kvíz, který e2e sada napsala v editoru.');
  await page.getByRole('textbox', { name: startsWith(t.basics.timeLimit) }).fill('15');
});

When('vyplní první otázku s jednou správnou odpovědí', async ({ page }) => {
  await openQuestion(page, 1);
  const q = card(page, 1);
  await q.getByRole('textbox', { name: t.card.text }).fill('Která část se kloubí s jamkou?');
  await q.getByRole('textbox', { name: fill(t.choice.option, { n: 1 }) }).fill('Hlavice');
  await q.getByRole('textbox', { name: fill(t.choice.option, { n: 2 }) }).fill('Chocholík');
  await q.getByRole('radio', { name: fill(t.choice.correctSingle, { n: 1 }) }).check();
});

When('přidá otázku s více správnými odpověďmi', async ({ page }) => {
  await addQuestion(page, t.questions.types.MULTIPLE_CHOICE);
  const q = card(page, 2);
  await q.getByRole('textbox', { name: t.card.text }).fill('Které kosti tvoří kolenní kloub?');
  await q.getByRole('textbox', { name: fill(t.choice.option, { n: 1 }) }).fill('Stehenní');
  await q.getByRole('textbox', { name: fill(t.choice.option, { n: 2 }) }).fill('Lýtková');
  await q.getByRole('button', { name: t.rows.add.option }).click();
  await q.getByRole('textbox', { name: fill(t.choice.option, { n: 3 }) }).fill('Holenní');
  await q.getByRole('checkbox', { name: fill(t.choice.correctMultiple, { n: 1 }) }).check();
  await q.getByRole('checkbox', { name: fill(t.choice.correctMultiple, { n: 3 }) }).check();
});

When(
  'přidá otevřenou otázku s uznávanými odpověďmi {string} a {string}',
  async ({ page }, first: string, second: string) => {
    await addQuestion(page, t.questions.types.OPEN_TEXT);
    const q = card(page, 3);
    await q.getByRole('textbox', { name: t.card.text }).fill('Jak se latinsky jmenuje drsná čára stehenní kosti?');
    await q.getByRole('textbox', { name: fill(t.open.answer, { n: 1 }) }).fill(first);
    await q.getByRole('button', { name: t.rows.add.answer }).click();
    await q.getByRole('textbox', { name: fill(t.open.answer, { n: 2 }) }).fill(second);
    // R40: exact match starts off; the quiz keeps it that way.
    await expect(q.getByRole('checkbox', { name: new RegExp(`^${t.open.exact.slice(0, 12)}`) })).not.toBeChecked();
  },
);

When(
  'přidá otevřenou otázku s nápovědou {string} a odpovědí {string}',
  async ({ page }, hint: string, answer: string) => {
    await addQuestion(page, t.questions.types.OPEN_TEXT);
    const q = card(page, 2);
    await q.getByRole('textbox', { name: t.card.text }).fill('Jak se latinsky jmenuje stehenní kost?');
    await q.getByRole('textbox', { name: startsWith(t.open.placeholder) }).fill(hint);
    await q.getByRole('textbox', { name: fill(t.open.answer, { n: 1 }) }).fill(answer);
  },
);

When('přidá přiřazovací otázku se dvěma dvojicemi', async ({ page }) => {
  await addQuestion(page, t.questions.types.MATCHING);
  const q = card(page, 4);
  await q.getByRole('textbox', { name: t.card.text }).fill('Přiřaďte sval k části kosti.');
  const pairs = [
    ['Velký chocholík', 'm. gluteus medius'],
    ['Linea aspera', 'm. adductor magnus'],
  ] as const;
  for (const [i, [left, right]] of pairs.entries()) {
    await q.getByRole('textbox', { name: fill(t.matching.left, { n: i + 1 }) }).fill(left);
    await q.getByRole('textbox', { name: fill(t.matching.right, { n: i + 1 }) }).fill(right);
  }
});

When('přidá seřazovací otázku a třetí položku posune nahoru klávesnicí', async ({ page }) => {
  await addQuestion(page, t.questions.types.ORDERING);
  const q = card(page, 5);
  await q.getByRole('textbox', { name: t.card.text }).fill('Seřaďte od proximálního konce.');
  const items = ['Hlavice', 'Tělo kosti', 'Kondyly'] as const;
  await q.getByRole('textbox', { name: fill(t.ordering.item, { n: 1 }) }).fill(items[0]);
  await q.getByRole('textbox', { name: fill(t.ordering.item, { n: 2 }) }).fill(items[2]);
  await q.getByRole('button', { name: t.rows.add.item }).click();
  await q.getByRole('textbox', { name: fill(t.ordering.item, { n: 3 }) }).fill(items[1]);
  // The third item is "Tělo kosti": up with the keyboard (focus the button, Enter): the order is now Hlavice, Tělo, Kondyly.
  await q.getByRole('button', { name: fill(t.rows.up.item, { n: 3 }) }).focus();
  await page.keyboard.press('Enter');
  await expect(q.getByRole('textbox', { name: fill(t.ordering.item, { n: 2 }) })).toHaveValue(items[1]);
  // The focus stayed on the button that moved the item (now the second row's).
  await expect(q.getByRole('button', { name: fill(t.rows.up.item, { n: 2 }) })).toBeFocused();
});

When('přidá otázku na texturu s výchozím modelem a oblastí {string}', async ({ page }, area: string) => {
  await addQuestion(page, t.questions.types.TEXTURE_CLICK);
  const q = card(page, 6);
  await q.getByRole('textbox', { name: t.card.text }).fill('Označte oblast na modelu.');
  await pickModel(page, q, SEED_MODEL_NAME);
  await expect(q.getByText(SEED_MODEL_NAME)).toBeVisible();
  await chooseCorrectArea(q, area);
});

Then('Kontrola hlásí, že je kvíz vyplněný správně', async ({ page }) => {
  await expect(page.getByRole('region', { name: t.check.title }).getByRole('status')).toContainText('Bez chyb');
});

When('uloží a publikuje kvíz', async ({ page }) => publish(page));
When('uloží kvíz jako koncept', async ({ page }) => saveDraft(page));
When('zkusí kvíz publikovat', async ({ page }) => publish(page));

Then('je učitelka na stránce nového kvízu', async ({ page, quizzing }) => {
  await expect(page).toHaveURL(/\/quizzes\/(?!new$)[^/]+$/);
  quizzing.quizzes.push(idOf(page));
  quizzing.own = { id: idOf(page), name: quizzing.name, version: 0 };
});

// QZ-090: a stored draft keeps its author in the editor.
Then('zůstane v editoru kvízu s uloženým konceptem', async ({ page, quizzing }) => {
  await expect(page.getByText(t.toast.saved, { exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/quizzes/${quizzing.own!.id}/edit$`));
});

Then('je učitelka na stránce kvízu', async ({ page, quizzing }) => {
  await expect(page).toHaveURL(new RegExp(`/quizzes/${quizzing.own!.id}$`));
});

Then('student {string} dostane souhrn kvízu bez otázek a bez klíče', async ({ quizzing }, user: TestUser) => {
  const api = await apiAs(user);
  try {
    const id = quizzing.own!.id;
    const summary = await api.get(`/api/quizzes/${id}/summary`);
    expect(summary.status()).toBe(200);
    const text = await summary.text();
    // The summary has no questions and nothing the key can be read from (R41, R47).
    expect(JSON.parse(text)).not.toHaveProperty('questions');
    for (const secret of ['linea aspera', 'drsná čára', 'correctItemId', 'correctOrder', 'correctMatches', 'areaColor'])
      expect(text).not.toContain(secret);
    // The questions and the key are not for a student at all.
    expect((await api.get(`/api/quizzes/${id}`)).status()).toBe(403);
    expect((await api.get(`/api/quizzes/${id}/with-answers`)).status()).toBe(403);
  } finally {
    await api.dispose();
  }
});

Then(
  'student {string} čte u otázky 2 nápovědu {string} a odpoví {string}',
  async ({ browser, quizzing }, user: TestUser, hint: string, answer: string) => {
    const context = await browser.newContext({ baseURL: process.env['BASE_URL'], ignoreHTTPSErrors: true });
    try {
      await useSession(context, user);
      const page = await context.newPage();
      await page.goto(`/quizzes/${quizzing.own!.id}/attempt`);
      await pressStart(page);
      await page.getByRole('button', { name: catalogText('quiz-player:player.nav.next') }).click();
      const field = page.getByRole('textbox', { name: catalogText('quiz-player:player.open.label') });
      // The teacher's hint is the field's description before and after the student types.
      await expect(field).toHaveAccessibleDescription(startsWith(hint));
      await field.fill(answer);
      await expect(page.getByText(hint, { exact: true })).toBeVisible();
      await expectSaved(page);
    } finally {
      await context.close();
    }
  },
);

Then(
  'uložený kvíz má šest otázek, klíč řazení v pořadí autora a otevřenou otázku bez rozlišení velikosti písmen',
  async ({ quizzing }) => {
    const api = await apiAs('alice');
    try {
      const quiz = await readStoredQuiz(api, quizzing.own!.id);
      expect(quiz.state).toBe('published');
      expect(quiz.questions.map((q) => q.type)).toEqual([
        'SINGLE_CHOICE',
        'MULTIPLE_CHOICE',
        'OPEN_TEXT',
        'MATCHING',
        'ORDERING',
        'TEXTURE_CLICK',
      ]);
      const ordering = quiz.questions[4]!;
      // The key is the item ids in the author's order: Hlavice, Tělo kosti, Kondyly (R41); the ids are the server's.
      const items = (ordering as unknown as { items: { itemId: string; text: string }[] }).items;
      expect(items).toHaveLength(3);
      const order = (ordering.key['correctOrder'] as string[]).map((id) => items.find((i) => i.itemId === id)?.text);
      expect(order).toEqual(['Hlavice', 'Tělo kosti', 'Kondyly']);
      expect(quiz.questions[2]!.key).toMatchObject({
        exactMatch: false,
        acceptableAnswers: ['linea aspera', 'drsná čára'],
      });
      expect(quiz.questions[5]!.key).toMatchObject({ areaId: expect.stringMatching(/^[A-Za-z0-9_-]{1,64}$/) });
    } finally {
      await api.dispose();
    }
  },
);

Then('v první otázce je správná druhá možnost', async ({ page }) => {
  await openQuestion(page, 1);
  const q = card(page, 1);
  await expect(q.getByRole('radio', { name: fill(t.choice.correctSingle, { n: 2 }) })).toBeChecked();
});

When('přepíše název kvízu a přidá první otázce třetí možnost', async ({ page, quizzing }) => {
  quizzing.name = quizName('Přejmenovaný');
  await openBasics(page);
  await nameField(page).fill(quizzing.name);
  await openQuestion(page, 1);
  const q = card(page, 1);
  await q.getByRole('button', { name: t.rows.add.option }).click();
  await q.getByRole('textbox', { name: fill(t.choice.option, { n: 3 }) }).fill('Krček');
});

Then('uložený kvíz má novou verzi a původní položky mají stejná id', async ({ quizzing }) => {
  const api = await apiAs('alice');
  try {
    const after = await readStoredQuiz(api, quizzing.own!.id);
    expect(after.version).toBeGreaterThan(quizzing.before!.version);
    expect(after.name).toBe(quizzing.name);
    const options = after.questions[0]!.options!;
    // The two stored options keep their ids (R41, QZ-037); the new one has an id of the server's.
    expect(options.slice(0, 2).map((o) => o.itemId)).toEqual(
      quizzing.before!.questions[0]!.options!.map((o) => o.itemId),
    );
    expect(options[2]).toMatchObject({ text: 'Krček' });
    expect(options.map((o) => o.itemId)).not.toContain('o3');
    expect(after.questions[0]!.key).toMatchObject({ correctItemId: options[1]!.itemId });
  } finally {
    await api.dispose();
  }
});

Then('vidí, že kvíz nejde publikovat, a na server se nic neodeslalo', async ({ page, quizzing }) => {
  await expect(page.getByText(t.blocked.titlePublish)).toBeVisible();
  expect(quizzing.writes).toEqual([]);
});

When('v Kontrole zvolí první chybu', async ({ page }) => {
  await page.getByRole('button', { name: t.check.list, exact: true }).click();
  await page.getByRole('button', { name: t.check.goTo }).first().click();
});

Then('je v poli názvu kvízu kurzor', async ({ page }) => {
  await expect(nameField(page)).toBeFocused();
});

Then('Kontrola hlásí u otázky {int}, že je model koncept', async ({ page }, n: number) => {
  await page.getByRole('button', { name: t.check.list, exact: true }).click();
  await expect(page.getByText(fill(t.findings.MODEL_NOT_PUBLISHED, { question: n })).first()).toBeVisible();
});

When('model mezitím přestane být publikovaný', async ({ quizzing }) => {
  // The editor has read the model as published; now it is a draft: only the server can still tell.
  await unpublishModel(quizzing.models[0]!);
});

Then(
  'se koncept uloží a editor u otázky {int} ukáže chybu serveru, že model je koncept',
  async ({ page, quizzing }, n: number) => {
    await expect(page).toHaveURL(new RegExp(`/quizzes/${quizzing.own!.id}/edit$`));
    await expect(page.getByText(t.publishFailed.title)).toBeVisible();
    await expect(page.getByText(fill(t.findings.MODEL_NOT_PUBLISHED, { question: n })).first()).toBeVisible();
    // The quiz is stored as the draft it was, with the changes (a new version).
    const api = await apiAs('alice');
    try {
      expect((await readStoredQuiz(api, quizzing.own!.id)).state).toBe('draft');
    } finally {
      await api.dispose();
    }
  },
);

When('klávesnicí přidá otevřenou otázku', async ({ page }) => {
  await page.getByRole('button', { name: t.questions.add.button }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: t.questions.types.OPEN_TEXT, exact: true }).focus();
  await page.keyboard.press('Enter');
});

Then('je kurzor v hlavičce otázky {int}', async ({ page }, n: number) => {
  await expect(card(page, n).getByRole('heading', { level: 3 })).toBeFocused();
});

When('klávesnicí odstraní otázku {int}', async ({ page }, n: number) => {
  await page.getByRole('button', { name: fill(t.card.menuOf, { n }) }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: t.card.remove }).focus();
  await page.keyboard.press('Enter');
});

When('v prvním okně přejmenuje kvíz a uloží koncept', async ({ page }) => {
  await nameField(page).fill(quizName('První okno'));
  await saveDraft(page);
  await expect(page.getByText(t.toast.saved, { exact: true })).toBeVisible();
});

When('ve druhém okně přejmenuje kvíz a uloží koncept', async ({ quizzing }) => {
  const second = quizzing.second!;
  await nameField(second).fill(quizName('Druhé okno'));
  await saveDraft(second);
});

Then('druhé okno ukáže dialog o změně kvízu {string}', async ({ quizzing }, title: string) => {
  expect(title).toBe(t.conflict.title);
  await expect(quizzing.second!.getByRole('alertdialog', { name: t.conflict.title })).toBeVisible();
});
