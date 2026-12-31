// `seed.ts --dataset docs` (#488): builds the docs dataset of docs-data.ts on a fresh, dedicated stack through the same
// public API as the staging seed, as the docs personas of the stack's test realm (docs-personas.sh imports them first).
// Idempotent by name like the staging seed: a model, group, chapter, course or quiz found by its exact name is reused,
// and a student who already has a practice result is not replayed.
//
// What the class does goes through the real producers (reading progress T1, browser batches T2, attempts). Only one
// thing is written into the database directly, as in the heatmap e2e (e2e/lib/stack-db.ts, `mongosh` in the stack's
// mongo container): the students' learning records are moved a few days back, because the heatmap counts only days
// before today and a guide shot cannot wait for tomorrow.
import { createRequire } from 'node:module';
import path from 'node:path';
import type { SeedApi } from './api.ts';
import type { SeedFile } from './data.ts';
import {
  csvOf,
  DOCS_BACKDATE_DAYS,
  DOCS_CHAPTERS,
  DOCS_CLASS,
  DOCS_COURSE,
  DOCS_GROUP,
  DOCS_IMAGE,
  DOCS_MODEL,
  DOCS_PERSONAS,
  DOCS_ASSETS_ENV,
  DOCS_PICKS,
  DOCS_PLANNED_AREA,
  DOCS_QUIZZES,
  DOCS_ROLES,
  DOCS_TEXTURE_QUESTIONS,
  DOCS_TEXTURES,
  missingAreaNames,
  type DocsAssets,
  type DocsChapterKey,
  type DocsModelRef,
  type DocsQuiz,
  type DocsQuizKey,
  type DocsStudentPlan,
  type PartsKey,
} from './docs-data.ts';

type Log = (line: string) => void;

/** The API as one persona (each signs in with the password grant of the test client, like the staging seed). */
export type SignIn = (login: string) => Promise<SeedApi>;

/** Moves the learning records of learners back (the e2e heatmap's mechanism); returns how many records moved. */
export type Backdate = (learners: readonly { token: string; days: number }[]) => Promise<number>;

/** UV (0–1, v from the bottom as the viewer reads it) of a point inside the area of `color` in the mask. */
export type AreaUv = (texture: SeedFile, color: string) => readonly [number, number];

export interface DocsSeedResult {
  modelId: string;
  groupId: string;
  chapters: Record<DocsChapterKey, string>;
  courseId: string;
  quizzes: Record<DocsQuizKey, string>;
  /** Students whose part was replayed in this run (0 on a re-run). */
  replayed: number;
  backdated: number;
}

interface TextureDetail {
  id: string;
  name?: string | null;
  areas?: { areaId: string; color: string; name: string }[];
}
interface ModelFileNode {
  id: string;
  name?: string | null;
  senseType: string;
  relatedFiles?: ModelFileNode[];
}
interface ModelDetail {
  state: string;
  version: number;
  description?: string | null;
  studentDescription?: string | null;
  model?: ModelFileNode;
  otherTextures?: TextureDetail[];
}

const textureKeyOf = (name: string | null | undefined): PartsKey | null =>
  (Object.keys(DOCS_TEXTURES) as (keyof typeof DOCS_TEXTURES)[]).find(
    (k): k is PartsKey => k !== 'main' && DOCS_TEXTURES[k] === name,
  ) ?? null;

/** Colours of the seeded model's areas by texture and name (the texture questions answer by colour). */
export type AreaColors = Record<PartsKey, Record<string, string>>;

function modelRef(id: string, detail: ModelDetail): { ref: DocsModelRef; colors: AreaColors } {
  const textures = {} as Record<PartsKey, { id: string; areaIds: Record<string, string> }>;
  const colors = {} as AreaColors;
  for (const t of detail.otherTextures ?? []) {
    const key = textureKeyOf(t.name);
    if (!key) continue;
    textures[key] = { id: t.id, areaIds: Object.fromEntries((t.areas ?? []).map((a) => [a.name, a.areaId])) };
    colors[key] = Object.fromEntries((t.areas ?? []).map((a) => [a.name, a.color.toLowerCase()]));
  }
  for (const key of ['parts1', 'parts2'] as const)
    if (!textures[key]) throw new Error(`docs model ${id} has no texture "${DOCS_TEXTURES[key]}"`);
  return { ref: { id, textures }, colors };
}

async function publishIfDraft(api: SeedApi, kind: 'models' | 'chapters' | 'quizzes', id: string): Promise<void> {
  const item = await api.call<{ state: string; version: number }>(
    'GET',
    kind === 'quizzes' ? `/api/quizzes/${id}/summary` : `/api/${kind}/${id}`,
  );
  if (item.state !== 'published')
    await api.call(
      'POST',
      `/api/${kind}/${id}/publish`,
      // Publishing a chapter adds nobody by itself (CRS-013): the seeded ones are for everybody signed in.
      { version: item.version, ...(kind === 'chapters' ? { access: { audience: 'all-authenticated' } } : {}) },
      [200, 202, 204],
    );
}

/**
 * The femur model. A new one is created with the first parts CSV plus DOCS_PLANNED_AREA (the area the author meant
 * to paint), so the body chapter can link it; `fixPlannedArea` later uploads the real CSV.
 */
async function seedModel(api: SeedApi, assets: DocsAssets, log: Log): Promise<{ id: string; reused: boolean }> {
  const found = await api.findByName('/api/models', DOCS_MODEL.name);
  if (found) {
    log(`model ${DOCS_MODEL.name} ${found} reused`);
    return { id: found, reused: true };
  }
  const planned = DOCS_PLANNED_AREA;
  const parts = assets.parts;
  const csvFor = (key: PartsKey): SeedFile =>
    key === planned.texture
      ? {
          ...parts[key].csv,
          bytes: Buffer.from(csvOf([...parts[key].areas, { color: planned.color, name: planned.name }]), 'utf8'),
        }
      : parts[key].csv;
  const texture = async (key: PartsKey) => ({
    uploadId: await api.upload(parts[key].texture),
    fileSenseType: 'OTHER_TEXTURE',
    name: DOCS_TEXTURES[key],
    relatedFiles: [{ uploadId: await api.upload(csvFor(key)), fileSenseType: 'CSV_FILE' }],
  });
  const files = {
    uploadId: await api.upload(assets.obj, 600_000),
    fileSenseType: 'MODEL',
    relatedFiles: [
      { uploadId: await api.upload(assets.mainTexture), fileSenseType: 'MAIN_TEXTURE', name: DOCS_TEXTURES.main },
      await texture('parts1'),
      await texture('parts2'),
    ],
  };
  const operation = await api.call<{ id: string; state: string }>('POST', '/api/models', {
    name: DOCS_MODEL.name,
    studentDescription: DOCS_MODEL.studentDescription,
    orientation: DOCS_MODEL.orientation,
    files,
  });
  const done = await api.settle(operation, 600_000);
  const id = done.resource?.id;
  if (!id) throw new Error(`create model ${DOCS_MODEL.name}: no model id`);
  log(`model ${DOCS_MODEL.name} ${id} created`);
  return { id, reused: false };
}

/**
 * Replaces the CSV of DOCS_PLANNED_AREA's texture by the asset folder's own (every other file stays, MOD-022), so the
 * model ends exactly as the folder describes it and the body chapter's link to the planned area breaks (CH-039). Runs
 * only while the model still has that area.
 */
async function fixPlannedArea(api: SeedApi, modelId: string, assets: DocsAssets, log: Log): Promise<boolean> {
  const detail = await api.call<ModelDetail & { name: string }>('GET', `/api/models/${modelId}`);
  const key = DOCS_PLANNED_AREA.texture;
  const texture = (detail.otherTextures ?? []).find((t) => textureKeyOf(t.name) === key);
  if (!texture?.areas?.some((a) => a.name === DOCS_PLANNED_AREA.name)) return false;
  if (!detail.model) throw new Error(`model ${modelId}: no file tree`);
  const csv = await api.upload(assets.parts[key].csv);
  const keep = (node: ModelFileNode): Record<string, unknown> => {
    const isPlannedTexture = node.senseType === 'OTHER_TEXTURE' && textureKeyOf(node.name) === key;
    return {
      uploadId: node.id,
      fileSenseType: node.senseType,
      ...(node.name ? { name: node.name } : {}),
      relatedFiles: isPlannedTexture
        ? [{ uploadId: csv, fileSenseType: 'CSV_FILE' }]
        : (node.relatedFiles ?? []).map(keep),
    };
  };
  // A PUT replaces the texts too (absent = null): they are sent as they are.
  const operation = await api.call<{ id: string; state: string }>('PUT', `/api/models/${modelId}`, {
    name: detail.name,
    description: detail.description ?? null,
    studentDescription: detail.studentDescription ?? null,
    version: detail.version,
    files: keep(detail.model),
  });
  await api.settle(operation, 600_000);
  log(
    `model ${modelId}: areas CSV of "${DOCS_TEXTURES[key]}" replaced by the asset folder's (${DOCS_PLANNED_AREA.name} gone)`,
  );
  return true;
}

/**
 * The description for students as the dataset has it: a texts-only update that repairs a model an earlier seed's file
 * update left without it. Runs before the class's learning records: every model write starts a new model version,
 * and the heatmap counts only the current one.
 */
async function ensureStudentDescription(api: SeedApi, modelId: string, log: Log): Promise<void> {
  const detail = await api.call<ModelDetail & { name: string }>('GET', `/api/models/${modelId}`);
  if (detail.studentDescription === DOCS_MODEL.studentDescription) return;
  await api.call('PUT', `/api/models/${modelId}`, {
    name: detail.name,
    description: detail.description ?? null,
    studentDescription: DOCS_MODEL.studentDescription,
    version: detail.version,
  });
  log(`model ${modelId}: description for students set`);
}

/** The id (`sub`) of a known user, found as a teacher finds students or co-owners. */
async function userSub(api: SeedApi, login: string, kind: 'students' | 'teachers'): Promise<string> {
  const found = await api.call<{ id: string; login?: string | null }[]>(
    'GET',
    `/api/users/${kind}?q=${encodeURIComponent(login)}`,
  );
  const hit = found.find((u) => u.login === login);
  if (!hit) throw new Error(`${login}: not found among ${kind} (has the persona signed in once?)`);
  return hit.id;
}

async function seedGroup(api: SeedApi, log: Log): Promise<string> {
  let id = await api.findByName('/api/groups', DOCS_GROUP.name);
  if (!id)
    id = (
      await api.call<{ id: string }>('POST', '/api/groups', {
        name: DOCS_GROUP.name,
        description: DOCS_GROUP.description,
      })
    ).id;
  const detail = await api.call<{ memberIds?: string[] }>('GET', `/api/groups/${id}`);
  const missing: string[] = [];
  for (const login of DOCS_GROUP.members) {
    const sub = await userSub(api, login, 'students');
    if (!(detail.memberIds ?? []).includes(sub)) missing.push(sub);
  }
  if (missing.length > 0) await api.call('POST', `/api/groups/${id}/members`, { userIds: missing });
  log(`group ${DOCS_GROUP.name} ${id}, ${missing.length} member(s) added`);
  return id;
}

interface Grant {
  id: string;
  target: { type: string; groupId?: string };
}

/** After publishing for "all signed-in users" (publishIfDraft), the chapter's own grant is the one to the group. */
async function grantOnlyToGroup(api: SeedApi, chapterId: string, groupId: string): Promise<void> {
  const grants = await api.call<(Grant & { origin?: { type: string } })[]>(
    'GET',
    `/api/chapters/${chapterId}/access-grants`,
  );
  // Grants inherited from the course stay: they are changed in the course (GRANT_INHERITED).
  const direct = grants.filter((g) => g.origin?.type !== 'course');
  const isOurs = (g: Grant) => g.target.type === 'group' && g.target.groupId === groupId;
  for (const g of direct.filter((g) => !isOurs(g)))
    await api.call('DELETE', `/api/chapters/${chapterId}/access-grants/${g.id}`, undefined, [200, 204]);
  if (!direct.some(isOurs))
    await api.call(
      'POST',
      `/api/chapters/${chapterId}/access-grants`,
      { target: { type: 'group', groupId } },
      [200, 201],
    );
}

/** The chapter's input without its `laterBlocks` (the first save of a chapter with a history). */
function earlierDraft(input: Record<string, unknown>, later: readonly string[] | undefined): Record<string, unknown> {
  if (!later) return input;
  const content = input['content'] as { blocks: { id: string }[] };
  return { ...input, content: { ...content, blocks: content.blocks.filter((b) => !later.includes(b.id)) } };
}

async function seedChapters(
  api: SeedApi,
  model: DocsModelRef,
  groupId: string,
  log: Log,
): Promise<Record<DocsChapterKey, string>> {
  const ids = {} as Record<DocsChapterKey, string>;
  for (const chapter of DOCS_CHAPTERS) {
    let id = await api.findByName('/api/chapters', chapter.name);
    const reused = id !== null;
    if (!id) {
      const imageId = chapter.withImage ? await api.uploadImage(DOCS_IMAGE.file) : '';
      const planned = chapter.linksPlannedArea
        ? (model.textures[DOCS_PLANNED_AREA.texture].areaIds[DOCS_PLANNED_AREA.name] ?? null)
        : null;
      if (chapter.linksPlannedArea && !planned)
        throw new Error(
          `chapter ${chapter.name}: the model no longer has "${DOCS_PLANNED_AREA.name}" to link; ` +
            'the docs dataset is meant for a fresh stack (docs/runbooks/guide-screenshots.md)',
        );
      const input = chapter.input(model, imageId, planned);
      id = (await api.call<{ id: string }>('POST', '/api/chapters', earlierDraft(input, chapter.laterBlocks))).id;
      if (chapter.laterBlocks) {
        // The second save completes the text; the first stays in the chapter's history.
        const { version } = await api.call<{ version: number }>('GET', `/api/chapters/${id}`);
        await api.call('PUT', `/api/chapters/${id}`, { ...input, version });
      }
    }
    if (chapter.state === 'published') {
      await publishIfDraft(api, 'chapters', id);
      await grantOnlyToGroup(api, id, groupId);
    }
    ids[chapter.key] = id;
    log(`chapter ${chapter.name} ${id} ${reused ? 'reused' : 'created'} (${chapter.state})`);
  }
  return ids;
}

interface Course {
  id: string;
  name: string;
  description?: string | null;
  state: string;
  version: number;
  ownerIds: string[];
  chapters?: { chapterId: string }[];
}

async function seedCourse(
  api: SeedApi,
  chapters: Record<DocsChapterKey, string>,
  groupId: string,
  log: Log,
): Promise<string> {
  const chapterIds = DOCS_CHAPTERS.map((c) => chapters[c.key]);
  const found = await findCourse(api, DOCS_COURSE.name);
  const id =
    found ??
    (
      await api.call<{ id: string }>('POST', '/api/courses', {
        name: DOCS_COURSE.name,
        description: DOCS_COURSE.description,
        chapterIds,
      })
    ).id;
  const course = await api.call<Course>('GET', `/api/courses/${id}`);
  const coOwner = await userSub(api, DOCS_ROLES.coTeacher, 'teachers');
  if (course.state !== 'published' || !course.ownerIds.includes(coOwner))
    await api.call<Course>('PUT', `/api/courses/${id}`, {
      name: course.name,
      description: course.description ?? DOCS_COURSE.description,
      state: 'published',
      chapterIds,
      ownerIds: [...new Set([...course.ownerIds, coOwner])],
      version: course.version,
    });
  const grants = await api.call<Grant[]>('GET', `/api/courses/${id}/access-grants`);
  if (!grants.some((g) => g.target.type === 'group' && g.target.groupId === groupId))
    await api.call('POST', `/api/courses/${id}/access-grants`, { target: { type: 'group', groupId } }, [200, 201]);
  log(`course ${DOCS_COURSE.name} ${id} ${found ? 'reused' : 'created'}`);
  return id;
}

async function findCourse(api: SeedApi, name: string): Promise<string | null> {
  const page = await api.call<{ elements: { id: string; name: string }[] }>(
    'GET',
    `/api/courses?name=${encodeURIComponent(name)}&size=100`,
  );
  return page.elements.find((c) => c.name === name)?.id ?? null;
}

async function seedQuizzes(
  api: SeedApi,
  model: DocsModelRef,
  chapters: Record<DocsChapterKey, string>,
  log: Log,
): Promise<Record<DocsQuizKey, string>> {
  const ids = {} as Record<DocsQuizKey, string>;
  for (const quiz of DOCS_QUIZZES) {
    let id = await api.findByName('/api/quizzes', quiz.name);
    const reused = id !== null;
    if (!id)
      id = (await api.call<{ id: string }>('POST', '/api/quizzes', quiz.input(model, chapters[quiz.chapter]))).id;
    await publishIfDraft(api, 'quizzes', id);
    ids[quiz.key] = id;
    log(`quiz ${quiz.name} ${id} ${reused ? 'reused' : 'created'}`);
  }
  return ids;
}

// ---- The class ------------------------------------------------------------------------------------------------------

interface AttemptQuestion {
  questionId: string;
  type: string;
  questionText: string;
  options?: { itemId: string; text: string }[];
  leftItems?: { itemId: string; text: string }[];
  rightItems?: { itemId: string; text: string }[];
  items?: { itemId: string; text: string }[];
  letters?: { letter: string; color: string }[];
}

/** A plausible wrong open answer per quiz (each quiz has one open question). */
export const WRONG_OPEN: Readonly<Record<DocsQuizKey, string>> = { practice: 'caput femoris', test: 'linea pectinea' };

type InputQuestion = {
  type: string;
  questionText: string;
  options?: { itemId: string; text: string }[];
  leftItems?: { itemId: string; text: string }[];
  rightItems?: { itemId: string; text: string }[];
  items?: { itemId: string; text: string }[];
  key: Record<string, unknown>;
};

/**
 * The answer a student gives to one question of the attempt: right or a plausible mistake. The server minted its own
 * item ids (QZ-037), so items are matched by text with the quiz input; a texture question answers by the colour of
 * the right (or the neighbouring wrong) area.
 */
export function answerFor(
  quiz: DocsQuizKey,
  input: InputQuestion,
  q: AttemptQuestion,
  right: boolean,
  colors: AreaColors,
): Record<string, unknown> {
  const textOf = (items: { itemId: string; text: string }[] | undefined, id: string) =>
    items?.find((i) => i.itemId === id)?.text;
  const idOf = (items: { itemId: string; text: string }[] | undefined, text: string | undefined) => {
    const id = items?.find((i) => i.text === text)?.itemId;
    if (!id) throw new Error(`docs seed: "${q.questionText}" has no item "${text}"`);
    return id;
  };
  switch (input.type) {
    case 'SINGLE_CHOICE': {
      const correct = textOf(input.options, input.key['correctItemId'] as string);
      const wrong = input.options!.find((o) => o.text !== correct)!.text;
      return { type: 'SINGLE_CHOICE', itemId: idOf(q.options, right ? correct : wrong) };
    }
    case 'MULTIPLE_CHOICE': {
      const correct = (input.key['correctItemIds'] as string[]).map((id) => textOf(input.options, id)!);
      const wrong = [correct[0]!, input.options!.find((o) => !correct.includes(o.text))!.text];
      return { type: 'MULTIPLE_CHOICE', itemIds: (right ? correct : wrong).map((t) => idOf(q.options, t)) };
    }
    case 'OPEN_TEXT':
      return { type: 'OPEN_TEXT', text: right ? (input.key['acceptableAnswers'] as string[])[0] : WRONG_OPEN[quiz] };
    case 'MATCHING': {
      const pairs = Object.entries(input.key['correctMatches'] as Record<string, string>).map(
        ([l, r]) => [textOf(input.leftItems, l)!, textOf(input.rightItems, r)!] as const,
      );
      // The usual mistake: the first two swapped.
      const given = right ? pairs : pairs.map(([l], i) => [l, pairs[i < 2 ? 1 - i : i]![1]] as const);
      return {
        type: 'MATCHING',
        matches: Object.fromEntries(given.map(([l, r]) => [idOf(q.leftItems, l), idOf(q.rightItems, r)])),
      };
    }
    case 'ORDERING': {
      const order = (input.key['correctOrder'] as string[]).map((id) => textOf(input.items, id)!);
      if (!right) [order[1], order[2]] = [order[2]!, order[1]!];
      return { type: 'ORDERING', order: order.map((t) => idOf(q.items, t)) };
    }
    case 'TEXTURE_CLICK': {
      const area = right ? DOCS_TEXTURE_QUESTIONS[quiz].right : DOCS_TEXTURE_QUESTIONS[quiz].wrong;
      const color = colors.parts1[area];
      const letter = q.letters?.find((l) => l.color.toLowerCase() === color)?.letter;
      if (!letter) throw new Error(`docs seed: no letter for "${area}" in "${q.questionText}"`);
      return { type: 'TEXTURE_CLICK', letter };
    }
    default:
      throw new Error(`docs seed: question type ${input.type}`);
  }
}

async function takeQuiz(
  student: SeedApi,
  quiz: DocsQuiz,
  quizId: string,
  model: DocsModelRef,
  chapterId: string,
  pattern: readonly boolean[],
  colors: AreaColors,
): Promise<void> {
  const inputs = (quiz.input(model, chapterId) as { questions: InputQuestion[] }).questions;
  if (pattern.length !== inputs.length)
    throw new Error(`docs seed: ${quiz.key} has ${inputs.length} questions, the plan ${pattern.length}`);
  const attempt = await student.call<{ attemptId: string; questions: AttemptQuestion[] }>('POST', '/api/attempts', {
    quizId,
  });
  const answers = attempt.questions.map((q) => {
    const i = inputs.findIndex((input) => input.questionText === q.questionText);
    if (i < 0) throw new Error(`docs seed: unknown question "${q.questionText}"`);
    return { questionId: q.questionId, answer: answerFor(quiz.key, inputs[i]!, q, pattern[i]!, colors) };
  });
  await student.call('POST', `/api/attempts/${attempt.attemptId}/submit`, { answers }, [200, 201, 202]);
}

/** One student's part (see DocsStudentPlan); skipped when the student already has a practice result. */
async function replay(
  student: SeedApi,
  plan: DocsStudentPlan,
  ctx: {
    model: DocsModelRef;
    colors: AreaColors;
    chapters: Record<DocsChapterKey, string>;
    quizzes: Record<DocsQuizKey, string>;
    release: string;
    uv: (area: string) => readonly [number, number];
  },
): Promise<boolean> {
  const done = await student.call<{ total: number }>('GET', `/api/results?quizId=${ctx.quizzes.practice}&size=1`);
  if (done.total > 0) return false;
  const events: Record<string, unknown>[] = [];
  for (const chapter of DOCS_CHAPTERS) {
    const count = plan.read[chapter.key];
    if (count === undefined) continue;
    const chapterId = ctx.chapters[chapter.key];
    const progress = (subchapterId: string, read: boolean) =>
      student.call('PUT', `/api/chapters/${chapterId}/reading-progress`, { subchapterId, read }, [200, 204]);
    // Opening the chapter (AN-010), then each subchapter read to its end (AN-011) with its reading time (T2).
    if (count === 0) await progress(chapter.subchapters[0]!, false);
    for (const [i, subchapterId] of chapter.subchapters.slice(0, count).entries()) {
      await progress(subchapterId, true);
      events.push({ kind: 'subchapter-dwell', chapterId, subchapterId, durationMs: 95_000 + i * 40_000 });
    }
  }
  events.push({ kind: 'model-view', modelId: ctx.model.id, durationMs: 150_000, rot: 14, zoom: 5, tex: 2 });
  for (const pick of DOCS_PICKS.filter((p) => p.students.includes(plan.login)))
    events.push({
      kind: 'area-select',
      modelId: ctx.model.id,
      textureId: ctx.model.textures.parts1.id,
      uv: ctx.uv(pick.area),
      context: 'model',
    });
  for (let i = 0; i < events.length; i += 20)
    await student.call(
      'POST',
      '/api/learning-events',
      { release: ctx.release, events: events.slice(i, i + 20) },
      [202],
    );
  for (const quiz of DOCS_QUIZZES) {
    const pattern = plan[quiz.key];
    if (pattern)
      await takeQuiz(student, quiz, ctx.quizzes[quiz.key], ctx.model, ctx.chapters[quiz.chapter], pattern, ctx.colors);
  }
  return true;
}

/** Days back for the n-th student: spread over DOCS_BACKDATE_DAYS so the records do not all share one day. */
export const backdateDays = (n: number) =>
  DOCS_BACKDATE_DAYS.min + (n % (DOCS_BACKDATE_DAYS.max - DOCS_BACKDATE_DAYS.min + 1));

async function waitForResults(api: SeedApi, quizId: string, expected: number, timeoutMs = 120_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const page = await api.call<{ total: number }>('GET', `/api/results?quizId=${quizId}&size=1`);
    if (page.total >= expected) return;
    if (Date.now() > until) throw new Error(`docs seed: ${page.total}/${expected} results of quiz ${quizId} in time`);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

export interface DocsSeedDeps {
  signIn: SignIn;
  assets: DocsAssets;
  areaUv: AreaUv;
  backdate: Backdate;
  /** The deployed release (`/release.json`); learning events of another release are refused. */
  release: string;
  log?: Log;
  /** Pause before the backdating, so the outbox has delivered the T1 records (the e2e seeds wait the same way). */
  settleMs?: number;
}

/** Seeds the whole docs dataset in order; throws on the first failure. */
export async function seedDocs(deps: DocsSeedDeps): Promise<DocsSeedResult> {
  const log = deps.log ?? console.info;
  const missing = missingAreaNames(deps.assets);
  if (missing.length > 0)
    throw new Error(
      `the CSVs in ${DOCS_ASSETS_ENV} lack areas the chapters, quizzes or picks of the docs dataset use: ` +
        `${missing.join(', ')}`,
    );
  // Every persona signs in once, so the API knows them (students to add to the group, the co-owner, R61).
  const apis = new Map<string, SeedApi>();
  for (const p of DOCS_PERSONAS) {
    const api = await deps.signIn(p.login);
    await api.call('GET', '/api/chapters?size=1');
    apis.set(p.login, api);
  }
  const teacher = apis.get(DOCS_ROLES.teacher)!;

  const { id: modelId } = await seedModel(teacher, deps.assets, log);
  await publishIfDraft(teacher, 'models', modelId);
  const first = modelRef(modelId, await teacher.call<ModelDetail>('GET', `/api/models/${modelId}`));
  const groupId = await seedGroup(teacher, log);
  const chapters = await seedChapters(teacher, first.ref, groupId, log);
  await fixPlannedArea(teacher, modelId, deps.assets, log);
  await ensureStudentDescription(teacher, modelId, log);
  // After the fix the areas have the same ids (matched by colour, R88); the ref is read again for the quizzes.
  const { ref: model, colors } = modelRef(modelId, await teacher.call<ModelDetail>('GET', `/api/models/${modelId}`));
  const courseId = await seedCourse(teacher, chapters, groupId, log);
  const quizzes = await seedQuizzes(teacher, model, chapters, log);

  const uvs = new Map<string, readonly [number, number]>();
  const uv = (area: string) => {
    if (!uvs.has(area)) uvs.set(area, deps.areaUv(deps.assets.parts.parts1.texture, colors.parts1[area]!));
    return uvs.get(area)!;
  };
  let replayed = 0;
  for (const plan of DOCS_CLASS) {
    if (await replay(apis.get(plan.login)!, plan, { model, colors, chapters, quizzes, release: deps.release, uv }))
      replayed++;
  }
  log(`class: ${replayed} of ${DOCS_CLASS.length} students replayed`);
  await waitForResults(teacher, quizzes.practice, DOCS_CLASS.filter((p) => p.practice).length);
  await waitForResults(teacher, quizzes.test, DOCS_CLASS.filter((p) => p.test).length);
  // Always, not only after a replay: a run that replayed the class and then failed leaves records of today, and the
  // next run (which replays nobody) must still move them. Only records stored in the last day move, so it is idempotent.
  if (replayed > 0) await new Promise((resolve) => setTimeout(resolve, deps.settleMs ?? 5_000));
  const backdated = await deps.backdate(
    DOCS_CLASS.map((p, n) => ({ token: apis.get(p.login)!.token, days: backdateDays(n) })),
  );
  log(`learning records moved ${DOCS_BACKDATE_DAYS.min}–${DOCS_BACKDATE_DAYS.max} days back: ${backdated}`);
  return { modelId, groupId, chapters, courseId, quizzes, replayed, backdated };
}

// ---- Run-time helpers (the real stack) ------------------------------------------------------------------------------

/**
 * The most interior cell of the largest connected patch of `inArea` on a `width` × `height` grid (4-neighbourhood):
 * the cell farthest from the patch's edge (chessboard distance), ties broken by the patch's centroid. An area painted
 * as several UV islands gets its point inside the biggest island, never on a border between them.
 */
export function interiorPoint(
  width: number,
  height: number,
  inArea: (x: number, y: number) => boolean,
): [number, number] {
  const n = width * height;
  const mask = new Uint8Array(n);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (inArea(x, y)) mask[y * width + x] = 1;
  // Largest component.
  const label = new Int32Array(n);
  let best = 0;
  let bestSize = 0;
  let next = 0;
  const stack: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!mask[i] || label[i]) continue;
    next++;
    let size = 0;
    label[i] = next;
    stack.push(i);
    while (stack.length > 0) {
      const c = stack.pop()!;
      size++;
      const x = c % width;
      for (const d of [x > 0 ? c - 1 : -1, x < width - 1 ? c + 1 : -1, c - width, c + width])
        if (d >= 0 && d < n && mask[d] && !label[d]) {
          label[d] = next;
          stack.push(d);
        }
    }
    if (size > bestSize) [best, bestSize] = [next, size];
  }
  if (bestSize === 0) throw new Error('no cell of the area');
  // Chessboard distance to the nearest cell outside the patch (the grid's border counts as outside).
  const dist = new Int32Array(n);
  for (let i = 0; i < n; i++) dist[i] = label[i] === best ? n : 0;
  const get = (x: number, y: number) => (x < 0 || y < 0 || x >= width || y >= height ? 0 : dist[y * width + x]!);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (dist[i])
        dist[i] = Math.min(
          dist[i]!,
          get(x - 1, y) + 1,
          get(x, y - 1) + 1,
          get(x - 1, y - 1) + 1,
          get(x + 1, y - 1) + 1,
        );
    }
  for (let y = height - 1; y >= 0; y--)
    for (let x = width - 1; x >= 0; x--) {
      const i = y * width + x;
      if (dist[i])
        dist[i] = Math.min(
          dist[i]!,
          get(x + 1, y) + 1,
          get(x, y + 1) + 1,
          get(x + 1, y + 1) + 1,
          get(x - 1, y + 1) + 1,
        );
    }
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i++)
    if (label[i] === best) {
      cx += i % width;
      cy += Math.floor(i / width);
    }
  cx /= bestSize;
  cy /= bestSize;
  let pick = -1;
  for (let i = 0; i < n; i++) {
    if (label[i] !== best) continue;
    if (pick < 0 || dist[i]! > dist[pick]!) pick = i;
    else if (dist[i] === dist[pick]) {
      const d = ((i % width) - cx) ** 2 + (Math.floor(i / width) - cy) ** 2;
      const e = ((pick % width) - cx) ** 2 + (Math.floor(pick / width) - cy) ** 2;
      if (d < e) pick = i;
    }
  }
  return [pick % width, Math.floor(pick / width)];
}

/**
 * A point well inside the area of `color` on the mask: decodes the JPEG (jpeg-js, a dev dependency of the e2e package,
 * so the staging seed still runs on Node built-ins only) and takes `interiorPoint` of the area on a grid of every
 * second pixel.
 */
export const jpegAreaUv: AreaUv = (texture, color) => {
  const require = createRequire(path.resolve(import.meta.dirname, '../../e2e/package.json'));
  const jpeg = require('jpeg-js') as {
    decode: (b: Buffer, o: object) => { width: number; height: number; data: Uint8Array };
  };
  const img = jpeg.decode(texture.bytes, { maxMemoryUsageInMB: 2048, formatAsRGBA: true });
  const target = Number.parseInt(color.slice(1), 16);
  const [r, g, b] = [target >> 16, (target >> 8) & 255, target & 255];
  const at = (x: number, y: number) => {
    const p = (y * img.width + x) * 4;
    return Math.max(Math.abs(img.data[p]! - r), Math.abs(img.data[p + 1]! - g), Math.abs(img.data[p + 2]! - b)) <= 8;
  };
  const step = 2;
  const w = Math.floor(img.width / step);
  const h = Math.floor(img.height / step);
  let point: [number, number];
  try {
    point = interiorPoint(w, h, (x, y) => at(x * step, y * step));
  } catch {
    throw new Error(`docs seed: no area ${color} in ${texture.name}`);
  }
  const [x, y] = [point[0] * step, point[1] * step];
  return [(x + 0.5) / img.width, 1 - (y + 0.5) / img.height];
};

/** The e2e heatmap's mechanism (e2e/lib/stack-db.ts): the slot is COMPOSE_PROJECT_NAME / STATE_DIR, as for stack.sh. */
export const stackBackdate: Backdate = async (learners) => {
  const db = await import('../../e2e/lib/stack-db.ts');
  return db.backdateLearners(learners.map((l) => ({ pseudonym: db.pseudonymOf(db.subjectOf(l.token)), days: l.days })));
};
