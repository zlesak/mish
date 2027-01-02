// Steps of features/exit-pv1.feature (PV-15, PLAN-PV1 §5.1, docs/history/pv1-exit.md). The exit reuses the steps of the
// item features where they already say what §5.1 asks (search, import, history, results filters, heatmap section,
// orientation): `test` merges their fixtures, so one scenario may use steps of several files. What is new here makes
// its data through the API as the persona who owns it and deletes it afterwards, also when the scenario fails; the
// stack's database is only read (lib/stack-db.ts). `seed:pv1` (lib/seed-pv1.ts) is only read. Texts by
// "<namespace>:<key>" of the cs catalogs (lib/texts.ts).
import { randomUUID } from 'node:crypto';
import { expect, mergeTests, type APIRequestContext, type Page } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { apiAs, createChapterViaApi, createModelViaApi, deleteChapterViaApi, deleteQuizViaApi } from '../lib/api';
import { areaIdIn, type TextureWithAreas } from '../lib/areas';
import { createPublishedCourse, deleteCourseViaApi } from '../lib/courses';
import { signInViaApi, studentId } from '../lib/groups';
import type { TestUser } from '../lib/keycloak';
import { expectFilesClean, fileInput, pickFiles, modelFiles, removeStoredFiles, type UploadFile } from '../lib/models';
import { deleteModels } from '../lib/quiz-editor-fixture';
import { pressStart, questionCard } from '../lib/quiz-player-fixture';
import { settle } from '../lib/routes';
import { readSeed } from '../lib/seed';
import { chapterLearners, ensurePv1Seed, heatmapPath, PV1_SEED, type Pv1Seed } from '../lib/seed-pv1';
import { useSession } from '../lib/session';
import { catalogText, texts } from '../lib/texts';
import { test as heatmapTest } from './heatmapa.steps';
import { test as searchTest } from './hledani.steps';
import { test as resultsTest } from './kvizy-vysledky.steps';
import { test as modelTest } from './modely.steps';
import { test as editingTest } from './tvorba.steps';

interface ModelDetail {
  name: string;
  version: number;
  viewerFileId?: string | null;
  model: { id: string };
  otherTextures: ({ id: string; textureFileId?: string } & TextureWithAreas)[];
}

interface ExitPv1 {
  seed?: Pv1Seed;
  /** Clean-ups in reverse order of creation (each as the persona that owns the item). */
  cleanups: (() => Promise<unknown>)[];
  course?: { id: string; name: string; chapters: { id: string; name: string }[] };
  dana?: { courseId: string; own: { id: string; name: string } };
  areas?: {
    modelId: string;
    modelName: string;
    textureId: string;
    ids: Record<'rovnik' | 'sever' | 'jih', string>;
    quiz: { id: string; name: string };
    chapter: { id: string; name: string };
    /** Files of the version bart's attempt ran on (after the first replacement). */
    versionFiles?: string[];
    resultId?: string;
    selected?: string[];
  };
  deleting?: { chapter: { id: string; name: string }; quiz: { id: string; name: string } };
}

export const test = mergeTests(editingTest, resultsTest, heatmapTest, searchTest, modelTest).extend<{ pv1: ExitPv1 }>({
  pv1: async ({ model }, use) => {
    const state: ExitPv1 = { cleanups: [] };
    test.setTimeout(300_000);
    await use(state);
    for (const cleanup of state.cleanups.reverse()) await cleanup().catch(() => undefined);
    // The orientation scenario's model (modely.steps.ts uploads it and leaves it).
    if (model.id) await deleteModels([model.id]).catch(() => undefined);
  },
});

const { Given, When, Then } = createBdd(test);
const t = (ref: string) => catalogText(ref);
const p = texts['quiz-player'].player;
const fill = (template: string, values: Record<string, string | number>) =>
  Object.entries(values).reduce((s, [k, v]) => s.replace(`{${k}}`, String(v)), template);
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const h1 = (page: Page) => page.getByRole('heading', { level: 1 });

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

/** Signs `user` in on this page: their warm-up session replaces the previous persona's cookies. */
async function switchTo(page: Page, user: TestUser) {
  await page.context().clearCookies();
  await useSession(page.context(), user);
}

async function deleteChapterNow(api: APIRequestContext, id: string) {
  const current = await api.get(`/api/chapters/${id}`);
  if (!current.ok()) return;
  await deleteChapterViaApi(api, { id, version: ((await current.json()) as { version: number }).version });
}

/** A published chapter of the caller's whose only grants are the ones a course gives it (publishing itself grants nothing). */
async function chapterOnlyForCourses(api: APIRequestContext, name: string): Promise<{ id: string; name: string }> {
  const modelId = readSeed().model;
  if (!modelId) throw new Error('no seeded model: run the warm-up project first (lib/seed.ts)');
  const created = await createChapterViaApi(api, { name, modelId });
  await ok(await api.post(`/api/chapters/${created.id}/publish`, { data: { version: created.version } }), 'publish');
  return { id: created.id, name };
}

/** Waits until `user` reads the chapter (the course grant reaches the chapter through the outbox, CRS-005). */
async function readable(user: TestUser, chapterId: string): Promise<void> {
  await withApi(user, async (api) =>
    expect.poll(async () => (await api.get(`/api/chapters/${chapterId}`)).status(), { timeout: 30_000 }).toBe(200),
  );
}

// ------------------------------------------------------------------------------------------------ 2. courses (CRS)

Given(
  'učitelka {string} má kapitoly A, B a C jen pro sebe a z nich publikovaný kurz zpřístupněný skupině se studentem {string}',
  async ({ pv1 }, teacher: TestUser, _student: string) => {
    const groupId = readSeed().group;
    if (!groupId) throw new Error('no seeded group (alice with bart): run the warm-up project first');
    const run = randomUUID().slice(0, 8);
    await withApi(teacher, async (api) => {
      const chapters = [];
      for (const label of ['A', 'B', 'C']) {
        const chapter = await chapterOnlyForCourses(api, `Exit Po v1 kapitola ${label} ${run}`);
        pv1.cleanups.push(() => withApi(teacher, (a) => deleteChapterNow(a, chapter.id)));
        chapters.push(chapter);
      }
      // "0" first: the course comes first by name in "Moje kurzy", which shows five (kurzy.feature).
      const name = `0 Exit Po v1 kurz ${run}`;
      const course = await createPublishedCourse(
        api,
        name,
        chapters.map((c) => c.id),
      );
      pv1.cleanups.push(() => withApi(teacher, (a) => deleteCourseViaApi(a, course.id)));
      await ok(
        await api.post(`/api/courses/${course.id}/access-grants`, { data: { target: { type: 'group', groupId } } }),
        'grant the course to the group',
      );
      pv1.course = { id: course.id, name, chapters };
    });
    for (const c of pv1.course!.chapters) await readable('bart', c.id);
  },
);

When('student {string} otevře exit kurz z bloku Moje kurzy na přehledu', async ({ page, pv1 }, user: TestUser) => {
  const course = pv1.course!;
  await switchTo(page, user);
  await open(page, '/dashboard');
  await expect(page.getByText(/^Načítám blok/)).toHaveCount(0);
  const block = page.getByRole('region', { name: t('dashboard:courses.title') });
  await block
    .getByRole('link', {
      name: fill(t('dashboard:linkLabel'), { action: t('dashboard:courses.open'), name: course.name }),
    })
    .click();
  await expect(page).toHaveURL(new RegExp(`/courses/${course.id}$`));
  await expect(h1(page)).toHaveText(course.name);
});

When('z exit kurzu otevře kapitolu A a na jejím konci zvolí Další kapitola', async ({ page, pv1 }) => {
  const { chapters, id } = pv1.course!;
  const list = page.getByRole('list', { name: t('courses:page.chapters') });
  // CRS-004: the owner's order; all three are readable for the group through the course grant (CRS-005).
  await expect(list.getByRole('link')).toHaveText(chapters.map((c) => c.name));
  await list.getByRole('link', { name: chapters[0]!.name }).click();
  await expect(page).toHaveURL(new RegExp(`/chapters/${chapters[0]!.id}\\?.*course=${id}`));
  await expect(h1(page)).toHaveText(chapters[0]!.name);
  await page.getByRole('link', { name: fill(t('chapters:reader.course.next'), { name: chapters[1]!.name }) }).click();
});

Then('je na kapitole B exit kurzu', async ({ page, pv1 }) => {
  const { chapters, id } = pv1.course!;
  await expect(page).toHaveURL(new RegExp(`/chapters/${chapters[1]!.id}\\?.*course=${id}`));
  await expect(h1(page)).toHaveText(chapters[1]!.name);
  await expect(page.getByText(fill(t('chapters:reader.course.position'), { position: 2, total: 3 }))).toBeVisible();
});

Then(
  'student {string} exit kurz v Moje kurzy nemá a kurz ani kapitola A pro něj neexistují',
  async ({ page, pv1 }, user: TestUser) => {
    const course = pv1.course!;
    await withApi(user, async (api) => {
      // D7: 404, never 403 (the course and the chapter do not exist for him).
      expect((await api.get(`/api/courses/${course.id}`)).status()).toBe(404);
      expect((await api.get(`/api/chapters/${course.chapters[0]!.id}`)).status()).toBe(404);
    });
    await switchTo(page, user);
    await open(page, '/dashboard');
    await expect(page.getByText(/^Načítám blok/)).toHaveCount(0);
    const block = page.getByRole('region', { name: t('dashboard:courses.title') });
    await expect(block).toBeVisible();
    await expect(block.getByText(course.name, { exact: true })).toHaveCount(0);
    await open(page, `/courses/${course.id}`);
    await expect(page.getByText(t('common:unavailable.text'))).toBeVisible();
  },
);

When(
  'učitelka {string} kapitolu A do svého kurzu nedá, protože ji s ní nikdo nesdílí, a kurz se svou kapitolou zpřístupní studentovi {string}',
  async ({ pv1 }, teacher: TestUser, student: TestUser) => {
    const foreign = pv1.course!.chapters[0]!;
    await withApi(student, (api) => signInViaApi(api)); // known to the API before a grant names him (R61)
    await withApi(teacher, async (api) => {
      const own = await chapterOnlyForCourses(api, `Exit Po v1 kapitola učitelky ${randomUUID().slice(0, 8)}`);
      pv1.cleanups.push(() => withApi(teacher, (a) => deleteChapterNow(a, own.id)));
      const name = `0 Exit Po v1 kurz učitelky ${own.id.slice(-6)}`;
      // ADR 0010 R101 (CRS-036): a chapter of someone else goes into her course only when its owner shares it with her.
      const refused = await api.post('/api/courses', { data: { name, chapterIds: [foreign.id, own.id] } });
      expect(refused.status()).toBe(422);
      expect(((await refused.json()) as { errors?: { code: string; pointer?: string }[] }).errors).toEqual([
        expect.objectContaining({ pointer: '/chapterIds/0', code: 'CHAPTER_NOT_SHARED' }),
      ]);
      const course = await createPublishedCourse(api, name, [own.id]);
      pv1.cleanups.push(() => withApi(teacher, (a) => deleteCourseViaApi(a, course.id)));
      const userId = await studentId(api, student);
      await ok(
        await api.post(`/api/courses/${course.id}/access-grants`, { data: { target: { type: 'user', userId } } }),
        'grant the course to the student',
      );
      pv1.dana = { courseId: course.id, own };
    });
    await readable(student, pv1.dana!.own.id);
  },
);

Then(
  'student {string} v kurzu učitelky {string} vidí jen její kapitolu a kapitola A pro něj dál neexistuje',
  async ({ page, pv1 }, user: TestUser, _teacher: string) => {
    const { courseId, own } = pv1.dana!;
    const foreign = pv1.course!.chapters[0]!;
    // Her course grant has reached her own chapter, and only that one: chapter A stays hidden (D7).
    await withApi(user, async (api) => expect((await api.get(`/api/chapters/${foreign.id}`)).status()).toBe(404));
    await switchTo(page, user);
    await open(page, `/courses/${courseId}`);
    const list = page.getByRole('list', { name: t('courses:page.chapters') });
    await expect(list.getByRole('link')).toHaveText([own.name]);
    await expect(page.getByText(foreign.name)).toHaveCount(0);
  },
);

// --------------------------------------------------------------------- 3.–4. stable area ids, relinking, kept trees

const ROVNIK = '#00ff00';
const SEVER = '#ff0000';
const JIH = '#0000ff';
const ROVNIK_NEW = '#ffff00';
const LINK_SEVER = 'severní čepička';
const LINK_JIH = 'jižní čepička';
const QUESTIONS = ['Označte na modelu oblast Rovník. (exit Po v1)', 'Označte na modelu oblast Jižní pól. (exit Po v1)'];

const impactDialog = (page: Page) => page.getByRole('alertdialog', { name: t('models:form.impact.title') });

Given(
  'učitelka {string} má publikovaný model, kvíz s otázkami na {string} a {string} a kapitolu s odkazy na {string} a {string}',
  // The area names are the fixture's (fixtures/models/koule-oblasti.csv), written out for the reader of the feature.
  async ({ pv1 }, teacher: TestUser, _q1: string, _q2: string, _l1: string, _l2: string) => {
    const run = randomUUID().slice(0, 8);
    await withApi(teacher, async (api) => {
      const modelName = `Koule Po v1 ${run}`;
      const modelId = await createModelViaApi(api, { name: modelName, publish: true });
      pv1.cleanups.push(() => deleteModels([modelId]));
      const model = await ok<ModelDetail>(await api.get(`/api/models/${modelId}`), 'model');
      const texture = model.otherTextures.find((x) => x.name === 'Oblasti')!;
      const ids = {
        rovnik: areaIdIn(texture, ROVNIK),
        sever: areaIdIn(texture, SEVER),
        jih: areaIdIn(texture, JIH),
      };
      const question = (text: string, areaId: string) => ({
        type: 'TEXTURE_CLICK',
        questionText: text,
        points: 1,
        modelId,
        textureId: texture.id,
        key: { type: 'TEXTURE_CLICK', areaId },
      });
      const quizName = `Kvíz Po v1 ${run}`;
      const quiz = await ok<{ id: string; version: number }>(
        await api.post('/api/quizzes', {
          headers: { 'Idempotency-Key': randomUUID() },
          data: {
            name: quizName,
            description: 'Kvíz exitu Po v1 nad trvalými id oblastí.',
            chapterId: null,
            timeLimit: 0,
            maxAttempts: null,
            showCorrectAnswers: false,
            questions: [question(QUESTIONS[0]!, ids.rovnik), question(QUESTIONS[1]!, ids.jih)],
          },
        }),
        'create quiz',
      );
      pv1.cleanups.push(() => withApi(teacher, (a) => deleteQuizViaApi(a, quiz.id)));
      await ok(await api.post(`/api/quizzes/${quiz.id}/publish`, { data: { version: quiz.version } }), 'publish');
      const link = (areaId: string, text: string) =>
        `<mark class="texture-link" data-model-id="${modelId}" data-texture-id="${texture.id}" ` +
        `data-area-id="${areaId}">${text}</mark>`;
      const chapterName = `Kapitola Po v1 ${run}`;
      const chapter = await ok<{ id: string; version: number }>(
        await api.post('/api/chapters', {
          headers: { 'Idempotency-Key': randomUUID() },
          data: {
            name: chapterName,
            mainModelId: modelId,
            content: {
              blocks: [
                { id: 'p1', type: 'header', data: { text: 'Koule', level: 1 } },
                {
                  id: 'p2',
                  type: 'paragraph',
                  data: { text: `Nahoře je ${link(ids.sever, LINK_SEVER)}, dole ${link(ids.jih, LINK_JIH)}.` },
                },
              ],
            },
          },
        }),
        'create chapter',
      );
      pv1.cleanups.push(() => withApi(teacher, (a) => deleteChapterNow(a, chapter.id)));
      await ok(
        await api.post(`/api/chapters/${chapter.id}/publish`, {
          data: { version: chapter.version, access: { audience: 'all-authenticated' } },
        }),
        'publish',
      );
      pv1.areas = {
        modelId,
        modelName,
        textureId: texture.id,
        ids,
        quiz: { id: quiz.id, name: quizName },
        chapter: { id: chapter.id, name: chapterName },
      };
    });
  },
);

/** The areas texture as a 128 × 128 JPEG of horizontal bands (top to bottom), drawn by the browser's encoder. */
async function bandsJpeg(page: Page, bands: readonly string[]): Promise<Buffer> {
  const bytes = await page.evaluate(async (colours) => {
    const canvas = new OffscreenCanvas(128, 128);
    const ctx = canvas.getContext('2d')!;
    const height = Math.ceil(128 / colours.length);
    colours.forEach((colour, i) => {
      ctx.fillStyle = colour;
      ctx.fillRect(0, i * height, 128, height);
    });
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.95 });
    return [...new Uint8Array(await blob.arrayBuffer())];
  }, bands);
  return Buffer.from(bytes);
}

/**
 * Replaces every file of the model in its edit form with the same files, except the areas texture and its CSV under
 * their old names (koule-oblasti.*: the texture pairs by file name, MOD-029), then saves; the impact dialog opens when
 * the server finds something to show (MOD-019, MOD-032).
 */
async function replaceAreas(page: Page, data: NonNullable<ExitPv1['areas']>, areas: [string, string][]) {
  await open(page, `/models/${data.modelId}/edit`);
  await expect(h1(page)).toContainText(data.modelName);
  const texture = await bandsJpeg(
    page,
    areas.map(([color]) => color),
  );
  await removeStoredFiles(page);
  const csv = [...areas.map(([color, name]) => `${color};${name}`), ''].join('\n');
  const files: UploadFile[] = [
    modelFiles.obj(),
    modelFiles.mainTexture(),
    { name: 'koule-oblasti.jpg', mimeType: 'image/jpeg', buffer: texture },
    { name: 'koule-oblasti.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) },
  ];
  await pickFiles(fileInput(page), files);
  await expectFilesClean(
    page,
    files.map((f) => f.name),
  );
  await page.getByRole('button', { name: t('models:form.save'), exact: true }).click();
  await expect(impactDialog(page)).toBeVisible({ timeout: 30_000 });
}

When(
  'v CSV přebarví oblast {string}, oblast {string} přejmenuje na {string} a nahradí texturu oblastí',
  async ({ page, pv1 }, recoloured: string, _old: string, renamed: string) => {
    await switchTo(page, 'alice');
    await replaceAreas(page, pv1.areas!, [
      [SEVER, renamed],
      [ROVNIK_NEW, recoloured],
      [JIH, 'Jižní pól'],
    ]);
  },
);

Then('dialog dopadů ukáže {int} automaticky přepojené oblasti a žádnou odebranou', async ({ page }, n: number) => {
  const dialog = impactDialog(page);
  const region = dialog.getByRole('region', { name: t('models:form.impact.relinked.title') });
  const items = region.getByRole('listitem');
  await expect(items).toHaveCount(n);
  // S5: never silently: each with what changed (a new colour, a new name), next to the new texture file.
  await expect(items.filter({ hasText: 'Rovník' })).toContainText(t('models:form.impact.relinked.color'));
  await expect(items.filter({ hasText: /Sever/ })).toContainText(t('models:form.impact.relinked.name'));
  await expect(dialog.getByRole('region', { name: t('models:form.impact.removed.title') })).toHaveCount(0);
  await expect(dialog).not.toContainText(t('models:form.impact.after'));
});

When('změny modelu uloží', async ({ page, pv1 }) => {
  await impactDialog(page)
    .getByRole('button', { name: t('models:form.impact.save') })
    .click();
  await expect(h1(page)).toHaveText(pv1.areas!.modelName, { timeout: 90_000 });
});

async function areasOf(data: NonNullable<ExitPv1['areas']>): Promise<ModelDetail> {
  return withApi('alice', async (api) => ok<ModelDetail>(await api.get(`/api/models/${data.modelId}`), 'model'));
}
/** The files of the model's current version that a texture question's scene loads (viewer file and the texture). */
function currentFiles(model: ModelDetail, textureId: string): string[] {
  const texture = model.otherTextures.find((x) => x.id === textureId);
  return [model.viewerFileId ?? model.model.id, texture?.textureFileId ?? ''].filter(Boolean);
}

Then('oblasti {string} a {string} mají svá původní id a kvíz je bez nálezů', async ({ pv1 }, a: string, b: string) => {
  const data = pv1.areas!;
  await expect
    .poll(async () => (await areasOf(data)).otherTextures.find((x) => x.id === data.textureId)?.areas, {
      timeout: 60_000,
    })
    .toEqual(
      expect.arrayContaining([
        { areaId: data.ids.rovnik, color: ROVNIK_NEW, name: a },
        { areaId: data.ids.sever, color: SEVER, name: b },
      ]),
    );
  data.versionFiles = currentFiles(await areasOf(data), data.textureId);
  await withApi('alice', async (api) => {
    await expect
      .poll(
        async () =>
          (await ok<{ issues: unknown[] }>(await api.get(`/api/quizzes/${data.quiz.id}`), 'quiz')).issues.length,
        { timeout: 30_000 },
      )
      .toBe(0);
    // CH-039: the chapter's links stay valid too – its stored issue count stays 0, so it is not among the broken ones.
    // (Eventual like the quiz's; after the removal below the same listing does show it, so the check is not empty.)
    const broken = await ok<{ elements: { id: string }[] }>(
      await api.get('/api/chapters?hasIssues=true&size=100'),
      'chapters with issues',
    );
    expect(broken.elements.map((e) => e.id)).not.toContain(data.chapter.id);
  });
});

interface StartedAttempt {
  attemptId: string;
  questions: { questionText?: string; letters?: { letter: string; color: string }[] }[];
}

When(
  'student {string} exit kvíz vyplní v přehrávači písmeny oblastí {string} a {string} a odešle',
  async ({ page, pv1 }, user: TestUser, _a: string, _b: string) => {
    const data = pv1.areas!;
    await switchTo(page, user);
    const started = page.waitForResponse(
      (r) => r.request().method() === 'POST' && /\/api\/attempts$/.test(new URL(r.url()).pathname),
    );
    await open(page, `/quizzes/${data.quiz.id}/attempt`);
    await pressStart(page);
    const attempt = (await (await started).json()) as StartedAttempt;
    await expect(h1(page)).toHaveText(data.quiz.name);
    // R50: letters are random per attempt; the colour of each letter is what the viewer uses (the new colour after the
    // relink), so the student's letter is looked up by colour.
    const colours = [ROVNIK_NEW, JIH];
    data.selected = [];
    for (const [i, text] of QUESTIONS.entries()) {
      const question = attempt.questions.find((q) => q.questionText === text) ?? attempt.questions[i]!;
      const letter = question.letters?.find((l) => l.color.toLowerCase() === colours[i])?.letter;
      if (!letter) throw new Error(`no letter of ${colours[i]} in the attempt`);
      await page
        .getByRole('navigation', { name: p.nav.label })
        .getByRole('button', { name: new RegExp(`^Otázka ${i + 1}, `) })
        .click();
      const card = questionCard(page, text);
      await expect(card).toBeVisible();
      await card
        .getByRole('group', { name: p.texture.letters })
        .getByRole('radio', { name: fill(p.texture.letter, { letter }) })
        .check();
      // The letter's area is highlighted in the scene and named in the text below it.
      await expect(card.getByText(fill(p.texture.selected, { letter }), { exact: true })).toBeVisible();
      data.selected.push(letter);
    }
    await page.getByRole('button', { name: p.nav.summary, exact: true }).click();
    // Everything answered: the summary sends straight away (the confirmation is only for unanswered questions).
    await page.getByRole('button', { name: p.submit.button, exact: true }).click();
    await expect(page).toHaveURL(/\/quizzes\/results\/[^/]+$/);
    data.resultId = new URL(page.url()).pathname.split('/').pop()!;
  },
);

Then('vybraná oblast se v přehrávači zvýraznila a výsledek má plný počet bodů', async ({ pv1 }) => {
  const data = pv1.areas!;
  expect(data.selected).toHaveLength(2);
  const result = await withApi('bart', async (api) =>
    ok<{ totalScore: number; maxScore: number }>(await api.get(`/api/results/${data.resultId}`), 'result'),
  );
  // ASM-068: graded by areaId: the recoloured "Rovník" (new colour) is still the key of question 1.
  expect(result).toMatchObject({ totalScore: 2, maxScore: 2 });
});

Then(
  'odkaz v exit kapitole vybere studentovi {string} ve čtečce oblast {string}',
  async ({ page, pv1 }, user: TestUser, area: string) => {
    const data = pv1.areas!;
    await switchTo(page, user);
    await open(page, `/chapters/${data.chapter.id}`);
    await expect(h1(page)).toHaveText(data.chapter.name);
    await expect(page.locator('[data-viewer-state]')).toHaveAttribute('data-viewer-state', /idle|fallback/, {
      timeout: 30_000,
    });
    // CH-037: the link names the area by id; the renamed area is found under its new name.
    await page.locator('section[data-step-content]:not([hidden])').getByRole('button', { name: LINK_SEVER }).click();
    await expect(page.getByRole('status').filter({ hasText: area })).toContainText(
      fill(t('viewer:areas.selected'), { name: area }),
    );
  },
);

When(
  'učitelka {string} nahradí texturu oblastí bez oblasti {string}',
  async ({ page, pv1 }, teacher: TestUser, _removed: string) => {
    await switchTo(page, teacher);
    await replaceAreas(page, pv1.areas!, [
      [SEVER, 'Sever'],
      [ROVNIK_NEW, 'Rovník'],
    ]);
  },
);

Then(
  'dialog dopadů ukáže oblast {string} mezi odebranými s exit kvízem a exit kapitolou',
  async ({ page, pv1 }, area: string) => {
    const data = pv1.areas!;
    const dialog = impactDialog(page);
    const removed = dialog.getByRole('region', { name: t('models:form.impact.removed.title') });
    // The form labels a replaced texture by its file name ("koule-oblasti"); the texture keeps its id (MOD-029).
    await expect(removed).toContainText(`${area} (`);
    await expect(dialog.getByRole('link', { name: new RegExp(`^${escape(data.quiz.name)}`) })).toHaveAttribute(
      'href',
      `/quizzes/${data.quiz.id}/edit`,
    );
    await expect(dialog.getByRole('link', { name: new RegExp(`^${escape(data.chapter.name)}`) })).toBeVisible();
  },
);

Then('exit kvíz i exit kapitola jsou ve „Vyžaduje pozornost“ s celkovým počtem', async ({ page, pv1 }) => {
  const data = pv1.areas!;
  // QZ-049, CH-039: the stored issue projections (consumers of ModelChanged, eventual) list both.
  const total = await withApi('alice', async (api) => {
    const listing = async (path: string) =>
      ok<{ elements: { id: string }[]; total: number }>(await api.get(path), path);
    await expect
      .poll(async () => (await listing('/api/quizzes?hasIssues=true&size=100')).elements.map((e) => e.id), {
        timeout: 30_000,
      })
      .toContain(data.quiz.id);
    await expect
      .poll(async () => (await listing('/api/chapters?hasIssues=true&size=100')).elements.map((e) => e.id), {
        timeout: 30_000,
      })
      .toContain(data.chapter.id);
    // The block's total is exactly the two listings' totals (NAV-010), whatever other specs left on the stack.
    return (
      (await listing('/api/quizzes?hasIssues=true&size=1')).total +
      (await listing('/api/chapters?hasIssues=true&size=1')).total
    );
  });
  await open(page, '/dashboard');
  const block = page.getByRole('region', { name: t('dashboard:attention.title') });
  // NAV-010: the total over quizzes and chapters (≥ 2: this pair), links to both listings.
  expect(total).toBeGreaterThanOrEqual(2);
  await expect(block).toContainText(fill(t('dashboard:attention.total'), { count: total }));
  await expect(
    block.getByRole('link', { name: new RegExp(`^${escape(t('dashboard:attention.allQuizzes').split('(')[0]!)}`) }),
  ).toBeVisible();
  await expect(
    block.getByRole('link', { name: new RegExp(`^${escape(t('dashboard:attention.allChapters').split('(')[0]!)}`) }),
  ).toBeVisible();
});

Then(
  'výsledek studenta {string} po další náhradě dál stáhne soubory své verze modelu',
  async ({ pv1 }, user: TestUser) => {
    const data = pv1.areas!;
    const now = currentFiles(await areasOf(data), data.textureId);
    // The version of his attempt is no longer the current one…
    expect(data.versionFiles!.some((f) => !now.includes(f))).toBe(true);
    // …but its tree stays while his result refers to it (MOD-026, R89), and he may download it (FILE-028).
    await withApi(user, async (api) => {
      for (const file of data.versionFiles!)
        expect((await api.get(`/api/models/${data.modelId}/files/${file}`)).status(), file).toBe(200);
    });
    // Another student has no attempt on that version: not his file (404, D7).
    await withApi('erik', async (api) =>
      expect((await api.get(`/api/models/${data.modelId}/files/${data.versionFiles![0]}`)).status()).toBe(404),
    );
  },
);

// ------------------------------------------------------------------------------------------- 5. results by group (R87)

Then(
  'učitelka {string} s filtrem skupiny učitelky {string} dostane u výsledků 404',
  async ({ results, scopes }, foreign: TestUser, owner: TestUser) => {
    const group = scopes.groups.find((g) => g.owner === owner && g.role === 'withBart');
    if (!group) throw new Error(`no group of ${owner} with bart in this scenario`);
    await withApi(foreign, async (api) => {
      // S3, Q14 B: another teacher's group is a 404 before anything is read, as if it did not exist.
      const response = await api.get(`/api/results?quizId=${results.quiz.id}&groupId=${group.id}`);
      expect(response.status()).toBe(404);
    });
  },
);

// ----------------------------------------------------------------------------------------------- 6. heatmap (R90)

Given('stack má seed Po v1', async ({ pv1 }) => {
  pv1.seed = await ensurePv1Seed();
});

When('uživatel {string} otevře detail modelu heatmapy ze seedu', async ({ page, pv1 }, user: TestUser) => {
  await switchTo(page, user);
  await open(page, `/models/${pv1.seed!.heatmap.modelId}`);
  await expect(h1(page)).toHaveText(PV1_SEED.heatmapModel);
});

Then(
  'heatmapu modelu ze seedu přes API vidí {string} a {string}, ale {string} a student {string} dostanou 403',
  async ({ pv1 }, owner: TestUser, admin: TestUser, foreign: TestUser, student: TestUser) => {
    const path = heatmapPath(pv1.seed!.heatmap);
    const statuses: number[] = [];
    for (const user of [owner, admin, foreign, student])
      statuses.push(await withApi(user, async (api) => (await api.get(path)).status()));
    expect(statuses).toEqual([200, 200, 403, 403]);
    // S4: only the cell of ≥ 5 different pseudonyms, as a band; the cell of 4 is not there at all.
    const body = await withApi(owner, async (api) =>
      ok<{ learnerCount: string | null; cells: { x: number; y: number; learners: string }[] }>(
        await api.get(path),
        'heatmap',
      ),
    );
    expect(body.learnerCount).toBe(PV1_SEED.cell.band);
    expect(body.cells.map(({ x, y, learners }) => ({ x, y, learners }))).toEqual([
      { x: PV1_SEED.cell.x, y: PV1_SEED.cell.y, learners: PV1_SEED.cell.band },
    ]);
  },
);

// ------------------------------------------------------------------------------------- 7. history: restore, delete

Then('editor ukazuje kapitolu bez podkapitol knihy a historie má i verzi s importem', async ({ page, editing }) => {
  const h = texts.chapters.editor.history;
  await expect(page.getByRole('heading', { level: 1, name: h.title })).toBeHidden();
  await expect(page.getByText(fill(h.restored, { version: 1 }))).toBeVisible();
  const box = page.locator('[data-editor-ready="true"]');
  await expect(box).toContainText(editing.own!.subchapters[2]!);
  // R93/R92: "Přidat na konec" was undone by restoring the version before it; the import is kept as version 2.
  await expect(box).not.toContainText('Obličejová část');
  await page.getByRole('button', { name: texts.chapters.editor.actions.history }).click();
  const list = page.getByRole('list', { name: h.list });
  // the current state and versions 2 and 1
  await expect(list.getByRole('listitem')).toHaveCount(3);
});

Given('učitelka {string} má publikovanou kapitolu C s navázaným kvízem', async ({ pv1 }, teacher: TestUser) => {
  const run = randomUUID().slice(0, 8);
  await withApi(teacher, async (api) => {
    const modelId = readSeed().model!;
    const created = await createChapterViaApi(api, { name: `Exit Po v1 kapitola C ${run}`, modelId });
    pv1.cleanups.push(() => withApi(teacher, (a) => deleteChapterNow(a, created.id)));
    await ok(
      await api.post(`/api/chapters/${created.id}/publish`, {
        data: { version: created.version, access: { audience: 'all-authenticated' } },
      }),
      'publish',
    );
    const quizName = `Kvíz kapitoly C ${run}`;
    const quiz = await ok<{ id: string }>(
      await api.post('/api/quizzes', {
        headers: { 'Idempotency-Key': randomUUID() },
        data: {
          name: quizName,
          description: 'Kvíz navázaný na kapitolu, která se smaže.',
          chapterId: created.id,
          timeLimit: 0,
          maxAttempts: null,
          showCorrectAnswers: false,
          questions: [
            {
              type: 'SINGLE_CHOICE',
              questionText: 'Zůstane kvíz po smazání kapitoly?',
              points: 1,
              options: [
                { itemId: 'a', text: 'Ano' },
                { itemId: 'b', text: 'Ne' },
              ],
              key: { type: 'SINGLE_CHOICE', correctItemId: 'a' },
            },
          ],
        },
      }),
      'create quiz',
    );
    pv1.cleanups.push(() => withApi(teacher, (a) => deleteQuizViaApi(a, quiz.id)));
    pv1.deleting = {
      chapter: { id: created.id, name: `Exit Po v1 kapitola C ${run}` },
      quiz: { id: quiz.id, name: quizName },
    };
  });
});

When('v editoru kapitoly C zvolí Smazat kapitolu', async ({ page, pv1 }) => {
  await switchTo(page, 'alice');
  await open(page, `/chapters/${pv1.deleting!.chapter.id}/edit`);
  await expect(page.locator('[data-editor-ready="true"]')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: texts.chapters.editor.actions.delete }).click();
});

// The title asks about the chapter by its name: "Smazat kapitolu „X“?".
const deleteDialog = (page: Page) =>
  page.getByRole('alertdialog', {
    name: new RegExp(`^${texts.chapters.editor.deleteDialog.title.split('{name}')[0]}`),
  });

Then(
  'dialog smazání jmenuje navázaný kvíz, řekne, že se odpojí a zůstane, a že se smaže i historie',
  async ({ page, pv1 }) => {
    const d = texts.chapters.editor.deleteDialog;
    const dialog = deleteDialog(page);
    await expect(dialog).toBeVisible();
    // CH-009 (#54): the `one` branch of the catalogue plural ("… navázaný 1 kvíz. Odpojí se, ale zůstane …") and its name.
    const one = /\bone \{([^}]*)\}/.exec(d.quizzes)?.[1];
    if (!one) throw new Error(`no "one" branch in ${d.quizzes}`);
    await expect(dialog).toContainText(one.replace('#', '1'));
    await expect(dialog.getByText(pv1.deleting!.quiz.name)).toBeVisible();
    await expect(dialog.getByText(d.goes.text)).toBeVisible();
  },
);

When('smazání kapitoly potvrdí', async ({ page }) => {
  const deleted = page.waitForResponse((r) => r.request().method() === 'DELETE' && /\/api\/chapters\//.test(r.url()));
  await deleteDialog(page)
    .getByRole('button', { name: texts.chapters.editor.deleteDialog.confirm, exact: true })
    .click();
  expect((await deleted).status()).toBe(204);
});

Then('kapitola C neexistuje a navázaný kvíz zůstal bez kapitoly', async ({ pv1 }) => {
  const { chapter, quiz } = pv1.deleting!;
  await withApi('alice', async (api) => {
    expect((await api.get(`/api/chapters/${chapter.id}`)).status()).toBe(404);
    // The quiz is detached by the chapter's deletion event (eventual).
    await expect
      .poll(
        async () =>
          (await ok<{ chapterId: string | null }>(await api.get(`/api/quizzes/${quiz.id}/summary`), 'quiz')).chapterId,
        { timeout: 30_000 },
      )
      .toBeNull();
  });
});

// ------------------------------------------------------------------------------------------- 9. privacy (R91, S10)

Then('kapitolu se 4 čtenáři ze seedu mají v databázi právě 4 různé pseudonymy', async ({ pv1 }) => {
  expect(chapterLearners(pv1.seed!.reach.chapterId)).toBe(PV1_SEED.readers);
});

Then(
  'dosah té kapitoly přes API vrátí {string} i {string} bez počtu čtenářů',
  async ({ pv1 }, owner: TestUser, admin: TestUser) => {
    for (const user of [owner, admin]) {
      const reach = await withApi(user, async (api) =>
        ok<Record<string, unknown>>(
          await api.get(`/api/analytics/chapters/${pv1.seed!.reach.chapterId}/reach`),
          `reach as ${user}`,
        ),
      );
      // R91: 4 readers are below 5, so not even their number (null, like 0) and no subchapter row.
      expect(reach).toEqual({
        chapterId: pv1.seed!.reach.chapterId,
        learnerCount: null,
        sufficient: false,
        subchapters: [],
      });
    }
  },
);

When('uživatel {string} otevře kapitolu se 4 čtenáři ze seedu', async ({ page, pv1 }, user: TestUser) => {
  await switchTo(page, user);
  await open(page, `/chapters/${pv1.seed!.reach.chapterId}`);
  await expect(h1(page)).toHaveText(pv1.seed!.reach.name);
});
