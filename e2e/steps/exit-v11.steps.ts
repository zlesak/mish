// Steps of features/exit-v11.feature (V11-11, #22): the v1.1 acceptance path on the staging-like stack with the seed
// data of scripts/seed (docs/history/v11-exit.md). Every scenario makes its own data through the API (lib/*) and
// deletes it afterwards (`exit.cleanups`, newest first), so the scenarios do not depend on each other or on their
// order. Every user acts in a browser context of their own through the real UI; a second context of the same user is
// "another device" (nothing shared but the server). Texts come from the cs catalogs (lib/texts.ts); waits are on
// states, never fixed sleeps.
import { randomUUID } from 'node:crypto';
import { expect, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { createBdd, test as base } from 'playwright-bdd';
import { apiAs, createChapterViaApi, createModelViaApi, deleteChapterViaApi, deleteQuizViaApi } from '../lib/api';
import { disposeOwnChapter, ownChapterFixture, type OwnChapter } from '../lib/chapters';
import { waitForQuizIssue } from '../lib/dashboard';
import { createOwnChapter, deleteChapters, editorBox, openEditor, type OwnChapter as Draft } from '../lib/editor';
import type { TestUser } from '../lib/keycloak';
import { acceptLeaveQuestion, draftKeys } from '../lib/local-draft';
import { expectFilesClean, fileInput, pickFiles, removeStoredFiles, renamedAreasModelFiles } from '../lib/models';
import { makePng } from '../lib/png';
import {
  createOwnModel,
  createOwnQuiz,
  deleteModels,
  deleteQuizzes,
  quizName,
  unpublishModel,
} from '../lib/quiz-editor-fixture';
import {
  AREA_COLORS,
  attemptPath,
  pressStart,
  CORRECT_AREA,
  createQuizViaApi,
  localQueue,
  questionCard,
  type QuizFixture,
} from '../lib/quiz-player-fixture';
import { createResultsFixture, type ResultsFixture } from '../lib/quiz-results';
import { settle } from '../lib/routes';
import { modelRendered } from '../lib/scene';
import { readSeed } from '../lib/seed';
import { useSession } from '../lib/session';
import { catalogText, formatText, texts } from '../lib/texts';
import { areaIdIn, type TextureWithAreas } from '../lib/areas';

const SEED = {
  imageChapter: 'Základní tvary (ukázka)',
  group: '1. ročník (ukázka)',
  groupChapter: 'Kapitola pro skupinu (ukázka)',
} as const;
/** A marker in the uploaded picture's metadata: neither the browser nor the server may keep it (FILE-025, S3). */
const GPS_MARKER = 'GPS 49.1951N 16.6068E (exit)';
const p = texts['quiz-player'].player;
const ed = texts.chapters.editor;
const t = (ref: string) => catalogText(ref);
const fill = (template: string, values: Record<string, string | number>) =>
  Object.entries(values).reduce((text, [k, v]) => text.replace(`{${k}}`, String(v)), template);
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Texts of the questions of createQuizViaApi without the texture question, in order. */
const QUESTION = [
  'Která kost je nejdelší v lidském těle?',
  'Které kosti jsou v dolní končetině?',
  'Napište heslo kanárku.',
  'Přiřaďte k části kosti sval.',
  'Seřaďte části stehenní kosti od hlavy.',
] as const;

interface ExitV11 {
  /** Run newest first after the scenario (also when it stopped halfway). */
  cleanups: (() => Promise<unknown>)[];
  contexts: BrowserContext[];
  // scenario: student
  noLimit?: QuizFixture;
  timed?: QuizFixture;
  attemptId?: string;
  reading?: OwnChapter;
  deviceA?: Page;
  deviceB?: Page;
  // scenario: teacher overview
  ownDraft?: { id: string; name: string };
  broken?: { id: string; name: string };
  submitted?: ResultsFixture;
  // scenario: editor
  draft?: Draft;
  draftName?: string;
  imageId?: string;
  // scenario: groups
  chapter?: { id: string; name: string };
  groupName?: string;
  groupId?: string;
  code?: string;
  // scenario: model
  modelId?: string;
  modelName?: string;
  oldModelFileId?: string;
  oldViewerId?: string;
  oldTextureFileId?: string;
  quiz?: { id: string; name: string };
  resultId?: string;
}

const test = base.extend<{ exit: ExitV11 }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies by destructuring
  exit: async ({}, use) => {
    const state: ExitV11 = { cleanups: [], contexts: [] };
    test.setTimeout(420_000);
    await use(state);
    for (const context of state.contexts) await context.close().catch(() => undefined);
    for (const cleanup of state.cleanups.reverse()) await cleanup().catch(() => undefined);
  },
});
export { test };

const { Given, When, Then } = createBdd(test);
const h1 = (page: Page) => page.getByRole('heading', { level: 1 });

async function ok<T>(response: Awaited<ReturnType<APIRequestContext['get']>>, what: string): Promise<T> {
  if (!response.ok()) throw new Error(`${what}: ${response.status()} ${await response.text()}`);
  return (response.status() === 204 ? undefined : await response.json()) as T;
}

/** A page of `user` in a browser context of its own (a device), closed with the scenario. */
async function deviceOf(browser: Browser, exit: ExitV11, user: TestUser): Promise<Page> {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  exit.contexts.push(context);
  await useSession(context, user);
  return context.newPage();
}

async function withApi<T>(user: TestUser, body: (api: APIRequestContext) => Promise<T>): Promise<T> {
  const api = await apiAs(user);
  try {
    return await body(api);
  } finally {
    await api.dispose();
  }
}

async function idByName(user: TestUser, listing: 'chapters' | 'groups', name: string): Promise<string> {
  return withApi(user, async (api) => {
    const page = await ok<{ elements: { id: string; name: string }[] }>(
      await api.get(`/api/${listing}?name=${encodeURIComponent(name)}&size=50`),
      `${listing}?name=${name}`,
    );
    const found = page.elements.find((e) => e.name === name);
    expect(
      found,
      `${name} is not in /api/${listing}: run SEED=1 deploy.sh or scripts/seed/seed.ts (docs/history/v11-exit.md)`,
    ).toBeDefined();
    return found!.id;
  });
}

async function open(page: Page, path: string) {
  await page.goto(path);
  await settle(page);
}

// ------------------------------------------------------------------------------------------------- seed v1.1

Given('staging-like stack má seed data v1.1', async () => {
  for (const name of [SEED.imageChapter, SEED.groupChapter]) await idByName('alice', 'chapters', name);
  await idByName('alice', 'groups', SEED.group);
});

Then(
  'obrázek seed kapitoly {string} je uložený soubor, který student {string} stáhne',
  async ({ browser, exit }, name: string, user: TestUser) => {
    const id = await idByName('alice', 'chapters', name);
    interface Block {
      id: string;
      type: string;
      data: { level?: number; alt?: string; file?: { imageId?: string; url?: string } };
    }
    const chapter = await withApi(user, async (api) =>
      ok<{ content: { blocks: Block[] } }>(await api.get(`/api/chapters/${id}`), 'seed chapter'),
    );
    const at = chapter.content.blocks.findIndex((b) => b.type === 'image');
    const image = chapter.content.blocks[at]!;
    // CH-033: a stored file id, no data URL anywhere in the document (Done-list mutant of V11-11).
    expect(image.data.file).toEqual({ imageId: expect.any(String) });
    expect(JSON.stringify(chapter.content)).not.toContain('data:image');
    await withApi(user, async (api) => {
      const served = await api.get(`/api/chapters/images/${image.data.file!.imageId}`);
      expect([served.status(), served.headers()['content-type']]).toEqual([200, 'image/png']);
      // Exactly once: nginx drops the app's copy and adds its own (#234).
      expect(served.headers()['x-content-type-options']).toBe('nosniff');
    });
    // The reader shows it (a blob: URL: the file needs the token) in the subchapter whose heading comes before it.
    const heading = chapter.content.blocks
      .slice(0, at)
      .reverse()
      .find((b) => b.type === 'header' && b.data.level === 1);
    const page = await deviceOf(browser, exit, user);
    await open(page, `/chapters/${id}?subchapter=${heading!.id}`);
    const picture = page.getByRole('img', { name: image.data.alt! });
    await picture.scrollIntoViewIfNeeded();
    await expect(picture).toHaveAttribute('src', /^blob:/);
  },
);

Then(
  'seed skupina {string} učitelky {string} má člena {string}',
  async ({ browser, exit }, name: string, teacher: TestUser, member: string) => {
    const id = await idByName(teacher, 'groups', name);
    const page = await deviceOf(browser, exit, teacher);
    await open(page, `/courses/groups/${id}`);
    await expect(h1(page)).toHaveText(name);
    await expect(page.getByRole('list', { name: t('groups:detail.members.list') })).toContainText(
      formatText(t('groups:detail.members.login'), { login: member }),
    );
  },
);

Then(
  'seed kapitolu {string} student {string} čte a student {string} dostane 404',
  async ({ browser, exit }, name: string, member: TestUser, outsider: TestUser) => {
    const id = await idByName('alice', 'chapters', name);
    const page = await deviceOf(browser, exit, member);
    await open(page, `/chapters/${id}`);
    await expect(h1(page)).toHaveText(name);
    await withApi(outsider, async (api) => {
      expect((await api.get(`/api/chapters/${id}`)).status()).toBe(404);
      const listed = await ok<{ elements: { id: string }[] }>(
        await api.get(`/api/chapters?name=${encodeURIComponent(name)}`),
        'listing',
      );
      expect(listed.elements.map((e) => e.id)).not.toContain(id);
    });
  },
);

Then(
  'dokumentace ukáže návody v1.1 učitelce {string} i studentovi {string} podle rolí',
  // eslint-disable-next-line no-empty-pattern -- a step without fixtures still takes them as its first argument
  async ({}, teacher: TestUser, student: TestUser) => {
    const ids = (user: TestUser) =>
      withApi(user, async (api) =>
        (await ok<{ id: string; status: string }[]>(await api.get('/api/docs/guides'), 'guides'))
          .filter((e) => e.status === 'ready')
          .map((e) => e.id),
      );
    const teachers = await ids(teacher);
    for (const id of ['groups', 'chapter-access', 'dashboard']) expect(teachers, id).toContain(id);
    const students = await ids(student);
    for (const id of ['dashboard', 'group-join', 'quiz-view']) expect(students, id).toContain(id);
    for (const id of ['groups', 'chapter-access']) {
      expect(students, id).not.toContain(id);
      await withApi(student, async (api) => expect((await api.get(`/api/docs/guides/${id}`)).status()).toBe(404));
    }
  },
);

// ------------------------------------------------------------------------- student: offline, reading, overview

async function goToQuestion(page: Page, n: number) {
  await page
    .getByRole('navigation', { name: p.nav.label })
    .getByRole('button', { name: new RegExp(`^Otázka ${n}, `) })
    .click();
  await expect(questionCard(page, QUESTION[n - 1]!)).toBeVisible();
}

async function answer(page: Page, n: 1 | 2 | 4) {
  await goToQuestion(page, n);
  const card = questionCard(page, QUESTION[n - 1]!);
  if (n === 1) await card.getByRole('radio', { name: 'Stehenní kost' }).check();
  if (n === 2) {
    await card.getByRole('checkbox', { name: 'Stehenní kost' }).check();
    await card.getByRole('checkbox', { name: 'Lýtková kost' }).check();
  }
  if (n === 4) {
    await card
      .getByRole('combobox', { name: fill(p.matching.select, { item: 'Velký chocholík' }) })
      .selectOption({ label: 'Střední hýžďový sval' });
    await card
      .getByRole('combobox', { name: fill(p.matching.select, { item: 'Malý chocholík' }) })
      .selectOption({ label: 'Bedrokyčlostehenní sval' });
  }
}

const savedIn = (page: Page, n: number) =>
  expect(questionCard(page, QUESTION[n - 1]!).getByText(p.save.saved, { exact: true })).toBeVisible();

Given(
  'učitelka {string} publikovala pro exit kvíz bez časového limitu a minutový kvíz',
  async ({ exit }, user: TestUser) => {
    await withApi(user, async (api) => {
      exit.noLimit = await createQuizViaApi(api, { texture: false, timeLimit: 0 });
      exit.cleanups.push(() => withApi(user, (a) => deleteQuizViaApi(a, exit.noLimit!.id)));
      // Two minutes: the overview lists the five running attempts with the earliest deadlines, so this one is among them
      // whatever older attempts of bart's the other suites left (ASM-065), and it still runs while the overview is read.
      exit.timed = await createQuizViaApi(api, { texture: false, timeLimit: 2 });
      exit.cleanups.push(() => withApi(user, (a) => deleteQuizViaApi(a, exit.timed!.id)));
    });
    exit.reading = await ownChapterFixture();
    exit.cleanups.push(() => disposeOwnChapter(exit.reading));
  },
);

When(
  'student {string} na prvním zařízení zodpoví otázku 1 kvízu bez limitu',
  async ({ browser, exit }, user: TestUser) => {
    exit.deviceA = await deviceOf(browser, exit, user);
    await exit.deviceA.goto(attemptPath(exit.noLimit!));
    await pressStart(exit.deviceA);
    await expect(h1(exit.deviceA)).toHaveText(exit.noLimit!.name);
    await answer(exit.deviceA, 1);
    await savedIn(exit.deviceA, 1);
    exit.attemptId = await withApi(user, async (api) => {
      const state = await ok<{ running: { attemptId: string } | null }>(
        await api.get(`/api/attempts?quizId=${exit.noLimit!.id}`),
        'attempt state',
      );
      return state.running!.attemptId;
    });
  },
);

When('spojení vypadne a on bez spojení zodpoví otázky 2 a 4', async ({ exit }) => {
  const page = exit.deviceA!;
  await page.context().setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
  for (const n of [2, 4] as const) {
    await answer(page, n);
    await expect(questionCard(page, QUESTION[n - 1]!).getByText(p.save.retrying, { exact: true })).toBeVisible();
  }
});

Then('přehrávač hlásí výpadek se {int} odpověďmi uloženými v prohlížeči', async ({ exit }, count: number) => {
  const page = exit.deviceA!;
  const banner = page.getByText(p.offline.title, { exact: true }).locator('xpath=ancestor::*[@aria-live][1]');
  await expect(banner).toContainText(p.offline.kept);
  await expect(banner).toContainText(`${count} odpověd`);
  // ASM-062: the queue is under the user's id, this attempt and this tab (#234 T2), never a name or a token.
  await expect
    .poll(async () =>
      (await localQueue(page)).map((r) => [r.key.includes(`:${exit.attemptId}:`), r.questionIds.length]),
    )
    .toEqual([[true, count]]);
  expect((await localQueue(page))[0]!.key).toMatch(new RegExp(`^[0-9a-f-]{36}:${exit.attemptId}:[0-9a-f-]{36}$`));
});

When('bez spojení zavře okno, spojení se obnoví a kvíz otevře znovu', async ({ exit }) => {
  const page = exit.deviceA!;
  // The page asks before leaving with answers not on the server (beforeunload): the student leaves anyway.
  page.once('dialog', (dialog) => void dialog.accept());
  await page.goto('about:blank');
  await page.context().setOffline(false);
  await page.goto(attemptPath(exit.noLimit!));
  await expect(page.getByRole('heading', { level: 2, name: p.resume.title })).toBeVisible();
  await page.getByRole('button', { name: p.resume.continue }).click();
});

Then('server má odpovědi na otázky 1, 2 a 4 a v prohlížeči nic nečeká', async ({ exit }) => {
  await withApi('bart', async (api) => {
    await expect
      .poll(async () => {
        const attempt = await ok<{
          questions: { questionId: string; number: number }[];
          savedAnswers: { questionId: string }[];
        }>(await api.get(`/api/attempts/${exit.attemptId}`), 'attempt');
        const numbers = new Map(attempt.questions.map((q) => [q.questionId, q.number]));
        return attempt.savedAnswers.map((s) => numbers.get(s.questionId)).sort();
      })
      .toEqual([1, 2, 4]);
  });
  await expect.poll(() => localQueue(exit.deviceA!)).toEqual([]);
});

When('kvíz odešle', async ({ exit }) => {
  const page = exit.deviceA!;
  await page.getByRole('button', { name: p.nav.summary, exact: true }).click();
  await page.getByRole('button', { name: p.submit.confirm }).click();
});

Then('vidí výsledek kvízu bez limitu', async ({ exit }) => {
  const page = exit.deviceA!;
  await expect(page).toHaveURL(/\/quizzes\/results\/[^/]+$/);
  await expect(h1(page)).toHaveText(fill(texts['quiz-player'].result.heading, { name: exit.noLimit!.name }));
});

const progressBar = (page: Page) => page.getByRole('navigation', { name: /^Podkapitoly: / });

When('na prvním zařízení přečte dvě ze tří podkapitol exit kapitoly', async ({ exit }) => {
  const page = exit.deviceA!;
  const own = exit.reading!;
  await open(page, `/chapters/${own.id}`);
  await expect(h1(page)).toHaveText(own.name);
  await progressBar(page)
    .getByRole('button', { name: new RegExp(`^2\\. ${escape(own.subchapters[1]!)}`) })
    .click();
  // The reader writes at most once per 10 s per chapter (R56): wait for the server, not for a time.
  await withApi('bart', async (api) => {
    await expect
      .poll(
        async () => {
          const progress = await ok<{ lastSubchapterId: string | null; readSubchapterIds: string[] }>(
            await api.get(`/api/chapters/${own.id}/reading-progress`),
            'reading progress',
          );
          return `${progress.lastSubchapterId}:${progress.readSubchapterIds.length}`;
        },
        { timeout: 60_000, intervals: [1000] },
      )
      .toBe(`${own.subchapterIds[1]}:2`);
  });
});

When('spustí kvíz s časovým limitem a zodpoví v něm otázku 1', async ({ exit }) => {
  const page = exit.deviceA!;
  await page.goto(attemptPath(exit.timed!));
  await pressStart(page);
  await expect(h1(page)).toHaveText(exit.timed!.name);
  await answer(page, 1);
  await savedIn(page, 1);
});

const block = (page: Page, key: string) => page.getByRole('region', { name: t(`dashboard:${key}.title`) });

async function openOverview(page: Page) {
  await open(page, '/dashboard');
  await expect(h1(page)).toHaveText(texts.shell.nav.dashboard);
  await expect(page.getByText(/^Načítám blok/)).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
}

Then(
  'na druhém zařízení přehled studenta {string} ukazuje exit kapitolu s postupem 2 z 3, rozepsaný kvíz a výsledek',
  async ({ browser, exit }, user: TestUser) => {
    const page = await deviceOf(browser, exit, user);
    exit.deviceB = page;
    await openOverview(page);
    const reading = block(page, 'reading').getByRole('listitem').filter({ hasText: exit.reading!.name });
    await expect(reading).toContainText(fill(t('dashboard:reading.progress'), { read: 2, count: 3 }));
    const todo = block(page, 'todo').getByRole('listitem').filter({ hasText: exit.timed!.name });
    await expect(todo.getByRole('link', { name: new RegExp(`^${t('dashboard:todo.finish')}`) })).toBeVisible();
    await expect(block(page, 'results').getByRole('listitem').filter({ hasText: exit.noLimit!.name })).toBeVisible();
  },
);

When('na druhém zařízení klikne u exit kapitoly na Pokračovat', async ({ exit }) => {
  await block(exit.deviceB!, 'reading')
    .getByRole('listitem')
    .filter({ hasText: exit.reading!.name })
    .getByRole('link', { name: new RegExp(`^${t('dashboard:reading.continue')}`) })
    .click();
});

Then('otevře se exit kapitola na podkapitole 2', async ({ exit }) => {
  const page = exit.deviceB!;
  await expect.poll(() => new URL(page.url()).pathname).toBe(`/chapters/${exit.reading!.id}`);
  await expect.poll(() => new URL(page.url()).searchParams.get('subchapter')).toBe(exit.reading!.subchapterIds[1]);
  await expect(h1(page)).toHaveText(exit.reading!.name);
});

// ------------------------------------------------------------------------------------------- teacher overview

Given(
  'učitelka {string} má koncept kvízu, kvíz s nálezem a student {string} odevzdal její kvíz',
  async ({ exit }, _teacher: string, _student: string) => {
    exit.submitted = await createResultsFixture();
    exit.cleanups.push(() => exit.submitted!.cleanup());
    const model = await createOwnModel(quizName('Exit koule k opravě'));
    exit.cleanups.push(() => deleteModels([model.modelId]));
    const broken = await createOwnQuiz(quizName('Exit kvíz k opravě'), model);
    exit.cleanups.push(() => deleteQuizzes([broken.id]));
    // The finding: the model is unpublished after the quiz was saved (QZ-043 MODEL_NOT_PUBLISHED, QZ-047).
    await unpublishModel(model.modelId);
    // PV-8: the finding is a stored projection; the overview is opened only once the consumer has recorded it.
    await waitForQuizIssue(broken);
    exit.broken = { id: broken.id, name: broken.name };
    const draft = await createOwnQuiz(quizName('Exit koncept'));
    exit.cleanups.push(() => deleteQuizzes([draft.id]));
    exit.ownDraft = { id: draft.id, name: draft.name };
  },
);

When('učitelka {string} otevře přehled', async ({ browser, exit }, user: TestUser) => {
  exit.deviceA = await deviceOf(browser, exit, user);
  await openOverview(exit.deviceA);
});

Then('„Moje koncepty“ ukazují její exit koncept', async ({ exit }) => {
  const row = block(exit.deviceA!, 'drafts').getByRole('listitem').filter({ hasText: exit.ownDraft!.name });
  await expect(row.getByRole('link', { name: new RegExp(`^${t('dashboard:drafts.edit')}`) })).toHaveAttribute(
    'href',
    `/quizzes/${exit.ownDraft!.id}/edit`,
  );
});

Then('„Nově odevzdané kvízy“ ukazují exit kvíz s průměrem 50 % a nejhorší otázkou 2', async ({ exit }) => {
  const row = block(exit.deviceA!, 'submitted').getByRole('listitem').filter({ hasText: exit.submitted!.quiz.name });
  // bart answered 1 of 2 right: average 50 %, the worst question is the second (0 %).
  await expect(row).toContainText(/Průměr 50\s?%/);
  await expect(row).toContainText(/nejhorší otázka 2 \(0\s?%\)/);
});

Then('„Vyžaduje pozornost“ ukazuje exit kvíz s nálezem s odkazem na opravu', async ({ exit }) => {
  const row = block(exit.deviceA!, 'attention').getByRole('listitem').filter({ hasText: exit.broken!.name });
  await expect(row.getByRole('link', { name: new RegExp(`^${t('dashboard:attention.fix')}`) })).toHaveAttribute(
    'href',
    `/quizzes/${exit.broken!.id}/edit`,
  );
});

// ------------------------------------------------------------------------------- editor: local draft, picture

const nameField = (page: Page) => page.getByRole('textbox', { name: new RegExp(`^${ed.basics.name}`) });

Given('učitelka {string} má vlastní koncept kapitoly pro exit', async ({ browser, exit }, user: TestUser) => {
  exit.draft = await createOwnChapter(`Exit editor (e2e) ${randomUUID().slice(0, 8)}`);
  exit.cleanups.push(() => deleteChapters([exit.draft!.id]));
  exit.deviceA = await deviceOf(browser, exit, user);
});

When('v editoru kapitoly změní název a zavře okno bez uložení', async ({ exit }) => {
  const page = exit.deviceA!;
  acceptLeaveQuestion(page);
  exit.draftName = `${exit.draft!.name} rozepsáno`;
  await openEditor(page, `/chapters/${exit.draft!.id}/edit`);
  await nameField(page).fill(exit.draftName);
  // R57: written after five seconds of changes, under the user's id (NAV-007).
  await expect.poll(() => draftKeys(page), { timeout: 20_000 }).toEqual([expect.stringMatching(/^[^:]+:chapter:/)]);
  await page.goto('about:blank');
});

When('editor kapitoly znovu otevře', async ({ exit }) => {
  await openEditor(exit.deviceA!, `/chapters/${exit.draft!.id}/edit`);
});

Then('editor nabídne obnovení rozepsané verze a obnoví změněný název', async ({ exit }) => {
  const page = exit.deviceA!;
  const offer = page.getByRole('button', { name: ed.localDraft.restore });
  await expect(offer).toBeVisible({ timeout: 30_000 });
  await offer.click();
  await expect(nameField(page)).toHaveValue(exit.draftName!);
});

When('zvolí Zrušit', async ({ exit }) => {
  await exit.deviceA!.getByRole('button', { name: ed.actions.cancel, exact: true }).click();
});

Then('dialog odchodu nabízí Zůstat, Odejít bez uložení a Uložit jako koncept', async ({ exit }) => {
  const dialog = exit.deviceA!.getByRole('alertdialog', { name: ed.leave.title });
  for (const name of [ed.leave.stay, ed.leave.leave, ed.leave.saveDraft])
    await expect(dialog.getByRole('button', { name })).toBeVisible();
});

When('zvolí Uložit jako koncept', async ({ exit }) => {
  const page = exit.deviceA!;
  await page
    .getByRole('alertdialog', { name: ed.leave.title })
    .getByRole('button', { name: ed.leave.saveDraft })
    .click();
  await expect(page).toHaveURL(new RegExp(`/chapters/${exit.draft!.id}$`));
});

Then('server má kapitolu se změněným názvem a v prohlížeči nezůstala rozepsaná verze', async ({ exit }) => {
  await withApi('alice', async (api) => {
    const chapter = await ok<{ name: string }>(await api.get(`/api/chapters/${exit.draft!.id}`), 'chapter');
    expect(chapter.name).toBe(exit.draftName);
  });
  await expect.poll(() => draftKeys(exit.deviceA!)).toEqual([]);
});

When('do kapitoly nahraje obrázek 3200 × 1800 px s polohou GPS v metadatech a uloží', async ({ exit }) => {
  const page = exit.deviceA!;
  await openEditor(page, `/chapters/${exit.draft!.id}/edit`);
  await editorBox(page).click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  await page
    .getByRole('toolbar', { name: ed.toolbar.label })
    .getByRole('button', { name: ed.toolbar.insert, exact: true })
    .click();
  await page.getByRole('menuitem', { name: new RegExp(`^${ed.toolbar.image}`) }).click();
  const dialog = page.getByRole('dialog', { name: ed.image.title });
  const uploaded = page.waitForResponse(
    (r) => r.url().endsWith('/api/chapters/images') && r.request().method() === 'POST',
  );
  await dialog.getByLabel(ed.image.file).setInputFiles({
    name: 'fotka-s-polohou.png',
    mimeType: 'image/png',
    buffer: makePng(3200, 1800, { text: { Comment: GPS_MARKER } }),
  });
  const stored = (await (await uploaded).json()) as { imageId: string; width: number; height: number };
  // The browser shrank it before it left (R58): 3200 × 1800 became 2560 × 1440.
  expect([stored.width, stored.height]).toEqual([2560, 1440]);
  exit.imageId = stored.imageId;
  await dialog.getByRole('textbox', { name: new RegExp(ed.image.alt) }).fill('Barevný přechod (exit)');
  await dialog.getByRole('button', { name: ed.image.insert, exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: ed.actions.saveDraft, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/chapters/${exit.draft!.id}$`));
});

Then('kapitola nese obrázek jako soubor 2560 × 1440 px bez metadat a bez data URL', async ({ exit }) => {
  await withApi('alice', async (api) => {
    const chapter = await ok<{ content: { blocks: { type: string; data: { file?: unknown } }[] } }>(
      await api.get(`/api/chapters/${exit.draft!.id}`),
      'chapter',
    );
    expect(chapter.content.blocks.filter((b) => b.type === 'image').map((b) => b.data.file)).toEqual([
      { imageId: exit.imageId },
    ]);
    expect(JSON.stringify(chapter.content)).not.toContain('data:image');
    const served = await api.get(`/api/chapters/images/${exit.imageId}`);
    expect(served.status()).toBe(200);
    const bytes = await served.body();
    // FILE-025 / S3: the metadata the photo carried is gone (re-encoded in the browser, stripped by the server).
    expect(bytes.includes(Buffer.from(GPS_MARKER))).toBe(false);
    expect(bytes.includes(Buffer.from('tEXt'))).toBe(false);
    expect(bytes.includes(Buffer.from('eXIf'))).toBe(false);
  });
});

Then('student {string} obrázek konceptu nestáhne', async ({ exit }, user: TestUser) => {
  // FILE-026: a student cannot read a draft chapter, so its picture does not exist for them (D7).
  await withApi(user, async (api) =>
    expect((await api.get(`/api/chapters/images/${exit.imageId}`)).status()).toBe(404),
  );
});

// ----------------------------------------------------------------------------------------------------- groups

Given('učitelka {string} má publikovanou kapitolu pro exit skupin', async ({ browser, exit }, user: TestUser) => {
  const modelId = readSeed().model;
  if (!modelId) throw new Error('no seeded model: run the warm-up project first (lib/seed.ts)');
  // The students are known to the API once they have made a request (R61: only known users are found).
  for (const student of ['bart', 'erik'] as const) await withApi(student, (api) => api.get('/api/chapters?size=1'));
  const run = randomUUID().slice(0, 8);
  const name = `Exit kapitola skupin ${run} (e2e)`;
  await withApi(user, async (api) => {
    const created = await createChapterViaApi(api, { name, modelId });
    await ok(
      await api.post(`/api/chapters/${created.id}/publish`, {
        data: { version: created.version, access: { audience: 'all-authenticated' } },
      }),
      'publish',
    );
    exit.chapter = { id: created.id, name };
  });
  exit.groupName = `Exit skupina ${run} (e2e)`;
  exit.cleanups.push(() =>
    withApi(user, async (api) => {
      const current = await ok<{ version: number }>(await api.get(`/api/chapters/${exit.chapter!.id}`), 'chapter');
      await deleteChapterViaApi(api, { id: exit.chapter!.id, version: current.version });
    }),
  );
  exit.cleanups.push(() =>
    exit.groupId ? withApi(user, (api) => api.delete(`/api/groups/${exit.groupId}`)) : Promise.resolve(),
  );
  exit.deviceA = await deviceOf(browser, exit, user);
});

When('na stránce Skupiny založí skupinu a přidá do ní studenta {string}', async ({ exit }, login: string) => {
  const page = exit.deviceA!;
  await open(page, '/courses/groups');
  await page.getByRole('button', { name: t('groups:list.create.open') }).click();
  await page.getByLabel(new RegExp(t('groups:list.create.name'))).fill(exit.groupName!);
  await page.getByRole('button', { name: t('groups:list.create.submit') }).click();
  await expect(page).toHaveURL(/\/courses\/groups\/[A-Za-z0-9_-]+$/);
  exit.groupId = new URL(page.url()).pathname.split('/').pop()!;
  await expect(page.getByRole('heading', { level: 1, name: exit.groupName })).toBeVisible();
  await page.getByLabel(t('groups:detail.add.label')).fill(login);
  await page
    .getByRole('list', { name: t('groups:detail.add.results') })
    .getByRole('listitem')
    .filter({ hasText: formatText(t('groups:detail.members.login'), { login }) })
    .getByRole('button', { name: /^Přidat do skupiny/ })
    .click();
  await expect(page.getByRole('list', { name: t('groups:detail.members.list') })).toContainText(
    formatText(t('groups:detail.members.login'), { login }),
  );
});

async function chooseOption(page: Page, label: string, option: string) {
  await page.getByRole('button', { name: new RegExp(label) }).click();
  await page.getByRole('option', { name: option }).click();
}

When('kapitolu zpřístupní jen té skupině', async ({ exit }) => {
  const page = exit.deviceA!;
  await open(page, `/chapters/${exit.chapter!.id}`);
  const panel = page.getByRole('region', { name: t('access:title') });
  // Publishing granted it to every signed-in user: that goes first.
  await panel
    .getByRole('button', { name: /^Odebrat zpřístupnění: / })
    .first()
    .click();
  const dialog = page.getByRole('alertdialog', { name: t('access:remove.title') });
  await dialog.getByRole('button', { name: t('access:remove.confirm') }).click();
  await expect(dialog).toBeHidden();
  await expect(panel.getByText(t('access:warning.title'))).toBeVisible();
  await panel.getByRole('button', { name: t('access:add.title') }).click();
  await chooseOption(page, t('access:add.kind'), t('access:add.kinds.group'));
  await chooseOption(page, t('access:add.group.label'), exit.groupName!);
  await panel.getByRole('button', { name: t('access:add.submit') }).click();
  await expect(panel.getByRole('list', { name: t('access:list') })).toContainText(
    t('access:target.group').replace('{name}', exit.groupName!),
  );
  await expect(panel.getByText(t('access:warning.title'))).toBeHidden();
});

async function readsChapter(browser: Browser, exit: ExitV11, user: TestUser) {
  const page = await deviceOf(browser, exit, user);
  await open(page, `/chapters/${exit.chapter!.id}`);
  await expect(h1(page)).toHaveText(exit.chapter!.name);
  // A student never gets the access panel.
  await expect(page.getByRole('heading', { name: t('access:title') })).toHaveCount(0);
}

Then('student {string} exit kapitolu skupin čte', async ({ browser, exit }, user: TestUser) => {
  await readsChapter(browser, exit, user);
});

Then(
  'student {string} exit kapitolu skupin nevidí ani ve výpisu a v detailu dostane 404',
  async ({ browser, exit }, user: TestUser) => {
    await withApi(user, async (api) => {
      expect((await api.get(`/api/chapters/${exit.chapter!.id}`)).status()).toBe(404);
      const listed = await ok<{ elements: { id: string }[] }>(
        await api.get(`/api/chapters?name=${encodeURIComponent(exit.chapter!.name)}`),
        'listing',
      );
      expect(listed.elements).toEqual([]);
    });
    const page = await deviceOf(browser, exit, user);
    await open(page, `/chapters/${exit.chapter!.id}`);
    await expect(h1(page)).toHaveText(t('common:unavailable.title'));
    await expect(page.getByText(t('common:unavailable.text'))).toBeVisible();
  },
);

When(
  'učitelka {string} vygeneruje kód pro zápis a student {string} se jím zapíše',
  async ({ browser, exit }, _teacher: string, student: TestUser) => {
    const page = exit.deviceA!;
    await open(page, `/courses/groups/${exit.groupId}`);
    await page.getByRole('button', { name: t('groups:detail.code.generate') }).click();
    const shown = page.getByRole('alertdialog').getByText(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    await expect(shown).toBeVisible();
    exit.code = ((await shown.textContent()) ?? '').trim();
    expect(exit.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const join = await deviceOf(browser, exit, student);
    await open(join, '/courses/join');
    await join.getByLabel(new RegExp(t('groups:join.label'))).fill(exit.code.toLowerCase());
    await join.getByRole('button', { name: t('groups:join.submit'), exact: true }).click();
    await expect(join.getByText(t('groups:join.done').replace('{name}', exit.groupName!))).toBeVisible();
  },
);

When('učitelka {string} odebere ze skupiny studenta {string}', async ({ exit }, _teacher: string, login: string) => {
  const page = exit.deviceA!;
  await open(page, `/courses/groups/${exit.groupId}`);
  await page
    .getByRole('list', { name: t('groups:detail.members.list') })
    .getByRole('listitem')
    .filter({ hasText: formatText(t('groups:detail.members.login'), { login }) })
    .getByRole('button', { name: /^Odebrat ze skupiny: / })
    .click();
  const dialog = page.getByRole('alertdialog', { name: t('groups:detail.members.removeTitle') });
  await dialog.getByRole('button', { name: t('groups:detail.members.removeConfirm') }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('list', { name: t('groups:detail.members.list') })).not.toContainText(
    formatText(t('groups:detail.members.login'), { login }),
  );
});

Then('student {string} exit kapitolu skupin hned dostane 404', async ({ exit }, user: TestUser) => {
  // CRS-016 / S6: membership is read on every request – no polling, the very next request is refused.
  await withApi(user, async (api) => expect((await api.get(`/api/chapters/${exit.chapter!.id}`)).status()).toBe(404));
});

// ------------------------------------------------------------------------------ model in use: impact, old tree

interface ModelDetail {
  version: number;
  viewerFileId: string | null;
  model: { id: string };
  otherTextures: ({ id: string; textureFileId: string } & TextureWithAreas)[];
}

Given(
  'učitelka {string} má model s kvízem na texturu a student {string} má výsledek i běžící pokus',
  async ({ browser, exit }, teacher: TestUser, student: TestUser) => {
    const suffix = randomUUID().slice(0, 8);
    exit.modelName = `Exit koule s dopadem ${suffix}`;
    await withApi(teacher, async (alice) => {
      exit.modelId = await createModelViaApi(alice, { name: exit.modelName!, publish: true });
      exit.cleanups.push(() => deleteModels([exit.modelId!]));
      const before = await ok<ModelDetail>(await alice.get(`/api/models/${exit.modelId}`), 'model');
      const texture = before.otherTextures[0]!;
      exit.oldModelFileId = before.model.id;
      exit.oldViewerId = before.viewerFileId ?? before.model.id;
      exit.oldTextureFileId = texture.textureFileId;
      const name = `Exit kvíz nad koulí ${suffix}`;
      const created = await ok<{ id: string; version: number }>(
        await alice.post('/api/quizzes', {
          headers: { 'Idempotency-Key': randomUUID() },
          data: {
            name,
            description: 'Kvíz exit-v11 pro dopady úpravy modelu (V11-9).',
            chapterId: null,
            timeLimit: 0,
            maxAttempts: null,
            showCorrectAnswers: false,
            questions: [
              {
                type: 'TEXTURE_CLICK',
                questionText: 'Označte na modelu severní pól.',
                points: 1,
                modelId: exit.modelId,
                textureId: texture.id,
                key: { type: 'TEXTURE_CLICK', areaId: areaIdIn(texture, AREA_COLORS[CORRECT_AREA]) },
              },
            ],
          },
        }),
        'create quiz',
      );
      exit.quiz = { id: created.id, name };
      exit.cleanups.push(() => withApi(teacher, (a) => deleteQuizViaApi(a, created.id)));
      await ok(
        await alice.post(`/api/quizzes/${created.id}/publish`, { data: { version: created.version } }),
        'publish',
      );
      // The usage projection learns about the quiz (QuizModelsChanged), so the replacement keeps the old tree (MOD-020).
      await expect
        .poll(
          async () =>
            (await ok<{ quizzes: unknown[] }>(await alice.get(`/api/models/${exit.modelId}/usage`), 'usage')).quizzes
              .length,
          { timeout: 30_000 },
        )
        .toBe(1);
    });
    await withApi(student, async (bart) => {
      const first = await ok<{ attemptId: string }>(
        await bart.post('/api/attempts', { data: { quizId: exit.quiz!.id } }),
        'start attempt',
      );
      const result = await ok<{ id: string }>(
        await bart.post(`/api/attempts/${first.attemptId}/submit`, {
          headers: { 'Idempotency-Key': randomUUID() },
          data: { answers: [] },
        }),
        'submit attempt',
      );
      exit.resultId = result.id;
      // A second attempt stays running over the same (old) model version.
      await ok(await bart.post('/api/attempts', { data: { quizId: exit.quiz!.id } }), 'start second attempt');
    });
    exit.deviceA = await deviceOf(browser, exit, teacher);
  },
);

When('učitelka {string} ve formuláři modelu nahradí soubory a uloží', async ({ exit }, _teacher: string) => {
  const page = exit.deviceA!;
  await page.goto(`/models/${exit.modelId}/edit`);
  await expect(h1(page)).toContainText(exit.modelName!);
  // #244: stored files stay unless removed; this flow replaces the whole set.
  await removeStoredFiles(page);
  // MOD-030: the same files would pair one to one and lose nothing; a renamed areas texture is a new texture.
  const files = renamedAreasModelFiles();
  await pickFiles(fileInput(page), files);
  await expectFilesClean(
    page,
    files.map((f) => f.name),
  );
  await page.getByRole('button', { name: texts.models.form.save, exact: true }).click();
});

Then('před uložením vidí dialog dopadů s exit kvízem', async ({ exit }) => {
  const dialog = exit.deviceA!.getByRole('alertdialog', { name: texts.models.form.impact.title });
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  await expect(dialog.getByRole('link', { name: new RegExp(escape(exit.quiz!.name)) })).toHaveAttribute(
    'href',
    `/quizzes/${exit.quiz!.id}/edit`,
  );
  await expect(dialog.getByRole('button', { name: texts.models.form.impact.back })).toBeVisible();
});

When('zvolí Uložit i tak', async ({ exit }) => {
  const page = exit.deviceA!;
  await page
    .getByRole('alertdialog', { name: texts.models.form.impact.title })
    .getByRole('button', { name: texts.models.form.impact.save })
    .click();
  await expect(h1(page)).toHaveText(exit.modelName!, { timeout: 90_000 });
});

Then('model má nové soubory', async ({ exit }) => {
  await withApi('alice', async (api) =>
    expect
      .poll(async () => (await ok<ModelDetail>(await api.get(`/api/models/${exit.modelId}`), 'model')).model.id, {
        timeout: 90_000,
      })
      .not.toBe(exit.oldModelFileId),
  );
});

/** Opens `path` as the student and waits for the scene; every model file the page asked for was served (200). */
async function sceneOfOldVersion(page: Page, exit: ExitV11, go: () => Promise<void>) {
  const statuses: number[] = [];
  const listener = (r: { url: () => string; status: () => number }) => {
    if (r.url().includes(`/api/models/${exit.modelId}/files/`)) statuses.push(r.status());
  };
  page.on('response', listener);
  try {
    await go();
    await modelRendered(page);
    expect(statuses.length).toBeGreaterThan(0);
    expect(statuses.every((s) => s === 200)).toBe(true);
  } finally {
    page.off('response', listener);
  }
}

Then(
  'student {string} ve výsledku i v běžícím pokusu vidí scénu původní verze',
  async ({ browser, exit }, user: TestUser) => {
    await withApi(user, async (api) => {
      // FILE-028: the older files, for his snapshot.
      expect((await api.get(`/api/models/${exit.modelId}/files/${exit.oldViewerId}`)).status()).toBe(200);
      expect((await api.get(`/api/models/${exit.modelId}/files/${exit.oldTextureFileId}`)).status()).toBe(200);
    });
    const page = await deviceOf(browser, exit, user);
    await sceneOfOldVersion(page, exit, async () => {
      await page.goto(`/quizzes/results/${exit.resultId}`);
      await page.getByRole('button', { name: /^Otázka 1, / }).click();
    });
    await sceneOfOldVersion(page, exit, async () => {
      await page.goto(attemptPath({ id: exit.quiz!.id, name: exit.quiz!.name, version: 0, modelId: exit.modelId! }));
      await expect(page.getByRole('heading', { level: 2, name: p.resume.title })).toBeVisible();
      await page.getByRole('button', { name: p.resume.continue }).click();
    });
  },
);

Then('student {string} soubor původní verze nestáhne', async ({ exit }, user: TestUser) => {
  await withApi(user, async (api) =>
    expect((await api.get(`/api/models/${exit.modelId}/files/${exit.oldViewerId}`)).status()).toBe(404),
  );
});
