// The fixture of the authorization sweep, built through the real API from the suite's seed helpers: the warm-up's
// seed (lib/seeding.ts: alice's model, chapter, quiz, group and course), `seed:pv1` (lib/seed-pv1.ts: the selection
// heatmap with one cell of 5 students and one of 4, and a chapter of 4 readers) and objects of its own, named
// "… (matice e2e)" and reused when they exist (idempotent, like the other seeds):
//   alice  a chapter granted only to her seed group (bart), a draft chapter with a history version that holds an
//          image the current content dropped, a draft quiz, a published quiz with bart's result, a draft course;
//   dana   a group of synthetic students (one of them is the identity `member`), a chapter granted only to that group
//          with its own image, a draft chapter, a model, a quiz of that chapter with `member`'s result, and a course
//          of her chapter and alice's group chapter with a course grant to her group (the grant must not reach alice's
//          chapter, Q13: ADR 0009 R86);
//   k ≥ 5  a chapter read by 10 synthetic students (5 read everything, 3 only the first subchapter, 2 opened it), a
//          quiz all 10 took (5 readers vs 5 others: comparison shown) and one 7 took (2 readers: hidden), and alice's
//          small group of 3 of them for the filtered results overview (below 5 first attempts: no detail).
// Synthetic students are the test realm's k6 students (perf/k6/create-users.sh); their numbers 050–064 are this
// fixture's own (seed:analytics uses 001–014, heatmapa.feature 021–029, seed:pv1 031–044).
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { APIRequestContext } from '@playwright/test';
import { SEED_IMAGE } from '../../../scripts/seed/data.ts';
import { apiAs, bearerTokenOf, createModelViaApi, settle } from '../api';
import { createPublishedCourse } from '../courses';
import { makePng } from '../png';
import { grantOnlyToGroup, seedGroup, signInViaApi, studentId } from '../groups';
import type { TestUser } from '../keycloak';
import { readSeed } from '../seed';
import { apiAsSynthetic, synthetic } from '../seed-analytics';
import { SEED_CHAPTER_MODELS, SEED_SUBCHAPTER_IDS } from '../seed-chapter';
import { quizInput } from '../seed-quiz';
import { ensurePv1Seed, heatmapPath, PV1_SEED } from '../seed-pv1';
import { findByName } from '../seeding';
import { subjectOf } from '../stack-db';
import type { HeatmapExpectation, ReachExpectation } from './body-oracles';
import type { Role } from './contracts';
import { NONEXISTENT_CHILD, type SweepFixture } from './matrix';
import type {
  AttemptObject,
  ChapterObject,
  CourseObject,
  Grant,
  GroupObject,
  GuideObject,
  Identity,
  IdentityName,
  ImageObject,
  ModelObject,
  OperationObject,
  QuizObject,
  ResultObject,
  TestObject,
} from './oracle';

const name = (label: string) => `${label} (matice e2e)`;
/** A word every chapter of the fixture contains (searchChapters must return only the readable ones). */
export const SEARCH_TERM = 'autorizace';
/** 0-based indexes into `synthetic` (k6-student-050 … 064). */
const MEMBER = 49;
const DANA_GROUP = [49, 50, 51, 52, 53];
const SMALL = Array.from({ length: 10 }, (_, i) => 54 + i);
export const SYNTHETIC_IDENTITIES: Readonly<Partial<Record<IdentityName, string>>> = { member: synthetic(MEMBER) };
const SUBCHAPTERS = ['mx1', 'mx2', 'mx3'] as const;

export interface BodyFixture {
  readonly heatmap: { readonly url: string; readonly expected: HeatmapExpectation };
  readonly reach: readonly { readonly url: string; readonly label: string; readonly expected: ReachExpectation }[];
  readonly studyImpact: readonly { readonly url: string; readonly label: string; readonly visible: boolean }[];
  readonly overview: readonly { readonly url: string; readonly label: string; readonly detail: boolean }[];
  /** Reading progress of a sweep identity: whether listChapterReadingProgress must list the chapter. */
  readonly readingProgress: readonly {
    readonly identity: IdentityName;
    readonly chapterId: string;
    readonly listed: boolean;
  }[];
}

export interface Built {
  readonly fixture: SweepFixture;
  readonly bodies: BodyFixture;
}

async function ok<T>(response: Awaited<ReturnType<APIRequestContext['get']>>, what: string): Promise<T> {
  if (!response.ok()) throw new Error(`authz fixture: ${what}: ${response.status()} ${await response.text()}`);
  return (response.status() === 204 ? undefined : await response.json()) as T;
}

const nonexistent = (id: string) => `${id.slice(0, -4)}${id.endsWith('ffff') ? 'eeee' : 'ffff'}`;
/** Fields of an object nobody can load: the oracle answers before it reads them, the rows only build paths from them. */
const EMPTY = {
  owner: '',
  owners: [],
  fileId: NONEXISTENT_CHILD,
  pictureId: NONEXISTENT_CHILD,
  textureId: NONEXISTENT_CHILD,
  state: 'published',
  grants: [],
  versions: [],
  chapters: [],
  roles: [],
  usedBy: [],
  historyOf: [],
};
const missing = <K extends TestObject['kind']>(kind: K, realId: string) =>
  ({ ...EMPTY, kind, cls: 'nonexistent', id: nonexistent(realId), missing: true }) as unknown as Extract<
    TestObject,
    { kind: K }
  >;
const malformed = <K extends TestObject['kind']>(kind: K) =>
  ({ ...EMPTY, kind, cls: 'malformed', id: 'bad~id', malformed: true }) as unknown as Extract<TestObject, { kind: K }>;

interface ChapterApi {
  id: string;
  version: number;
  state: 'draft' | 'published';
  ownerId: string;
  content: { blocks: { type: string; data: { file?: { imageId?: string } } }[] };
}

function blocks(label: string, imageId?: string) {
  return [
    { id: 'mx1', type: 'header', data: { text: `${label}: úvod`, level: 1 } },
    { id: 'mx-p1', type: 'paragraph', data: { text: `Text kapitoly pro zkoušku: ${SEARCH_TERM}.` } },
    { id: 'mx2', type: 'header', data: { text: `${label}: jádro`, level: 1 } },
    { id: 'mx-p2', type: 'paragraph', data: { text: 'Druhá podkapitola.' } },
    ...(imageId
      ? [
          {
            id: 'mx-img',
            type: 'image',
            data: { file: { imageId }, alt: SEED_IMAGE.alt, caption: SEED_IMAGE.caption, width: 96, height: 64 },
          },
        ]
      : []),
    { id: 'mx3', type: 'header', data: { text: `${label}: závěr`, level: 1 } },
    { id: 'mx-p3', type: 'paragraph', data: { text: 'Třetí podkapitola.' } },
  ];
}

async function uploadImage(api: APIRequestContext): Promise<string> {
  const { imageId } = await ok<{ imageId: string }>(
    await api.post('/api/chapters/images', {
      headers: { 'Idempotency-Key': randomUUID() },
      multipart: {
        file: { name: SEED_IMAGE.file.name, mimeType: SEED_IMAGE.file.type, buffer: SEED_IMAGE.file.bytes },
      },
    }),
    'upload image',
  );
  return imageId;
}

/** The model's picture, uploaded and saved with it first when it has none. */
async function ensurePicture(api: APIRequestContext, id: string): Promise<string> {
  const m = await ok<{
    pictureId: string | null;
    name: string;
    description: string | null;
    studentDescription: string | null;
    version: number;
    model: { id: string };
    mainTexture: { textureFileId: string } | null;
  }>(await api.get(`/api/models/${id}`), `model ${id}`);
  if (m.pictureId) return m.pictureId;
  const { pictureId } = await ok<{ pictureId: string }>(
    await api.post('/api/models/pictures', {
      multipart: { file: { name: 'picture.png', mimeType: 'image/png', buffer: makePng(780, 540) } },
    }),
    'upload model picture',
  );
  await ok(
    await api.put(`/api/models/${id}`, {
      headers: { 'Idempotency-Key': randomUUID() },
      data: {
        name: m.name,
        description: m.description,
        studentDescription: m.studentDescription,
        version: m.version,
        picture: {
          pictureId,
          view: null,
          source: { modelFileId: m.model.id, mainTextureFileId: m.mainTexture?.textureFileId ?? null },
        },
      },
    }),
    `picture of model ${id}`,
  );
  return pictureId;
}

/** A chapter of `api`'s user, found by name or created (published when asked, then granted only to `onlyGroup`). */
async function ensureChapter(
  api: APIRequestContext,
  label: string,
  options: { modelId: string; publish: boolean; onlyGroup?: string; image?: boolean },
): Promise<ChapterApi> {
  const found = await findByName(api, '/api/chapters', name(label));
  if (found) return ok<ChapterApi>(await api.get(`/api/chapters/${found}`), `chapter ${label}`);
  const imageId = options.image ? await uploadImage(api) : undefined;
  const created = await ok<{ id: string; version: number }>(
    await api.post('/api/chapters', {
      headers: { 'Idempotency-Key': randomUUID() },
      data: { name: name(label), content: { blocks: blocks(label, imageId) }, mainModelId: options.modelId },
    }),
    `create chapter ${label}`,
  );
  if (options.publish)
    await ok(
      await api.post(`/api/chapters/${created.id}/publish`, {
        data: { version: created.version, access: { audience: 'all-authenticated' } },
      }),
      'publish',
    );
  if (options.onlyGroup) await grantOnlyToGroup(api, created.id, options.onlyGroup);
  return ok<ChapterApi>(await api.get(`/api/chapters/${created.id}`), `chapter ${label}`);
}

const imagesOf = (chapter: Pick<ChapterApi, 'content'>) =>
  chapter.content.blocks.flatMap((b) => (b.type === 'image' && b.data.file?.imageId ? [b.data.file.imageId] : []));

/** The draft chapter whose history holds an image its current content dropped (#347). */
async function historyChapter(alice: APIRequestContext, modelId: string) {
  let chapter = await ensureChapter(alice, 'Koncept s historií', { modelId, publish: false, image: true });
  const versions = async () =>
    (await ok<{ elements: { version: number }[] }>(await alice.get(`/api/chapters/${chapter.id}/versions`), 'versions'))
      .elements;
  if ((await versions()).length === 0) {
    await ok(
      await alice.put(`/api/chapters/${chapter.id}`, {
        data: {
          name: name('Koncept s historií'),
          content: { blocks: blocks('Koncept s historií') },
          mainModelId: modelId,
          version: chapter.version,
        },
      }),
      'drop the image from the history chapter',
    );
    chapter = await ok<ChapterApi>(await alice.get(`/api/chapters/${chapter.id}`), 'history chapter');
  }
  const numbers = (await versions()).map((v) => v.version);
  const old = await ok<ChapterApi>(
    await alice.get(`/api/chapters/${chapter.id}/versions/${numbers.at(-1)}`),
    'version',
  );
  const historyImage = imagesOf(old).find((id) => !imagesOf(chapter).includes(id));
  if (!historyImage) throw new Error('authz fixture: the history chapter lost its history image');
  return { chapter, versions: numbers, historyImage };
}

interface QuizApi {
  id: string;
  state: 'draft' | 'published';
  ownerId: string;
  chapterId: string | null;
  showCorrectAnswers: boolean;
  version: number;
}

async function ensureQuiz(
  api: APIRequestContext,
  label: string,
  options: { chapterId: string | null; publish: boolean; showCorrectAnswers?: boolean },
): Promise<QuizApi> {
  const found = await findByName(api, '/api/quizzes', name(label));
  if (found) return ok<QuizApi>(await api.get(`/api/quizzes/${found}/summary`), `quiz ${label}`);
  const input = {
    ...quizInput({ name: name(label), chapterId: options.chapterId }),
    maxAttempts: null,
    showCorrectAnswers: !!options.showCorrectAnswers,
  };
  const created = await ok<{ id: string; version: number }>(
    await api.post('/api/quizzes', { headers: { 'Idempotency-Key': randomUUID() }, data: input }),
    `create quiz ${label}`,
  );
  if (options.publish)
    await ok(await api.post(`/api/quizzes/${created.id}/publish`, { data: { version: created.version } }), 'publish');
  return ok<QuizApi>(await api.get(`/api/quizzes/${created.id}/summary`), `quiz ${label}`);
}

interface Result {
  id: string;
  attemptId: string;
  userId: string;
}

/** The caller's first result of the quiz, taking it once when there is none (`right` picks the correct option). */
async function resultOf(student: APIRequestContext, quizId: string, right: boolean): Promise<Result> {
  const mine = await ok<{ elements: Result[] }>(
    await student.get(`/api/results?quizId=${quizId}&size=100&sortDir=asc`),
    'results',
  );
  if (mine.elements[0]) return mine.elements[0];
  const attempt = await ok<{
    attemptId: string;
    questions: { questionId: string; options?: { itemId: string; text: string }[] }[];
  }>(
    await student.post('/api/attempts', { headers: { 'Idempotency-Key': randomUUID() }, data: { quizId } }),
    'start attempt',
  );
  const answers = attempt.questions.map((q) => {
    const itemId = q.options?.find((o) => o.text === (right ? 'Stehenní kost' : 'Holenní kost'))?.itemId;
    if (!itemId) throw new Error('authz fixture: the quiz question lost its options');
    return { questionId: q.questionId, answer: { type: 'SINGLE_CHOICE', itemId } };
  });
  return ok<Result>(
    await student.post(`/api/attempts/${attempt.attemptId}/submit`, {
      headers: { 'Idempotency-Key': randomUUID() },
      data: { answers },
    }),
    'submit attempt',
  );
}

async function withSynthetic<T>(index: number, work: (api: APIRequestContext) => Promise<T>): Promise<T> {
  const api = await apiAsSynthetic(synthetic(index));
  try {
    return await work(api);
  } finally {
    await api.dispose();
  }
}

async function ensureGroup(api: APIRequestContext, label: string, members: readonly number[]): Promise<string> {
  const found = await findByName(api, '/api/groups', name(label));
  if (found) return found;
  for (const i of members) await withSynthetic(i, signInViaApi);
  const ids = [];
  for (const i of members) ids.push(await studentId(api, synthetic(i)));
  return (await seedGroup(api, name(label), ids)).id;
}

interface GrantApi {
  target: { type: 'user' | 'group' | 'all-authenticated'; userId?: string; groupId?: string };
  origin: { type: 'direct' | 'course' };
  active?: boolean;
}

/** A course grant as the reach rule needs it (ADR 0010 R100): who founded it and whether an admin did. */
interface CourseGrantApi extends GrantApi {
  creatorId?: string;
  createdByAdmin?: boolean;
}

const toGrant = (g: GrantApi): Grant | null =>
  g.target.type === 'all-authenticated'
    ? { type: 'all' }
    : g.target.type === 'group' && g.target.groupId
      ? { type: 'group', groupId: g.target.groupId }
      : g.target.type === 'user' && g.target.userId
        ? { type: 'user', userId: g.target.userId }
        : null;

/** Direct grants of a chapter as its listing says (the fixture's own setup, read once as the administrator). */
async function directGrants(carol: APIRequestContext, chapterId: string): Promise<Grant[]> {
  const grants = await ok<GrantApi[]>(await carol.get(`/api/chapters/${chapterId}/access-grants`), 'chapter grants');
  return grants.filter((g) => g.origin.type === 'direct' && g.active !== false).flatMap((g) => toGrant(g) ?? []);
}

/** The guides of apps/api/guides (index.json) per role set, and an image each names. */
function guides(): { guides: GuideObject[]; images: GuideObject[] } {
  const dir = path.resolve(import.meta.dirname, '../../../apps/api/guides');
  const index = JSON.parse(readFileSync(path.join(dir, 'index.json'), 'utf8')) as { id: string; roles: Role[] }[];
  const imageRoles = new Map<string, Set<Role>>();
  const imagesOfGuide = new Map<string, string[]>();
  for (const g of index) {
    const text = readFileSync(path.join(dir, `${g.id}.json`), 'utf8');
    const names = [...text.matchAll(/\/api\/docs\/images\/([A-Za-z0-9._-]+)/g)].map((m) => m[1]!);
    imagesOfGuide.set(g.id, names);
    for (const n of names) imageRoles.set(n, new Set([...(imageRoles.get(n) ?? []), ...g.roles]));
  }
  const bySet = new Map<string, { id: string; roles: Role[] }>();
  for (const g of index) {
    const key = [...g.roles].sort().join(',');
    if (!bySet.has(key) && (imagesOfGuide.get(g.id)?.length ?? 0) > 0) bySet.set(key, g);
  }
  const list = [...bySet.entries()];
  return {
    guides: [
      ...list.map(([key, g]) => ({ kind: 'guide' as const, cls: key.replaceAll(',', '+'), id: g.id, roles: g.roles })),
      { kind: 'guide', cls: 'nonexistent', id: 'no-such-guide', roles: [], missing: true },
    ],
    images: [
      ...list.map(([key, g]) => {
        const file = imagesOfGuide.get(g.id)![0]!;
        return {
          kind: 'doc-image' as const,
          cls: key.replaceAll(',', '+'),
          id: file,
          roles: [...imageRoles.get(file)!],
        };
      }),
      { kind: 'doc-image', cls: 'nonexistent', id: 'no-such-image.webp', roles: [], missing: true },
    ],
  };
}

/**
 * bart's reading progress on a readable chapter (the seed chapter) and on one that loses its grant afterwards: the
 * listing must keep the first and drop the second (chapter.yaml listChapterReadingProgress, S12). Repeatable: the
 * grant is given, read and removed again on every run.
 */
async function readingProgress(
  alice: APIRequestContext,
  bart: APIRequestContext,
  modelId: string,
  seedChapterId: string,
  groupId: string,
) {
  const revoked = await ensureChapter(alice, 'Odebrané zpřístupnění', { modelId, publish: true });
  await grantOnlyToGroup(alice, revoked.id, groupId);
  for (const [chapterId, subchapterId] of [
    [seedChapterId, SEED_SUBCHAPTER_IDS[0]],
    [revoked.id, 'mx1'],
  ] as const)
    await ok(
      await bart.put(`/api/chapters/${chapterId}/reading-progress`, { data: { subchapterId, read: true } }),
      'reading progress',
    );
  const grants = await ok<{ id: string }[]>(await alice.get(`/api/chapters/${revoked.id}/access-grants`), 'grants');
  for (const g of grants)
    await ok(await alice.delete(`/api/chapters/${revoked.id}/access-grants/${g.id}`), 'drop grant');
  return [
    { identity: 'bart' as const, chapterId: seedChapterId, listed: true },
    { identity: 'bart' as const, chapterId: revoked.id, listed: false },
  ];
}

/** The k ≥ 5 chapter, its two quizzes and the small group (see the file header); idempotent per student. */
async function smallSubgroup(alice: APIRequestContext, modelId: string) {
  const chapter = await ensureChapter(alice, 'Dosah malé podskupiny', { modelId, publish: true });
  const qa = await ensureQuiz(alice, 'Kvíz se srovnáním', { chapterId: chapter.id, publish: true });
  const qb = await ensureQuiz(alice, 'Kvíz bez srovnání', { chapterId: chapter.id, publish: true });
  const readAll = SMALL.slice(0, 5);
  const readFirst = SMALL.slice(5, 8);
  for (const i of SMALL) {
    await withSynthetic(i, async (student) => {
      const progress = async (subchapterId: string, read: boolean) =>
        ok(
          await student.put(`/api/chapters/${chapter.id}/reading-progress`, { data: { subchapterId, read } }),
          'progress',
        );
      if (readAll.includes(i)) for (const s of SUBCHAPTERS) await progress(s, true);
      else await progress('mx1', readFirst.includes(i));
      // Readers answer right, the others wrong: the overview has a wrong answer to show from 5 first attempts.
      await resultOf(student, qa.id, readAll.includes(i));
      if ([...readAll.slice(0, 2), ...SMALL.slice(5)].includes(i)) await resultOf(student, qb.id, readAll.includes(i));
    });
  }
  const group = await ensureGroup(alice, 'Malá skupina', SMALL.slice(0, 3));
  // Reading records arrive through the outbox (eventual): the reach shows all 10 once they are in.
  const until = Date.now() + 90_000;
  for (;;) {
    const reach = await ok<{ learnerCount: number | null }>(
      await alice.get(`/api/analytics/chapters/${chapter.id}/reach`),
      'reach',
    );
    if (reach.learnerCount === SMALL.length) break;
    if (Date.now() > until) throw new Error(`authz fixture: reach ${reach.learnerCount}, not ${SMALL.length}`);
    await new Promise((r) => setTimeout(r, 1_500));
  }
  return { chapter, qa, qb, group };
}

export async function buildFixture(): Promise<Built> {
  const seed = readSeed();
  if (!seed.model || !seed.chapter || !seed.quiz || !seed.group || !seed.course)
    throw new Error('authz fixture: the warm-up seed is missing (run the warm-up project first)');
  const users = ['alice', 'bart', 'carol', 'dana', 'erik'] as const satisfies readonly TestUser[];
  const subs = {} as Record<IdentityName, string | null>;
  for (const u of users) subs[u] = subjectOf(await bearerTokenOf(u));
  const api = Object.fromEntries(await Promise.all(users.map(async (u) => [u, await apiAs(u)] as const))) as Record<
    (typeof users)[number],
    APIRequestContext
  >;
  try {
    const { alice, dana, carol, bart } = api;
    await signInViaApi(api.erik);
    await signInViaApi(bart);
    subs.member = await withSynthetic(MEMBER, async (m) => {
      await signInViaApi(m);
      return studentId(dana, synthetic(MEMBER));
    });
    subs.anonymous = null;

    // ---- alice
    const seedChapter = await ok<ChapterApi>(await alice.get(`/api/chapters/${seed.chapter}`), 'seed chapter');
    const groupChapter = await ensureChapter(alice, 'Jen pro skupinu', {
      modelId: seed.model,
      publish: true,
      onlyGroup: seed.group,
    });
    const history = await historyChapter(alice, seed.model);
    // ADR 0010 R106 (#394): dana co-authors the history chapter (`edit`, idempotent), so the sweep checks what a
    // co-author may do (edit, history, restore, import, the list of collaborators) and may not (publish, delete,
    // owner, access, reach). The probes on it write nothing (invalid bodies, missing versions, nonexistent children).
    await ok(
      await alice.put(`/api/chapters/${history.chapter.id}/collaborators/${subs.dana}`, { data: { right: 'edit' } }),
      'dana co-authors the history chapter',
    );
    const quizWithResult = await ensureQuiz(alice, 'Kvíz s výsledkem', {
      chapterId: seed.chapter,
      publish: true,
      showCorrectAnswers: true,
    });
    const draftQuiz = await ensureQuiz(alice, 'Koncept kvízu', { chapterId: null, publish: false });
    const bartResult = await resultOf(bart, quizWithResult.id, true);
    const draftCourseId =
      (await findByName(alice, '/api/courses', name('Koncept kurzu'))) ??
      (
        await ok<{ id: string }>(
          await alice.post('/api/courses', { data: { name: name('Koncept kurzu'), chapterIds: [seed.chapter] } }),
          'draft course',
        )
      ).id;
    const draftModelId = await findByName(alice, '/api/models', SEED_CHAPTER_MODELS.draft);
    if (!draftModelId) throw new Error("authz fixture: the seed chapter's draft model is missing");
    const aliceOperation = (
      await ok<{ elements: { id: string; kind: string }[] }>(
        await alice.get('/api/operations?kind=file-check&size=1'),
        'operations',
      )
    ).elements[0];
    if (!aliceOperation) throw new Error('authz fixture: alice has no file-check operation (the seed uploads files)');

    // ---- dana
    const danaGroup = await ensureGroup(dana, 'Skupina Dany', DANA_GROUP);
    const danaChapter = await ensureChapter(dana, 'Kapitola Dany', {
      modelId: seed.model,
      publish: true,
      onlyGroup: danaGroup,
      image: true,
    });
    const danaDraft = await ensureChapter(dana, 'Koncept Dany', { modelId: seed.model, publish: false });
    const danaModelId =
      (await findByName(dana, '/api/models', name('Model Dany'))) ??
      (await createModelViaApi(dana, { name: name('Model Dany'), publish: true }));
    const danaQuiz = await ensureQuiz(dana, 'Kvíz Dany', { chapterId: danaChapter.id, publish: true });
    const memberResult = await withSynthetic(MEMBER, (m) => resultOf(m, danaQuiz.id, true));
    let danaCourseId = await findByName(dana, '/api/courses', name('Kurz Dany'));
    if (!danaCourseId) {
      // ADR 0010 R101: dana may add only her own chapter; carol (admin) puts alice's group chapter in, so dana's
      // course grant meets a chapter it does not reach (R100).
      const course = await createPublishedCourse(dana, name('Kurz Dany'), [danaChapter.id]);
      await ok(
        await carol.put(`/api/courses/${course.id}`, {
          data: {
            name: name('Kurz Dany'),
            chapterIds: [danaChapter.id, groupChapter.id],
            state: 'published',
            version: course.version,
          },
        }),
        "alice's chapter into dana's course",
      );
      danaCourseId = course.id;
      await ok(
        await dana.post(`/api/courses/${danaCourseId}/access-grants`, {
          data: { target: { type: 'group', groupId: danaGroup } },
        }),
        'course grant',
      );
    }

    // ---- an export of carol's (downloadLearningExport: only the initiator)
    const exportOp = await settle(
      carol,
      await ok(
        await carol.post('/api/analytics/exports', {
          headers: { 'Idempotency-Key': randomUUID() },
          data: { from: new Date(Date.now() - 7 * 86_400_000).toISOString(), to: new Date().toISOString() },
        }),
        'start export',
      ),
    );

    // ---- k ≥ 5
    const small = await smallSubgroup(alice, seed.model);
    const progress = await readingProgress(alice, bart, seed.model, seed.chapter, seed.group);
    const pv1 = await ensurePv1Seed();

    // ---- identities
    const identities: Record<IdentityName, Identity> = {
      anonymous: { name: 'anonymous', roles: [], sub: null, groups: [] },
      bart: { name: 'bart', roles: ['student'], sub: subs.bart, groups: [seed.group] },
      erik: { name: 'erik', roles: ['student'], sub: subs.erik, groups: [] },
      member: { name: 'member', roles: ['student'], sub: subs.member, groups: [danaGroup] },
      alice: { name: 'alice', roles: ['student', 'teacher'], sub: subs.alice, groups: [] },
      dana: { name: 'dana', roles: ['student', 'teacher'], sub: subs.dana, groups: [] },
      carol: { name: 'carol', roles: ['student', 'admin'], sub: subs.carol, groups: [] },
    };

    // ---- courses first: a grant reaches the chapters its founder owns or shares, an admin's all (R100, CRS-035);
    // the fixture shares one chapter: dana co-authors the history chapter (above)
    const courseApi = async (id: string) =>
      ok<{ id: string; ownerIds: string[]; state: 'draft' | 'published'; chapterIds: string[] }>(
        await carol.get(`/api/courses/${id}`),
        'course',
      );
    const courseGrants = async (id: string) =>
      (await ok<CourseGrantApi[]>(await carol.get(`/api/courses/${id}/access-grants`), 'course grants')).flatMap(
        (g) => {
          const grant = toGrant(g);
          return grant ? [{ grant, creatorId: g.creatorId ?? null, createdByAdmin: g.createdByAdmin === true }] : [];
        },
      );
    const courses = await Promise.all(
      [seed.course, draftCourseId, danaCourseId].map(async (id) => ({
        ...(await courseApi(id)),
        grants: await courseGrants(id),
      })),
    );
    // R100: a course grant reaches a chapter of its creator's own or shared with her (`share` or `edit`), an admin's any.
    const inherited = (chapterId: string, sharing: readonly string[]): Grant[] =>
      courses.flatMap((c) =>
        c.chapterIds.includes(chapterId)
          ? c.grants
              .filter((g) => g.createdByAdmin || (g.creatorId !== null && sharing.includes(g.creatorId)))
              .map((g) => g.grant)
          : [],
      );
    const collaboratorsOf = async (id: string) =>
      (
        await ok<{ elements: { userId: string; right: 'share' | 'edit' }[] }>(
          await carol.get(`/api/chapters/${id}/collaborators`),
          'collaborators',
        )
      ).elements.map(({ userId, right }) => ({ userId, right }));
    const chapter = async (cls: string, c: ChapterApi, versions: number[] = []): Promise<ChapterObject> => {
      const collaborators = await collaboratorsOf(c.id);
      const sharing = [c.ownerId, ...collaborators.map((x) => x.userId)];
      return {
        kind: 'chapter',
        cls,
        id: c.id,
        owner: c.ownerId,
        state: c.state,
        grants: [...(await directGrants(carol, c.id)), ...inherited(c.id, sharing)],
        versions,
        collaborators,
      };
    };
    const versionsOf = async (id: string) =>
      (
        await ok<{ elements: { version: number }[] }>(await carol.get(`/api/chapters/${id}/versions`), 'versions')
      ).elements.map((v) => v.version);
    const chapters = {
      seed: await chapter('alice-published-all', seedChapter, await versionsOf(seedChapter.id)),
      group: await chapter('alice-published-group', groupChapter, await versionsOf(groupChapter.id)),
      history: await chapter('alice-draft-history', history.chapter, history.versions),
      dana: await chapter('dana-published-group', danaChapter, await versionsOf(danaChapter.id)),
      danaDraft: await chapter('dana-draft', danaDraft, await versionsOf(danaDraft.id)),
    };
    const smallChapter = await chapter('alice-small-subgroup', small.chapter);
    // The oracle models the collaborators each chapter has (read above); the sweep expects exactly one co-author, dana on
    // the history chapter: a share seeded elsewhere must fail here, not change the sweep's coverage silently.
    for (const c of [...Object.values(chapters), smallChapter]) {
      const expected = c === chapters.history ? [{ userId: subs.dana, right: 'edit' }] : [];
      if (JSON.stringify(c.collaborators) !== JSON.stringify(expected))
        throw new Error(`authz fixture: chapter ${c.cls} has collaborators ${JSON.stringify(c.collaborators)}`);
    }
    const chapterById = new Map([...Object.values(chapters), smallChapter].map((c) => [c.id, c]));
    const courseObject = (cls: string, c: (typeof courses)[number]): CourseObject => ({
      kind: 'course',
      cls,
      id: c.id,
      owners: c.ownerIds,
      state: c.state,
      chapters: c.chapterIds.flatMap((id) => chapterById.get(id) ?? []),
    });
    for (const c of courses)
      for (const id of c.chapterIds)
        if (!chapterById.has(id))
          throw new Error(`authz fixture: course ${c.id} holds chapter ${id} the fixture does not model`);

    const model = async (cls: string, id: string, owner: TestUser): Promise<ModelObject> => {
      const m = await ok<{
        id: string;
        ownerId: string;
        state: 'draft' | 'published';
        model: { id: string };
        otherTextures: { id: string; name: string }[];
      }>(await api[owner].get(`/api/models/${id}`), `model ${cls}`);
      const texture = m.otherTextures.find((t) => t.name === 'Oblasti') ?? m.otherTextures[0];
      if (!texture) throw new Error(`authz fixture: model ${cls} has no other texture`);
      // The heatmap's model is not saved again: a new version would reset its selections (AN-069).
      const pictureId = cls === 'alice-heatmap' ? NONEXISTENT_CHILD : await ensurePicture(api[owner], id);
      const own = { kind: 'model', cls, id, owner: m.ownerId, state: m.state } as const;
      return { ...own, fileId: m.model.id, textureId: texture.id, pictureId };
    };
    const models = {
      seed: await model('alice-published', seed.model, 'alice'),
      draft: await model('alice-draft', draftModelId, 'alice'),
      dana: await model('dana-published', danaModelId, 'dana'),
      heatmap: await model('alice-heatmap', pv1.heatmap.modelId, 'alice'),
    };
    const quiz = (cls: string, q: QuizApi): QuizObject => ({
      kind: 'quiz',
      cls,
      id: q.id,
      owner: q.ownerId,
      state: q.state,
      chapter: q.chapterId ? (chapterById.get(q.chapterId) ?? null) : null,
      showCorrectAnswers: q.showCorrectAnswers,
    });
    const quizzes = {
      alice: quiz('alice-published-all', quizWithResult),
      draft: quiz('alice-draft', draftQuiz),
      dana: quiz('dana-published-group', danaQuiz),
      qa: quiz('alice-small-subgroup', small.qa),
    };
    if (quizzes.alice.chapter === null || quizzes.dana.chapter === null)
      throw new Error('authz fixture: quiz chapters not modelled');
    const groups: Record<'alice' | 'dana' | 'small', GroupObject> = {
      alice: { kind: 'group', cls: 'alice', id: seed.group, owner: subs.alice!, source: 'manual' },
      dana: { kind: 'group', cls: 'dana', id: danaGroup, owner: subs.dana!, source: 'manual' },
      small: { kind: 'group', cls: 'alice-small', id: small.group, owner: subs.alice!, source: 'manual' },
    };
    const courseObjects = {
      seed: courseObject('alice-published', courses[0]!),
      draft: courseObject('alice-draft', courses[1]!),
      dana: courseObject('dana-published', courses[2]!),
    };
    const attempts: AttemptObject[] = [
      { kind: 'attempt', cls: 'bart', id: bartResult.attemptId, user: bartResult.userId },
      { kind: 'attempt', cls: 'member', id: memberResult.attemptId, user: memberResult.userId },
      missing('attempt', bartResult.attemptId),
      malformed('attempt'),
    ];
    const results: ResultObject[] = [
      { kind: 'result', cls: 'bart', id: bartResult.id, user: bartResult.userId, quiz: quizzes.alice },
      { kind: 'result', cls: 'member', id: memberResult.id, user: memberResult.userId, quiz: quizzes.dana },
      missing('result', bartResult.id),
      malformed('result'),
    ];
    const operations: OperationObject[] = [
      {
        kind: 'operation',
        cls: 'alice-upload',
        id: aliceOperation.id,
        initiator: subs.alice!,
        type: aliceOperation.kind,
      },
      { kind: 'operation', cls: 'carol-export', id: exportOp.id, initiator: subs.carol!, type: 'analytics-export' },
      missing('operation', exportOp.id),
      malformed('operation'),
    ];
    const seedImage = imagesOf(seedChapter)[0];
    const danaImage = imagesOf(danaChapter)[0];
    if (!seedImage || !danaImage) throw new Error('authz fixture: a chapter image is missing');
    const images: ImageObject[] = [
      { kind: 'image', cls: 'alice-live-all', id: seedImage, usedBy: [chapters.seed], historyOf: [] },
      { kind: 'image', cls: 'dana-live-group', id: danaImage, usedBy: [chapters.dana], historyOf: [] },
      { kind: 'image', cls: 'alice-history-only', id: history.historyImage, usedBy: [], historyOf: [chapters.history] },
      missing('image', seedImage),
      malformed('image'),
    ];
    const docs = guides();
    const nonexistentChapter = missing('chapter', seed.chapter);
    const nonexistentCourse = missing('course', seed.course);
    const nonexistentGroup = missing('group', seed.group);
    const nonexistentModel = missing('model', seed.model);

    const fixture: SweepFixture = {
      identities,
      objects: {
        chapter: [...Object.values(chapters), nonexistentChapter, malformed('chapter')],
        model: [models.seed, models.draft, models.dana, nonexistentModel, malformed('model')],
        quiz: [quizzes.alice, quizzes.draft, quizzes.dana, missing('quiz', quizzes.alice.id), malformed('quiz')],
        attempt: attempts,
        result: results,
        course: [courseObjects.seed, courseObjects.draft, courseObjects.dana, nonexistentCourse, malformed('course')],
        group: [groups.alice, groups.dana, nonexistentGroup, malformed('group')],
        operation: operations,
        image: images,
        guide: docs.guides,
        'doc-image': docs.images,
        import: [{ kind: 'import', cls: 'new', id: '', target: null }],
      },
      params: { searchTerm: SEARCH_TERM, anyQuiz: quizzes.alice.id, anyModel: seed.model, anyPerson: subs.bart! },
      filters: {
        quizOf: {
          anonymous: quizzes.qa,
          bart: quizzes.qa,
          erik: quizzes.qa,
          member: quizzes.qa,
          alice: quizzes.qa,
          carol: quizzes.qa,
          dana: quizzes.dana,
        },
        groups: [groups.small, groups.dana, nonexistentGroup],
        courses: [courseObjects.seed, courseObjects.dana, nonexistentCourse],
      },
      grantTargets: {
        chapters: [chapters.history, chapters.danaDraft, nonexistentChapter],
        courses: [courseObjects.seed, courseObjects.dana, nonexistentCourse],
        groups: [groups.alice, groups.dana, nonexistentGroup],
      },
      importTargets: [chapters.history, chapters.danaDraft, nonexistentChapter],
      heatmapModels: [models.heatmap, models.dana, nonexistentModel],
      zip: emptyZip(),
    };
    const reachUrl = (id: string) => `/api/analytics/chapters/${id}/reach`;
    const bodies: BodyFixture = {
      heatmap: {
        url: heatmapPath(pv1.heatmap),
        expected: {
          learnerCount: PV1_SEED.cell.band,
          cells: [{ x: PV1_SEED.cell.x, y: PV1_SEED.cell.y, learners: PV1_SEED.cell.band }],
        },
      },
      reach: [
        {
          url: reachUrl(pv1.reach.chapterId),
          label: `${PV1_SEED.readers} readers`,
          expected: { learnerCount: null, subchapters: {} },
        },
        {
          url: reachUrl(small.chapter.id),
          label: '10 readers, subchapters 8/5/5 completed',
          expected: {
            learnerCount: SMALL.length,
            subchapters: {
              mx1: { opened: null, completed: null },
              mx2: { opened: 5, completed: 5 },
              mx3: { opened: 5, completed: 5 },
            },
          },
        },
      ],
      studyImpact: [
        { url: `/api/analytics/quizzes/${small.qa.id}/study-impact`, label: '5 readers vs 5 others', visible: true },
        { url: `/api/analytics/quizzes/${small.qb.id}/study-impact`, label: '2 readers vs 5 others', visible: false },
      ],
      overview: [
        { url: `/api/results/overview?quizId=${small.qa.id}`, label: '10 first attempts', detail: true },
        {
          url: `/api/results/overview?quizId=${small.qa.id}&groupId=${small.group}`,
          label: 'small group of 3',
          detail: false,
        },
      ],
      readingProgress: progress,
    };
    return { fixture, bodies };
  } finally {
    await Promise.all(Object.values(api).map((a) => a.dispose()));
  }
}

/** The smallest valid ZIP (an empty end-of-central-directory record): the import probes never get to read it. */
export function emptyZip(): Buffer {
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  return eocd;
}
