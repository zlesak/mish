// Steps of features/exit-an.feature (AN-10, docs/history/an-exit.md). The seed above the thresholds is `seed:analytics`
// (lib/seed-analytics.ts); every scenario that writes makes its own chapter and quizzes as alice and deletes them, also
// when it fails. The database is only read (lib/stack-db.ts), never written. Texts by "<namespace>:<key>" of the cs
// catalogs (lib/texts.ts).
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, type APIRequestContext, type Page, type Request } from '@playwright/test';
import { createBdd, test as base } from 'playwright-bdd';
import { apiAs, settle as settleOperation, tokenFile } from '../lib/api';
import type { TestUser } from '../lib/keycloak';
import { pressStart, questionCard } from '../lib/quiz-player-fixture';
import { settle } from '../lib/routes';
import { ANALYTICS_SEED, ensureAnalyticsSeed, OTHERS, READERS, type AnalyticsSeed } from '../lib/seed-analytics';
import { readSeed } from '../lib/seed';
import { useSession } from '../lib/session';
import { mongoEval, pseudonymOf, subjectOf } from '../lib/stack-db';
import { catalogText, texts } from '../lib/texts';
import { areaIdIn, type TextureWithAreas } from '../lib/areas';

interface Own {
  chapter: { id: string; name: string; subchapterIds: string[] };
  hidden: { id: string; name: string };
  revealed: { id: string; name: string };
}
interface ExitAn {
  seed?: AnalyticsSeed;
  own?: Own;
  /** When the scenario began writing (records newer than this are the scenario's). */
  since: Date;
  cleanups: (() => Promise<unknown>)[];
  ingest: Request[];
  exported?: { op: { id: string; resource?: { location?: string } | null }; lines: XapiLine[] };
}
interface XapiLine {
  id: string;
  version: string;
  actor: { objectType: string; account: { homePage: string; name: string } };
  verb: { id: string };
  object: { id: string };
}

const test = base.extend<{ an: ExitAn }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies by destructuring
  an: async ({}, use) => {
    const state: ExitAn = { since: new Date(), cleanups: [], ingest: [] };
    test.setTimeout(420_000); // the first run waits for the seed's close job (about 2.5 min)
    await use(state);
    for (const cleanup of state.cleanups.reverse()) await cleanup().catch(() => undefined);
  },
});
export { test };

const { Given, When, Then, After } = createBdd(test);
const t = (ref: string) => catalogText(ref);
const p = texts['quiz-player'].player;
const fill = (template: string, values: Record<string, string | number>) =>
  Object.entries(values).reduce((s, [k, v]) => s.replace(`{${k}}`, String(v)), template);
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const h1 = (page: Page) => page.getByRole('heading', { level: 1 });
const progressBar = (page: Page) => page.getByRole('navigation', { name: /^Podkapitoly: / });

async function ok<T>(response: Awaited<ReturnType<APIRequestContext['get']>>, what: string): Promise<T> {
  if (!response.ok()) throw new Error(`${what}: ${response.status()} ${await response.text()}`);
  return (response.status() === 204 ? undefined : await response.json()) as T;
}

async function withApi<T>(user: TestUser, body: (api: APIRequestContext) => Promise<T>): Promise<T> {
  const api = await apiAs(user);
  try {
    return await body(api);
  } finally {
    await api.dispose();
  }
}

async function open(page: Page, path: string) {
  await page.goto(path);
  await settle(page);
}

/** The pseudonym of a test user: the subject of their (kept) token, through the stack's key. */
async function pseudonymOfUser(user: TestUser): Promise<{ sub: string; k: string }> {
  await withApi(user, async () => undefined); // makes sure a current token is kept
  const { token } = JSON.parse(readFileSync(tokenFile(user), 'utf8')) as { token: string };
  const sub = subjectOf(token);
  return { sub, k: pseudonymOf(sub) };
}

/** Records of `k` stored since `since`, by category (verb + object type). */
/**
 * Counts per `verb:object type` of the learner's records since `since`; with `own`, only those about that chapter and
 * its two quizzes – bart is used by other scenarios that run at the same time (the objection one opens another chapter).
 */
function categoriesOf(k: string, since: Date, own?: Own): Record<string, number> {
  const scope = own
    ? {
        $or: [
          { 'o.id': { $in: [own.chapter.id, own.hidden.id, own.revealed.id] } },
          { 'c.chapterId': own.chapter.id },
          { 'c.quizId': { $in: [own.hidden.id, own.revealed.id] } },
        ],
      }
    : {};
  const rows = mongoEval<{ _id: string; n: number }[]>(
    `return db.analytics_statements.aggregate([
       { $match: { k: ${JSON.stringify(k)}, stored: { $gte: new Date(${JSON.stringify(since.toISOString())}) }, ...${JSON.stringify(scope)} } },
       { $group: { _id: { $concat: ['$v', ':', '$o.t'] }, n: { $sum: 1 } } }
     ]).toArray();`,
  );
  return Object.fromEntries(rows.map((r) => [r._id, r.n]));
}

// --------------------------------------------------------------------------------------------- seed above thresholds

Given('stack má seed analytiky', async ({ an }) => {
  an.seed = await ensureAnalyticsSeed();
});

interface OverviewQuestion {
  questionId: string;
  discrimination?: number | null;
  timedOutShare?: number;
  wrongAnswers?: { kind: string; text?: string; count: number }[];
  areaConfusion?: { color: string; count: number }[] | null;
}

Then(
  'přehled kvízu analytiky má u každé otázky rozlišovací schopnost a nejčastější špatnou odpověď „tibie“',
  async ({ an }) => {
    const overview = await withApi('alice', async (api) =>
      ok<{ questions: OverviewQuestion[] }>(
        await api.get(`/api/results/overview?quizId=${an.seed!.quizId}`),
        'overview',
      ),
    );
    expect(overview.questions).toHaveLength(3);
    for (const q of overview.questions) expect(typeof q.discrimination).toBe('number');
    const open = overview.questions[1]!;
    expect(open.wrongAnswers?.some((w) => w.kind === 'text' && w.text === ANALYTICS_SEED.wrongText)).toBe(true);
    // Two late students left every question unanswered when time ran out (AN-021).
    for (const q of overview.questions) expect(q.timedOutShare).toBeGreaterThan(0);
    // Two areas were picked: the right one by the readers, another by the others (AN-023).
    expect(overview.questions[2]!.areaConfusion?.length).toBeGreaterThanOrEqual(2);
  },
);

Then('dosah kapitoly analytiky je nad prahem 5 studentů a nese jen počty', async ({ an }) => {
  const reach = await withApi('alice', async (api) =>
    ok<{
      learnerCount: number | null;
      sufficient: boolean;
      subchapters: {
        subchapterId: string;
        opened: number | null;
        completed: number | null;
        medianDwellMs: number | null;
      }[];
    }>(await api.get(`/api/analytics/chapters/${an.seed!.chapterId}/reach`), 'reach'),
  );
  expect(reach.sufficient).toBe(true);
  expect(reach.learnerCount).toBeGreaterThanOrEqual(READERS.length + OTHERS.length);
  expect(Object.keys(reach).sort()).toEqual([
    'chapterId',
    'learnerCount',
    'readingTimeMeasured',
    'subchapters',
    'sufficient',
  ]);
  const first = reach.subchapters.find((s) => s.subchapterId === ANALYTICS_SEED.subchapterIds[0])!;
  // At least 5 did and 5 did not: the counts show (AN-026), the median reading time of the readers too.
  expect(first.completed).toBeGreaterThanOrEqual(5);
  expect(first.medianDwellMs).toBeGreaterThan(0);
  for (const s of reach.subchapters)
    expect(Object.keys(s).sort()).toEqual(['completed', 'medianDwellMs', 'opened', 'subchapterId', 'title']);
});

Then('studium a výsledek kvízu analytiky ukazují obě skupiny jako pásma po 5 bodech', async ({ an }) => {
  type Group = { count: number; average: number } | null;
  const impact = await withApi('alice', async (api) =>
    ok<{ readers: Group; others: Group }>(
      await api.get(`/api/analytics/quizzes/${an.seed!.quizId}/study-impact`),
      'study impact',
    ),
  );
  for (const group of [impact.readers, impact.others]) {
    expect(group).not.toBeNull();
    expect(group!.count).toBeGreaterThanOrEqual(5);
    // AN-029: only the lower bound of a 5-point band, never the exact mean.
    expect(Number.isInteger(group!.average)).toBe(true);
    expect(group!.average % 5).toBe(0);
  }
  // The readers answered everything right, the others and the late ones nothing right.
  expect(impact.readers!.average).toBeGreaterThan(impact.others!.average);
});

// ------------------------------------------------------------------------------------- student: records and pseudonym

const OWN_SUBCHAPTERS = ['Pánev', 'Stehno', 'Bérec'] as const;

function ownQuizInput(
  name: string,
  chapterId: string,
  texture: { modelId: string; textureId: string; areaId: string },
  reveal: boolean,
) {
  return {
    name,
    description: 'Kvíz exitu analytiky.',
    chapterId,
    timeLimit: 0,
    maxAttempts: null,
    showCorrectAnswers: reveal,
    questions: [
      {
        type: 'SINGLE_CHOICE',
        questionText: 'Která kost je nejdelší? (exit analytiky)',
        points: 1,
        options: [
          { itemId: 'a', text: 'Stehenní kost' },
          { itemId: 'b', text: 'Holenní kost' },
        ],
        key: { type: 'SINGLE_CHOICE', correctItemId: 'a' },
      },
      {
        type: 'OPEN_TEXT',
        questionText: 'Latinský název stehenní kosti? (exit analytiky)',
        points: 1,
        key: { type: 'OPEN_TEXT', acceptableAnswers: ['femur'], exactMatch: false },
      },
      {
        type: 'TEXTURE_CLICK',
        questionText: 'Označte severní pól. (exit analytiky)',
        points: 1,
        modelId: texture.modelId,
        textureId: texture.textureId,
        key: { type: 'TEXTURE_CLICK', areaId: texture.areaId },
      },
    ],
  };
}

Given(
  'učitelka {string} má pro exit analytiky kapitolu se třemi podkapitolami a k ní dva kvízy s otázkou na model',
  async ({ an }, user: TestUser) => {
    const run = `${process.pid}-${Date.now().toString(36)}`;
    an.own = await withApi(user, async (api) => {
      const modelId = readSeed().model;
      if (!modelId) throw new Error('no seeded model: run the warm-up project first');
      const model = await ok<{ otherTextures: (TextureWithAreas & { id: string })[] }>(
        await api.get(`/api/models/${modelId}`),
        'model',
      );
      const texture = model.otherTextures.find((x) => x.name === 'Oblasti') ?? model.otherTextures[0]!;
      const textureId = texture.id;
      const areaId = areaIdIn(texture, '#ff0000');
      const subchapterIds = ['ex1', 'ex2', 'ex3'];
      const blocks = OWN_SUBCHAPTERS.flatMap((title, i) => [
        { id: subchapterIds[i], type: 'header', data: { text: title, level: 1 } },
        { id: `ex-odstavec${i + 1}`, type: 'paragraph', data: { text: `Text podkapitoly ${i + 1}.` } },
      ]);
      const name = `Kapitola exitu analytiky ${run}`;
      const chapter = await ok<{ id: string; version: number }>(
        await api.post('/api/chapters', {
          headers: { 'Idempotency-Key': randomUUID() },
          data: { name, content: { blocks }, mainModelId: modelId },
        }),
        'create chapter',
      );
      an.cleanups.push(() =>
        withApi(user, async (a) => {
          const current = await a.get(`/api/chapters/${chapter.id}`);
          if (current.ok())
            await a.delete(
              `/api/chapters/${chapter.id}?version=${((await current.json()) as { version: number }).version}`,
            );
        }),
      );
      await ok(
        await api.post(`/api/chapters/${chapter.id}/publish`, {
          data: { version: chapter.version, access: { audience: 'all-authenticated' } },
        }),
        'publish',
      );
      const quiz = async (reveal: boolean) => {
        const quizName = `${reveal ? 'Kvíz s odpověďmi' : 'Kvíz bez odpovědí'} exitu analytiky ${run}`;
        const created = await ok<{ id: string; version: number }>(
          await api.post('/api/quizzes', {
            headers: { 'Idempotency-Key': randomUUID() },
            data: ownQuizInput(quizName, chapter.id, { modelId, textureId, areaId }, reveal),
          }),
          'create quiz',
        );
        an.cleanups.push(() =>
          withApi(user, async (a) => {
            const current = await a.get(`/api/quizzes/${created.id}/summary`);
            if (current.ok())
              await a.delete(
                `/api/quizzes/${created.id}?version=${((await current.json()) as { version: number }).version}`,
              );
          }),
        );
        await ok(
          await api.post(`/api/quizzes/${created.id}/publish`, { data: { version: created.version } }),
          'publish',
        );
        return { id: created.id, name: quizName };
      };
      return {
        chapter: { id: chapter.id, name, subchapterIds },
        hidden: await quiz(false),
        revealed: await quiz(true),
      };
    });
    an.since = new Date(Date.now() - 1_000);
  },
);

When(
  'student {string} v prohlížeči přečte dvě podkapitoly exit kapitoly',
  async ({ page, context, an }, user: TestUser) => {
    await useSession(context, user);
    const own = an.own!;
    await open(page, `/chapters/${own.chapter.id}`);
    await expect(h1(page)).toHaveText(own.chapter.name);
    await page.waitForTimeout(1_500); // a reading time over the collector's 1 s minimum
    await progressBar(page)
      .getByRole('button', { name: new RegExp(`^2\\. ${escape(OWN_SUBCHAPTERS[1])}`) })
      .click();
    // The reader writes at most once per 10 s per chapter (R56): wait for the server, not for a time.
    await withApi(user, async (api) => {
      await expect
        .poll(
          async () =>
            (
              await ok<{ readSubchapterIds: string[] }>(
                await api.get(`/api/chapters/${own.chapter.id}/reading-progress`),
                'reading progress',
              )
            ).readSubchapterIds.length,
          { timeout: 60_000, intervals: [1000] },
        )
        .toBe(2);
    });
    // Leaving the chapter sends the collector's batch with the reading times (R78: on hide).
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
  },
);

async function goToQuestion(page: Page, n: number, text: string) {
  await page
    .getByRole('navigation', { name: p.nav.label })
    .getByRole('button', { name: new RegExp(`^Otázka ${n}, `) })
    .click();
  await expect(questionCard(page, text)).toBeVisible();
}

When('kvíz bez zobrazení správných odpovědí vyplní v přehrávači špatně a odešle', async ({ page, an }) => {
  const quiz = an.own!.hidden;
  await open(page, `/quizzes/${quiz.id}/attempt`);
  await pressStart(page);
  await expect(h1(page)).toHaveText(quiz.name);
  await goToQuestion(page, 1, 'Která kost je nejdelší? (exit analytiky)');
  await questionCard(page, 'Která kost je nejdelší? (exit analytiky)')
    .getByRole('radio', { name: 'Holenní kost' })
    .check();
  await goToQuestion(page, 2, 'Latinský název stehenní kosti? (exit analytiky)');
  await questionCard(page, 'Latinský název stehenní kosti? (exit analytiky)')
    .getByRole('textbox', { name: p.open.label })
    .fill(ANALYTICS_SEED.wrongText);
  // The texture question stays unanswered: an unanswered area is a missed area (AN-032).
  await page.getByRole('button', { name: p.nav.summary, exact: true }).click();
  await page.getByRole('button', { name: p.submit.confirm }).click();
  await expect(page).toHaveURL(/\/quizzes\/results\/[^/]+$/);
});

When('kvíz se zobrazením správných odpovědí odešle bez odpovědí', async ({ an }) => {
  await withApi('bart', async (api) => {
    const attempt = await ok<{ attemptId: string }>(
      await api.post('/api/attempts', {
        headers: { 'Idempotency-Key': randomUUID() },
        data: { quizId: an.own!.revealed.id },
      }),
      'start',
    );
    await ok(
      await api.post(`/api/attempts/${attempt.attemptId}/submit`, {
        headers: { 'Idempotency-Key': randomUUID() },
        data: { answers: [] },
      }),
      'submit',
    );
  });
});

Then(
  'v analytice jsou jeho nové záznamy otevření kapitoly, dočtení dvou podkapitol, doby čtení a obou pokusů pod pseudonymem',
  async ({ an }) => {
    const { k } = await pseudonymOfUser('bart');
    // T1 go through the outbox (eventual): wait until every kind has arrived.
    await expect
      .poll(() => categoriesOf(k, an.since, an.own), { timeout: 60_000, intervals: [1000] })
      .toMatchObject({
        'experienced:chapter': 1,
        'completed:subchapter': 2,
        'attempted:quiz': 2,
        'completed:quiz': 2,
      });
    expect(categoriesOf(k, an.since, an.own)['experienced:subchapter']).toBeGreaterThanOrEqual(1);
  },
);

Then('žádný nový záznam analytiky ani učební událost v outboxu nenese jeho sub, jméno ani e-mail', async ({ an }) => {
  const { sub, k } = await pseudonymOfUser('bart');
  const needles = [sub, 'bart@example.com', 'Bart Student', 'Bart'];
  const found = mongoEval<{ statements: number; outbox: number; leaked: string[] }>(
    `const since = new Date(${JSON.stringify(an.since.toISOString())});
     const needles = ${JSON.stringify(needles)};
     const statements = db.analytics_statements.find({ stored: { $gte: since } }).toArray();
     const outbox = db.kit_outbox.find({ 'envelope.type': 'LearningEventRecorded', createdAt: { $gte: since } }).toArray();
     const leaked = [];
     for (const doc of [...statements, ...outbox]) {
       const text = EJSON.stringify(doc);
       for (const n of needles) if (text.includes(n)) leaked.push(n);
     }
     return { statements: statements.filter((d) => d.k === ${JSON.stringify(k)}).length,
              outbox: outbox.filter((d) => d.envelope.data.k === ${JSON.stringify(k)}).length, leaked };`,
  );
  expect(found.statements).toBeGreaterThan(0);
  // The T1 records went through the outbox with the pseudonym only (R72).
  expect(found.outbox).toBeGreaterThan(0);
  expect(found.leaked).toEqual([]);
});

const dataRegion = (page: Page) => page.getByRole('region', { name: t('profile:data.title') });
const studyRegion = (page: Page) => page.getByRole('region', { name: t('study:title') });
const recordsTable = (page: Page) => page.getByRole('table', { name: t('profile:data.records.caption') });

Then('„Data o mém učení“ v profilu mu ukazují záznamy každého z těchto druhů', async ({ page }) => {
  await open(page, '/profile');
  await expect(dataRegion(page)).toBeVisible();
  const table = recordsTable(page);
  await expect(table).toBeVisible();
  for (const name of ['Otevření kapitoly', 'Dočtení podkapitoly', 'Začátek pokusu o kvíz', 'Doba čtení podkapitoly']) {
    const row = table.getByRole('row').filter({ hasText: name });
    await expect(row).toHaveCount(1);
    // (the cell starts with its column's name, shown on a narrow window)
    await expect(row.getByRole('cell').last()).not.toHaveText(/^\D*0$/);
  }
});

Then(
  '„Moje studium“ mu doporučí exit kapitolu a oblast „Severní pól“ jmenuje jen u kvízu se zobrazením správných odpovědí',
  async ({ page, an }) => {
    const study = studyRegion(page);
    await expect(study).toBeVisible();
    const own = an.own!;
    // AN-031 (#316): both quizzes of the exit chapter are weak, the chapter is still recommended exactly once
    const chapterTip = fill(t('study:tips.chapter'), { name: own.chapter.name });
    await expect(study.getByText(chapterTip)).toHaveCount(1);
    const hidden = study.getByRole('listitem').filter({ hasText: own.hidden.name });
    const revealed = study.getByRole('listitem').filter({ hasText: own.revealed.name });
    await expect(hidden).toHaveCount(1);
    await expect(revealed).toHaveCount(1);
    // AN-032: the area is the answer key in the student's words: named only for a result that may show it (R47).
    await expect(revealed).toContainText('Severní pól');
    await expect(hidden).not.toContainText('Severní pól');
    await expect(hidden).not.toContainText(t('study:weak.areas').split('{')[0]!.trim());
  },
);

// ------------------------------------------------------------------------------------------------ teacher views

When('uživatel {string} otevře přehled kvízu analytiky', async ({ page, context, an }, user: TestUser) => {
  await useSession(context, user);
  await open(page, `/quizzes/${an.seed!.quizId}/results`);
});

const quality = (page: Page) => page.getByRole('table', { name: t('quiz-results:overview.quality.caption') });

Then('„Kvalita otázek“ má tři otázky s rozlišovací schopností, nezodpovězenými a došlým časem', async ({ page }) => {
  const table = quality(page);
  await expect(table).toBeVisible();
  await expect(table.getByRole('row')).toHaveCount(4); // header + 3 questions
  for (const name of ['discrimination', 'unanswered', 'timedOut', 'success'])
    await expect(table.getByRole('columnheader', { name: t(`quiz-results:overview.quality.${name}`) })).toBeVisible();
  // Above 10 first attempts no question says "too little data" (AN-020).
  await expect(table.getByText(t('quiz-results:overview.quality.notEnough'))).toHaveCount(0);
  await expect(table.getByText(/Zatím málo dat/)).toHaveCount(0);
});

async function details(page: Page, n: number) {
  await page
    .getByRole('button', { name: t('quiz-results:overview.quality.expand').replace('{number, number}', String(n)) })
    .click();
}

Then('podrobnosti otázky 2 ukazují „tibie“ mezi nejčastějšími špatnými odpověďmi', async ({ page }) => {
  await details(page, 2);
  const wrong = page.getByRole('table', {
    name: t('quiz-results:overview.quality.wrong.caption').replace('{number, number}', '2'),
  });
  await expect(wrong).toBeVisible();
  await expect(wrong.getByText(`„${ANALYTICS_SEED.wrongText}“`, { exact: false })).toBeVisible();
});

Then('podrobnosti otázky 3 ukazují tabulku vybraných oblastí', async ({ page }) => {
  await details(page, 3);
  const confusion = page.getByRole('table', {
    name: t('quiz-results:overview.quality.confusion.caption').replace('{number, number}', '3'),
  });
  await expect(confusion).toBeVisible();
  await expect(confusion.getByText('Severní pól')).toBeVisible();
  expect(await confusion.getByRole('row').count()).toBeGreaterThanOrEqual(3); // header + 2 areas
});

Then('„Studium a výsledek“ má tabulku obou skupin', async ({ page }) => {
  const table = page.getByRole('table', { name: t('quiz-results:overview.study.caption') });
  await expect(table).toBeVisible();
  await expect(table.getByText(t('quiz-results:overview.study.readers'))).toBeVisible();
  await expect(table.getByText(t('quiz-results:overview.study.others'))).toBeVisible();
});

When('uživatel {string} otevře kapitolu analytiky', async ({ page, context, an }, user: TestUser) => {
  await useSession(context, user);
  await open(page, `/chapters/${an.seed!.chapterId}`);
  await expect(h1(page)).toHaveText(ANALYTICS_SEED.chapter);
});

const reachSection = (page: Page) =>
  page.locator('section', { has: page.getByRole('heading', { level: 2, name: t('analytics:reach.title') }) });

Then('„Dosah kapitoly“ má tabulku podkapitol s počty', async ({ page }) => {
  const table = reachSection(page).getByRole('table', { name: t('analytics:reach.caption') });
  await expect(table).toBeVisible();
  for (const title of ANALYTICS_SEED.subchapters)
    await expect(table.getByRole('row').filter({ hasText: title })).toHaveCount(1);
  await expect(reachSection(page).getByText(t('analytics:reach.insufficient.title'))).toHaveCount(0);
});

When('učitelka {string} otevře novou kapitolu, kterou nikdo nečetl', async ({ page, an }, user: TestUser) => {
  const modelId = readSeed().model!;
  const name = `Nečtená kapitola exitu analytiky ${process.pid}-${Date.now().toString(36)}`;
  const id = await withApi(user, async (api) => {
    const created = await ok<{ id: string; version: number }>(
      await api.post('/api/chapters', {
        headers: { 'Idempotency-Key': randomUUID() },
        data: {
          name,
          content: { blocks: [{ id: 'n1', type: 'header', data: { text: 'Jediná', level: 1 } }] },
          mainModelId: modelId,
        },
      }),
      'create chapter',
    );
    an.cleanups.push(() =>
      withApi(user, async (a) => {
        const current = await a.get(`/api/chapters/${created.id}`);
        if (current.ok())
          await a.delete(
            `/api/chapters/${created.id}?version=${((await current.json()) as { version: number }).version}`,
          );
      }),
    );
    await ok(
      await api.post(`/api/chapters/${created.id}/publish`, {
        data: { version: created.version, access: { audience: 'all-authenticated' } },
      }),
      'publish',
    );
    return created.id;
  });
  await open(page, `/chapters/${id}`);
  await expect(h1(page)).toHaveText(name);
});

Then('„Dosah kapitoly“ hlásí, že je zatím málo dat', async ({ page }) => {
  await expect(reachSection(page).getByText(t('analytics:reach.insufficient.title'))).toBeVisible();
  await expect(reachSection(page).getByRole('table')).toHaveCount(0);
});

Then('„Kvalita otázek“ se jí neukáže', async ({ page }) => {
  await page.waitForLoadState('networkidle');
  await expect(quality(page)).toHaveCount(0);
  await expect(page.getByText(ANALYTICS_SEED.wrongText)).toHaveCount(0);
});

Then(
  'přehled, dosah i studium a výsledek přes API dostane {string} 403, {string} a {string} 200',
  async ({ an }, foreign: TestUser, owner: TestUser, admin: TestUser) => {
    const paths = [
      `/api/results/overview?quizId=${an.seed!.quizId}`,
      `/api/analytics/chapters/${an.seed!.chapterId}/reach`,
      `/api/analytics/quizzes/${an.seed!.quizId}/study-impact`,
    ];
    for (const path of paths) {
      const statuses: number[] = [];
      for (const user of [foreign, owner, admin])
        statuses.push(await withApi(user, async (api) => (await api.get(path)).status()));
      expect(statuses, path).toEqual([403, 200, 200]);
    }
  },
);

// ----------------------------------------------------------------------------------------------------- objection

const objectionBox = (page: Page) => page.getByRole('checkbox', { name: t('profile:data.objection.label') });

When('student {string} otevře svůj profil s daty o učení', async ({ page, context, an }, user: TestUser) => {
  await useSession(context, user);
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/learning-events') an.ingest.push(request);
  });
  await open(page, '/profile');
  await expect(dataRegion(page)).toBeVisible();
});

Then('vidí, co se o něm sbírá, po druzích se zdrojem a počtem', async ({ page }) => {
  const table = recordsTable(page);
  await expect(table).toBeVisible();
  for (const name of ['kind', 'source', 'count'])
    await expect(table.getByRole('columnheader', { name: t(`profile:data.records.${name}`) })).toBeVisible();
  await expect(table.getByRole('row')).toHaveCount(8); // header + 7 kinds, always all listed (AN-051)
  await expect(objectionBox(page)).not.toBeChecked();
});

/** Toggles the objection by click and waits for its PUT: the box follows the server's answer, so check() would assert
 * the state too early (the same as the @namitka step of analytika.steps.ts). */
async function toggleObjection(page: Page) {
  const saved = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/analytics/me/preferences' && r.request().method() === 'PUT',
  );
  await objectionBox(page).click();
  expect((await saved).status()).toBe(200);
}

/**
 * The objection scenario uses erik, not bart: an objection holds for every record of the learner, and the reading
 * scenario of bart runs at the same time in another worker.
 */
const OBJECTOR = 'erik';

When('zaškrtne námitku proti sběru', async ({ page, an }) => {
  await toggleObjection(page);
  await expect(objectionBox(page)).toBeChecked();
  // The message has its first sentence as the title and the rest as its text.
  const [title, ...rest] = t('profile:data.objection.saved').split(/(?<=\.) /);
  await expect(page.getByRole('status').filter({ hasText: title! })).toContainText(rest.join(' '));
  an.since = new Date();
});

After({ tags: '@exit-namitka' }, async () => {
  // the objection never outlives the scenario, even when it failed (erik is used by other features too)
  await withApi(OBJECTOR, (api) => api.put('/api/analytics/me/preferences', { data: { objection: false } }));
});

When('otevře kapitolu analytiky, přejde na další podkapitolu a stránka se skryje', async ({ page, an }) => {
  await open(page, `/chapters/${an.seed!.chapterId}`);
  await expect(h1(page)).toHaveText(ANALYTICS_SEED.chapter);
  // Real time on purpose: the collector counts visible reading time (≥ 1 s, AN-045), so the first subchapter must be
  // on screen long enough to make a record if the objection did not stop it (as in analytika.steps.ts).
  await page.waitForTimeout(2_000);
  await progressBar(page)
    .getByRole('button', { name: new RegExp(`^2\\. ${escape(ANALYTICS_SEED.subchapters[1])}`) })
    .click();
  await page.waitForTimeout(1_500); // the same for the second subchapter
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  // A negative check needs a window: a batch the collector would send on hiding (fetch keepalive) has 2 s to show up
  // in the request log.
  await page.waitForTimeout(2_000);
});

Then('prohlížeč neposlal žádnou dávku učebních událostí', async ({ an }) => {
  expect(an.ingest).toEqual([]);
});

/** One reading-time event of the analytics chapter, sent straight to the ingest as `user`; returns the HTTP status. */
async function postDwell(user: TestUser, chapterId: string, subchapterId: string): Promise<number> {
  return withApi(user, async (api) => {
    const release = ((await (await api.get('/release.json')).json()) as { version: string }).version;
    const response = await api.post('/api/learning-events', {
      data: { release, events: [{ kind: 'subchapter-dwell', chapterId, subchapterId, durationMs: 5_000 }] },
    });
    return response.status();
  });
}

Then('dávka poslaná přímo na příjem dostane 202, ale nic se pod jeho pseudonymem neuloží', async ({ an }) => {
  const status = await postDwell(OBJECTOR, an.seed!.chapterId, ANALYTICS_SEED.subchapterIds[0]);
  expect(status).toBe(202);
  const { k } = await pseudonymOfUser(OBJECTOR);
  // Server records (T1) may still arrive from the reading progress; nothing from the browser (S11).
  const kinds = categoriesOf(k, an.since);
  expect(kinds['experienced:subchapter'] ?? 0).toBe(0);
  expect(kinds['interacted:model'] ?? 0).toBe(0);
});

When('v profilu námitku vezme zpět', async ({ page }) => {
  await open(page, '/profile');
  await expect(objectionBox(page)).toBeChecked();
  await toggleObjection(page);
  await expect(page.getByText(t('profile:data.objection.withdrawn'))).toBeVisible();
});

Then('přepínač námitky je nezaškrtnutý a sběr opět běží', async ({ page, an }) => {
  await expect(objectionBox(page)).not.toBeChecked();
  const data = await withApi(OBJECTOR, async (api) =>
    ok<{ objection: { objection: boolean } }>(await api.get('/api/analytics/me/data'), 'me/data'),
  );
  expect(data.objection.objection).toBe(false);
  // Positive control: the same direct batch is stored now, exactly once, under the pseudonym computed from the stack's
  // key – so the empty result before was the objection, not a wrong key or a wrong query.
  const since = new Date(Date.now() - 1_000);
  expect(await postDwell(OBJECTOR, an.seed!.chapterId, ANALYTICS_SEED.subchapterIds[0])).toBe(202);
  const { k } = await pseudonymOfUser(OBJECTOR);
  await expect
    .poll(() => categoriesOf(k, since)['experienced:subchapter'] ?? 0, { timeout: 15_000, intervals: [500] })
    .toBe(1);
});

// --------------------------------------------------------------------------------------------------------- export

async function exportDay(api: APIRequestContext, chapterId?: string) {
  const to = new Date(Date.now() + 60_000);
  const from = new Date(to.getTime() - 24 * 3600_000);
  return api.post('/api/analytics/exports', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { from: from.toISOString(), to: to.toISOString(), ...(chapterId ? { chapterId } : {}) },
  });
}

When('správkyně {string} vyexportuje učební záznamy za poslední den', async ({ an }, user: TestUser) => {
  // The scenario makes its own record first and exports only the analytics chapter: the result does not depend on the
  // age of the seed or on other scenarios (bart has no objection: the objection scenario uses erik).
  const posted = new Date(Date.now() - 1_000);
  expect(await postDwell('bart', an.seed!.chapterId, ANALYTICS_SEED.subchapterIds[2])).toBe(202);
  const { k } = await pseudonymOfUser('bart');
  await expect
    .poll(() => categoriesOf(k, posted)['experienced:subchapter'] ?? 0, { timeout: 15_000, intervals: [500] })
    .toBeGreaterThanOrEqual(1);
  an.exported = await withApi(user, async (api) => {
    const started = await exportDay(api, an.seed!.chapterId);
    expect(started.status(), await started.text()).toBe(202);
    const op = (await settleOperation(
      api,
      (await started.json()) as Parameters<typeof settleOperation>[1],
      300_000,
    )) as unknown as {
      id: string;
      resource?: { location?: string } | null;
    };
    const file = await api.get(op.resource!.location!);
    expect(file.status()).toBe(200);
    expect(file.headers()['content-type']).toMatch(/^application\/x-ndjson/);
    const lines = (await file.text())
      .split('\n')
      .filter((l) => l.length > 0)
      .map((l) => JSON.parse(l) as XapiLine);
    return { op, lines };
  });
});

Then('soubor je NDJSON xAPI 1.0.3 s účty místo jmen', async ({ an }) => {
  const { lines } = an.exported!;
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    expect(line.version).toBe('1.0.3');
    expect(Object.keys(line.actor.account).sort()).toEqual(['homePage', 'name']);
  }
  for (const line of lines) expect(line.verb.id).toMatch(/^http:\/\/adlnet\.gov\/expapi\/verbs\//);
});

Then('žádný pseudonym v souboru není pseudonymem z databáze a žádný řádek nenese sub studenta', async ({ an }) => {
  const { lines } = an.exported!;
  const names = [...new Set(lines.map((l) => l.actor.account.name))];
  const stored = new Set(mongoEval<string[]>(`return db.analytics_statements.distinct('k');`));
  expect(names.filter((n) => stored.has(n))).toEqual([]);
  const { sub, k } = await pseudonymOfUser('bart');
  const text = lines.map((l) => JSON.stringify(l)).join('\n');
  expect(text).not.toContain(sub);
  expect(text).not.toContain(k);
});

Then('učitelka {string} export nespustí ani nestáhne', async ({ an }, user: TestUser) => {
  await withApi(user, async (api) => {
    expect((await exportDay(api)).status()).toBe(403);
    expect((await api.get(an.exported!.op.resource!.location!)).status()).toBe(403);
  });
});
