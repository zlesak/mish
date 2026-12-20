// The docs dataset (#488): its content is realistic and consistent (personas, quizzes the server would publish, chapter
// links only to areas the model has, a class plan above the analytics thresholds), the femur is only read from
// MISH_DOCS_ASSETS, and the seed against a fake API builds everything once (a second run creates nothing).
// No file of the femur is used here: the asset folder is replaced by synthetic CSVs with the dataset's area names.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkChapter } from '../../packages/content/src/index.ts';
import { checkQuizForPublish, maxScore, parseQuiz, type QuizInput } from '../../packages/quiz-core/src/index.ts';
import type { SeedApi } from './api.ts';
import {
  csvOf,
  DOCS_ASSET_FILES,
  DOCS_ASSETS_ENV,
  DOCS_CHAPTERS,
  DOCS_CLASS,
  DOCS_COURSE,
  DOCS_GROUP,
  DOCS_IMAGE,
  DOCS_MODEL,
  DOCS_PERSONAS,
  DOCS_PICKS,
  DOCS_PLANNED_AREA,
  DOCS_QUIZZES,
  DOCS_ROLES,
  DOCS_TEXTURE_QUESTIONS,
  DOCS_TEXTURES,
  loadDocsAssets,
  parseCsvAreas,
  referencedAreaNames,
  type DocsAssets,
  type DocsModelRef,
  type DocsQuiz,
  type PartsKey,
} from './docs-data.ts';
import { personaImport } from './docs-personas.ts';
import { backdateDays, interiorPoint, jpegAreaUv, seedDocs, type DocsSeedDeps } from './docs-seed.ts';

/** The names the dataset links, plus one it does not: synthetic CSVs never list only what the dataset needs. */
const NAMES: Record<PartsKey, string[]> = (() => {
  const used = referencedAreaNames();
  return { parts1: [...used.parts1, 'area synthetica'], parts2: [...used.parts2, 'area synthetica'] };
})();

/** Synthetic stand-ins of the femur CSVs: the names above with made-up distinct colours. */
const fakeAreas = (key: PartsKey) =>
  NAMES[key].map((name, i) => ({
    color: `#${((key === 'parts1' ? 0x102030 : 0x804020) + i * 0x0a0b0c).toString(16).padStart(6, '0')}`,
    name,
  }));

function fakeAssets(): DocsAssets {
  const file = (name: string, text = name) => ({ name, type: 'application/octet-stream', bytes: Buffer.from(text) });
  const parts = {} as DocsAssets['parts'];
  for (const p of DOCS_ASSET_FILES.parts) {
    const areas = fakeAreas(p.key);
    parts[p.key] = { texture: file(p.texture), csv: file(p.csv, csvOf(areas)), areas };
  }
  return { obj: file(DOCS_ASSET_FILES.obj), mainTexture: file(DOCS_ASSET_FILES.mainTexture), parts };
}

const modelRef = (): DocsModelRef => ({
  id: 'm1',
  textures: {
    parts1: { id: 't1', areaIds: Object.fromEntries(NAMES.parts1.map((n, i) => [n, `a1-${i}`])) },
    parts2: { id: 't2', areaIds: Object.fromEntries(NAMES.parts2.map((n, i) => [n, `a2-${i}`])) },
  },
});

const allText = () =>
  JSON.stringify([
    DOCS_PERSONAS,
    DOCS_GROUP,
    DOCS_MODEL,
    DOCS_COURSE,
    DOCS_TEXTURES,
    DOCS_IMAGE.alt,
    DOCS_CHAPTERS.map((c) => c.input(modelRef(), 'img', 'planned')),
    DOCS_QUIZZES.map((q) => q.input(modelRef(), 'ch')),
  ]);

describe('docs dataset content', () => {
  it('personas: lower-case logins, two teachers, an admin, at least 8 students in the group and one outside', () => {
    const logins = DOCS_PERSONAS.map((p) => p.login);
    expect(new Set(logins).size).toBe(logins.length);
    expect(logins.every((l) => /^[a-z]+$/.test(l))).toBe(true);
    expect(DOCS_PERSONAS.filter((p) => p.role === 'teacher').map((p) => p.login)).toEqual(['horakova', 'svoboda']);
    expect(DOCS_PERSONAS.filter((p) => p.role === 'admin').map((p) => p.login)).toEqual(['kral']);
    expect(DOCS_GROUP.members.length).toBeGreaterThanOrEqual(8);
    expect(DOCS_GROUP.members).toContain(DOCS_ROLES.student);
    expect(DOCS_GROUP.members).not.toContain(DOCS_ROLES.outsider);
    expect(DOCS_GROUP.members.every((l) => DOCS_PERSONAS.find((p) => p.login === l)?.role === 'student')).toBe(true);
  });

  it('reads as real content: no sample or test markers anywhere', () => {
    expect(allText()).not.toMatch(/ukázk|\(e2e\)|\btest data\b|seed/i);
  });

  it('persona import: teachers and the admin in their realm groups, the password only from the argument', () => {
    const doc = personaImport('docs-secret-123');
    expect(doc.users).toHaveLength(DOCS_PERSONAS.length);
    const groupsOf = (login: string) => doc.users.find((u) => u.username === login)!.groups;
    expect(groupsOf('horakova')).toEqual(['/MISH-ucitele']);
    expect(groupsOf('kral')).toEqual(['/MISH-spravci']);
    expect(groupsOf('novakova')).toEqual([]);
    expect(doc.users.every((u) => u.credentials[0]!.value === 'docs-secret-123')).toBe(true);
    expect(() => personaImport('short')).toThrow(/at least 8/);
  });

  it('three chapters (two published, one draft) whose links point only at areas the model has', () => {
    expect(DOCS_CHAPTERS.map((c) => c.state)).toEqual(['published', 'published', 'draft']);
    const ref = modelRef();
    const areas = {
      [ref.id]: { t1: Object.values(ref.textures.parts1.areaIds), t2: Object.values(ref.textures.parts2.areaIds) },
    };
    for (const chapter of DOCS_CHAPTERS) {
      const input = chapter.input(ref, 'img-1', null) as { content: Parameters<typeof checkChapter>[0] };
      const errors = checkChapter(input.content, { title: chapter.name, areas }).filter((f) => f.severity === 'error');
      expect(errors, chapter.name).toEqual([]);
      expect(input.content.blocks.filter((b) => b.type === 'header').map((b) => b.id)).toEqual(chapter.subchapters);
    }
    // The body chapter links the planned area while the model has it; without it the text stays and the link goes.
    const withPlanned = JSON.stringify(DOCS_CHAPTERS[1]!.input(ref, '', 'planned-id'));
    expect(withPlanned).toContain('data-area-id=\\"planned-id\\"');
    expect(JSON.stringify(DOCS_CHAPTERS[1]!.input(ref, '', null))).not.toContain('planned-id');
    // The picture is an uploaded file with a text for a screen reader.
    const first = DOCS_CHAPTERS[0]!.input(ref, 'img-1', null) as {
      content: { blocks: { type: string; data: { alt?: string; file?: unknown } }[] };
    };
    expect(first.content.blocks.filter((b) => b.type === 'image').map((b) => [b.data.file, b.data.alt])).toEqual([
      [{ imageId: 'img-1' }, DOCS_IMAGE.alt],
    ]);
  });

  it('the area names come from what the chapters, quizzes and picks reference, not from a copy of the CSVs', () => {
    const used = referencedAreaNames();
    expect(used.parts1).toEqual(expect.arrayContaining(DOCS_PICKS.map((p) => p.area)));
    expect(used.parts1).toEqual(
      expect.arrayContaining(Object.values(DOCS_TEXTURE_QUESTIONS).flatMap((q) => [q.right, q.wrong])),
    );
    expect(used.parts2.length).toBeGreaterThan(0);
    // Every name a chapter links is recorded: the chapters build against a model with exactly these names.
    const exact: DocsModelRef = {
      id: 'm',
      textures: {
        parts1: { id: 't1', areaIds: Object.fromEntries(used.parts1.map((n) => [n, n])) },
        parts2: { id: 't2', areaIds: Object.fromEntries(used.parts2.map((n) => [n, n])) },
      },
    };
    for (const c of DOCS_CHAPTERS) expect(() => c.input(exact, 'img', 'planned')).not.toThrow();
    for (const q of DOCS_QUIZZES) expect(() => q.input(exact, 'ch')).not.toThrow();
  });

  it('a heatmap pick and a quiz each add the areas only they name', () => {
    // An extra pick and an extra quiz, each naming an area nothing else uses; the arrays are put back afterwards.
    const picks = DOCS_PICKS as { area: string; students: readonly string[] }[];
    const quizzes = DOCS_QUIZZES as DocsQuiz[];
    picks.push({ area: 'area picked only', students: [] });
    quizzes.push({
      key: 'practice',
      name: 'synthetic',
      chapter: 'proximal',
      input: (m) => ({ questions: [{ areaId: m.textures.parts2.areaIds['area quizzed only'] }] }),
    });
    try {
      const used = referencedAreaNames();
      expect(used.parts1).toContain('area picked only');
      expect(used.parts2).toContain('area quizzed only');
    } finally {
      picks.pop();
      quizzes.pop();
    }
    expect(referencedAreaNames().parts1).not.toContain('area picked only');
  });

  it('the planned area is not one of the real ones and its colour cannot be confused with them', () => {
    expect(referencedAreaNames()[DOCS_PLANNED_AREA.texture]).not.toContain(DOCS_PLANNED_AREA.name);
  });

  it('quizzes: valid and publishable; the practice one has all six types and shows answers, the test 1 attempt and hides them', () => {
    const ref = modelRef();
    const models = new Map([
      [
        ref.id,
        {
          published: true,
          areas: Object.fromEntries(
            (['parts1', 'parts2'] as const).map((k) => [
              ref.textures[k].id,
              Object.entries(ref.textures[k].areaIds).map(([name, areaId]) => ({ areaId, name, color: '#000000' })),
            ]),
          ),
        },
      ],
    ]);
    let n = 0;
    const inputs = DOCS_QUIZZES.map((q) => q.input(ref, 'ch') as unknown as QuizInput);
    for (const input of inputs) {
      const parsed = parseQuiz(input, { makeId: () => `id${n++}` });
      expect(parsed).toMatchObject({ ok: true });
      if (parsed.ok) expect(checkQuizForPublish(parsed.quiz, { models, chapterExists: true })).toEqual([]);
    }
    const [practice, test] = inputs as [QuizInput, QuizInput];
    expect(new Set(practice.questions.map((q) => (q as { type: string }).type)).size).toBe(6);
    expect([practice.showCorrectAnswers, practice.maxAttempts]).toEqual([true, null]);
    expect([test.showCorrectAnswers, test.maxAttempts, test.timeLimit]).toEqual([false, 1, 15]);
  });

  it('the class: above every analytics threshold, Tereza part-way through, scores spread', () => {
    const readers = DOCS_CLASS.filter((p) => p.read.proximal === 3);
    expect(readers.length).toBeGreaterThanOrEqual(5); // study and result, AN-029
    expect(DOCS_CLASS.length - readers.length).toBeGreaterThanOrEqual(5);
    expect(DOCS_CLASS.filter((p) => p.practice).length).toBeGreaterThanOrEqual(10); // question quality, AN-020
    expect(DOCS_CLASS.map((p) => p.login).every((l) => DOCS_GROUP.members.includes(l))).toBe(true);
    for (const plan of DOCS_CLASS)
      for (const quiz of DOCS_QUIZZES) {
        const pattern = plan[quiz.key];
        if (pattern)
          expect(pattern.length, `${plan.login} ${quiz.key}`).toBe(
            (quiz.input(modelRef(), 'c') as { questions: unknown[] }).questions.length,
          );
      }
    const tereza = DOCS_CLASS.find((p) => p.login === DOCS_ROLES.student)!;
    expect(tereza.read).toEqual({ proximal: 3, body: 1 });
    expect([Boolean(tereza.practice), Boolean(tereza.test)]).toEqual([true, false]);
    // Percentages of the practice quiz spread from under 30 % to 100 %.
    const input = DOCS_QUIZZES[0]!.input(modelRef(), 'c') as { questions: { points: number }[] };
    const max = maxScore(input as unknown as QuizInput);
    const scores = DOCS_CLASS.map(
      (p) => p.practice!.reduce((s, ok, i) => s + (ok ? input.questions[i]!.points : 0), 0) / max,
    );
    expect(Math.min(...scores)).toBeLessThan(0.3);
    expect(Math.max(...scores)).toBe(1);
    // Heatmap: at least three cells of ≥ 5 students (AN-067), one below the threshold; picks only by the class.
    expect(DOCS_PICKS.filter((p) => new Set(p.students).size >= 5).length).toBeGreaterThanOrEqual(3);
    expect(DOCS_PICKS.some((p) => p.students.length < 5)).toBe(true);
    expect(DOCS_PICKS.flatMap((p) => p.students).every((l) => DOCS_CLASS.some((c) => c.login === l))).toBe(true);
    expect(DOCS_CLASS.map((_, i) => backdateDays(i)).every((d) => d >= 2 && d <= 9)).toBe(true);
  });
});

describe('the femur assets (MISH_DOCS_ASSETS)', () => {
  const saved = process.env[DOCS_ASSETS_ENV];
  const dirs: string[] = [];
  afterEach(() => {
    if (saved === undefined) delete process.env[DOCS_ASSETS_ENV];
    else process.env[DOCS_ASSETS_ENV] = saved;
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('without the variable the dataset stops with a message that says what to set', () => {
    delete process.env[DOCS_ASSETS_ENV];
    expect(() => loadDocsAssets()).toThrow(/set MISH_DOCS_ASSETS to the folder with femur\.obj/);
  });

  it('a folder without one of the files is named in the error; a complete one is read with its CSV areas', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'docs-assets-'));
    dirs.push(dir);
    writeFileSync(path.join(dir, DOCS_ASSET_FILES.obj), 'v 0 0 0\n');
    expect(() => loadDocsAssets(dir)).toThrow(/has no femur\.1001\.jpg/);
    writeFileSync(path.join(dir, DOCS_ASSET_FILES.mainTexture), 'jpg');
    expect(() => loadDocsAssets(dir)).toThrow(/has no femur\.1001-parts1\.jpg/);
    for (const p of DOCS_ASSET_FILES.parts) {
      writeFileSync(path.join(dir, p.texture), 'jpg');
      writeFileSync(path.join(dir, p.csv), csvOf(fakeAreas(p.key)));
    }
    expect(loadDocsAssets(dir).parts.parts2.areas.map((a) => a.name)).toEqual(NAMES.parts2);
  });

  it('a CSV line that is not "#rrggbb;name" fails loudly', () => {
    expect(parseCsvAreas('#AbCdEf;caput femoris\r\n\n', 'x.csv')).toEqual([
      { color: '#abcdef', name: 'caput femoris' },
    ]);
    expect(() => parseCsvAreas('#abcdef;a;b\n', 'x.csv')).toThrow(/x\.csv: line 1/);
  });
});

/** The fake API keeps the bodies as JSON objects of any shape, as the real one parses them. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the fake reads and writes the API's JSON freely
type Json = Record<string, any>;

/**
 * An in-memory API with the calls the docs seed makes. Uploads keep their bytes, so the model's areas come from the
 * CSV that was uploaded (the planned area included) and the fix's new CSV; attempts are graded against the stored key.
 */
function fakeStack() {
  let next = 0;
  const id = (p: string) => `${p}${next++}`;
  const uploads = new Map<string, Buffer>();
  const store = {
    models: new Map<string, Json>(),
    chapters: new Map<string, Json>(),
    quizzes: new Map<string, Json>(),
    groups: new Map<string, Json>(),
    courses: new Map<string, Json>(),
  };
  const grants = new Map<string, { id: string; target: Record<string, string>; origin: { type: string } }[]>();
  const courseGrants = new Map<string, { id: string; target: Record<string, string> }[]>();
  const results: { quizId: string; login: string; score: number; max: number }[] = [];
  const attempts = new Map<string, { quizId: string; login: string; map: Map<string, string> }>();
  const known = new Set<string>();
  const events: Record<string, unknown>[] = [];
  const progress: [string, string, string, boolean][] = [];
  const counts = { modelPuts: 0, uploads: 0, created: 0 };
  const role = (login: string) => DOCS_PERSONAS.find((p) => p.login === login)!.role;

  const textures = (tree: Json, previous?: Json[]) =>
    (tree['relatedFiles'] as Json[])
      .filter((f) => f['fileSenseType'] === 'OTHER_TEXTURE')
      .map((f) => {
        const old = previous?.find((t) => t['name'] === f['name']);
        const csv = uploads.get(f['relatedFiles'][0]['uploadId'])!.toString('utf8');
        const areas = parseCsvAreas(csv, 'csv').map((a) => ({
          ...a,
          areaId: old?.['areas'].find((o: { color: string }) => o.color === a.color)?.areaId ?? id('area-'),
        }));
        return { id: old?.['id'] ?? id('tex-'), name: f['name'], areas, csv };
      });
  const treeOf = (files: Json): Json => ({
    id: files['uploadId'],
    name: files['name'] ?? null,
    senseType: files['fileSenseType'],
    relatedFiles: (files['relatedFiles'] ?? []).map(treeOf),
  });

  function apiFor(login: string): SeedApi {
    const api = {
      baseUrl: 'https://docs.test',
      token: `h.${Buffer.from(JSON.stringify({ sub: `sub-${login}` })).toString('base64url')}.s`,
      async upload(file: { bytes: Buffer }) {
        counts.uploads++;
        const u = id('up-');
        uploads.set(u, file.bytes);
        return u;
      },
      async uploadImage() {
        return id('img-');
      },
      async settle(op: unknown) {
        return op;
      },
      async findByName(listing: string, name: string) {
        const map = store[listing.slice('/api/'.length) as keyof typeof store];
        return [...map].find(([, item]) => item['name'] === name)?.[0] ?? null;
      },
      async call(method: string, pathAndQuery: string, body?: Json) {
        const url = new URL(pathAndQuery, 'https://docs.test');
        const [, , kind, itemId, action, sub] = url.pathname.split('/') as string[];
        const q = url.searchParams;
        if (kind === 'chapters' && !itemId && method === 'GET') {
          known.add(login);
          return { total: 0, elements: [] };
        }
        if (kind === 'users') {
          const who = q.get('q')!;
          const wanted = itemId === 'teachers' ? 'teacher' : 'student';
          return known.has(who) && role(who) === wanted ? [{ id: `sub-${who}`, login: who }] : [];
        }
        if (kind === 'learning-events') {
          expect(body!['release']).toBe('2026.12.20-abcdef0');
          events.push(...(body!['events'] as Record<string, unknown>[]));
          return undefined;
        }
        if (kind === 'results') {
          const quizId = q.get('quizId');
          const mine = role(login) === 'student';
          const list = results.filter((r) => r.quizId === quizId && (!mine || r.login === login));
          return { total: list.length, elements: [] };
        }
        if (kind === 'attempts') {
          if (!itemId) {
            const quiz = store.quizzes.get(body!['quizId'])!;
            const map = new Map<string, string>();
            const remint = (items?: { itemId: string; text: string }[]) =>
              items?.map((i) => {
                const x = id('srv-');
                map.set(x, i.itemId);
                return { itemId: x, text: i.text };
              });
            const questions = (quiz['input']['questions'] as Json[]).map((qq, i) => ({
              questionId: `q${i}`,
              type: qq['type'],
              questionText: qq['questionText'],
              options: remint(qq['options']),
              leftItems: remint(qq['leftItems']),
              rightItems: remint(qq['rightItems']),
              items: remint(qq['items']),
              letters:
                qq['type'] === 'TEXTURE_CLICK'
                  ? (() => {
                      const model = store.models.get(qq['modelId'])!;
                      const tex = model['otherTextures'].find((t: { id: string }) => t.id === qq['textureId']);
                      return tex.areas.map((a: { color: string; areaId: string }, k: number) => {
                        map.set(String.fromCharCode(65 + k), a.areaId);
                        return { letter: String.fromCharCode(65 + k), color: a.color };
                      });
                    })()
                  : undefined,
            }));
            const attemptId = id('att-');
            attempts.set(attemptId, { quizId: body!['quizId'], login, map });
            return { attemptId, questions };
          }
          // submit: all-or-nothing per question against the key, in the author's ids
          const attempt = attempts.get(itemId)!;
          const quiz = store.quizzes.get(attempt.quizId)!;
          const back = (x: string) => attempt.map.get(x)!;
          let score = 0;
          let max = 0;
          for (const { questionId, answer } of body!['answers'] as {
            questionId: string;
            answer: Json;
          }[]) {
            const qq = quiz['input']['questions'][Number(questionId.slice(1))];
            const key = qq['key'];
            max += qq['points'];
            const ok =
              answer['type'] === 'SINGLE_CHOICE'
                ? back(answer['itemId']) === key['correctItemId']
                : answer['type'] === 'MULTIPLE_CHOICE'
                  ? JSON.stringify(answer['itemIds'].map(back).sort()) ===
                    JSON.stringify([...key['correctItemIds']].sort())
                  : answer['type'] === 'OPEN_TEXT'
                    ? key['acceptableAnswers'].includes(answer['text'])
                    : answer['type'] === 'MATCHING'
                      ? Object.entries(answer['matches']).every(
                          ([l, r]) => key['correctMatches'][back(l)] === back(r as string),
                        )
                      : answer['type'] === 'ORDERING'
                        ? JSON.stringify(answer['order'].map(back)) === JSON.stringify(key['correctOrder'])
                        : back(answer['letter']) === key['areaId'];
            if (ok) score += qq['points'];
          }
          results.push({ quizId: attempt.quizId, login, score, max });
          return { resultId: id('res-') };
        }
        if (kind === 'courses') {
          if (!itemId && method === 'GET') {
            const hits = [...store.courses].filter(([, c]) => c['name'] === q.get('name'));
            return { elements: hits.map(([cid, c]) => ({ id: cid, name: c['name'] })) };
          }
          if (!itemId) {
            counts.created++;
            const cid = id('course-');
            store.courses.set(cid, { ...body, state: 'draft', version: 1, ownerIds: [`sub-${login}`] });
            return { id: cid };
          }
          const course = store.courses.get(itemId)!;
          if (action === 'access-grants') {
            const list = courseGrants.get(itemId) ?? [];
            if (method === 'GET') return list;
            list.push({ id: id('cg-'), target: body!['target'] });
            courseGrants.set(itemId, list);
            for (const chapterId of course['chapterIds'])
              grants.get(chapterId)?.push({ id: id('g-'), target: body!['target'], origin: { type: 'course' } });
            return list.at(-1);
          }
          if (method === 'PUT') {
            expect(body!['version']).toBe(course['version']);
            Object.assign(course, body, { version: course['version'] + 1 });
          }
          return { id: itemId, ...course };
        }
        const map = store[kind as 'models' | 'chapters' | 'quizzes' | 'groups'];
        if (method === 'POST' && !itemId) {
          counts.created++;
          const nid = id(`${kind}-`);
          if (kind === 'models') {
            map.set(nid, {
              name: body!['name'],
              state: 'draft',
              version: 1,
              orientation: body!['orientation'],
              description: body!['description'] ?? null,
              studentDescription: body!['studentDescription'] ?? null,
              model: treeOf(body!['files']),
              otherTextures: textures(body!['files']),
            });
            return { id: 'op', state: 'succeeded', resource: { id: nid } };
          }
          map.set(nid, { name: body!['name'], state: 'draft', version: 1, memberIds: [], input: body, saves: [body] });
          if (kind === 'chapters') grants.set(nid, []);
          return { id: nid };
        }
        const item = map.get(itemId!)!;
        if (kind === 'chapters' && method === 'PUT' && !action) {
          expect(body!['version']).toBe(item['version']);
          const { version: _expected, ...input } = body!;
          Object.assign(item, { input, version: item['version'] + 1 });
          item['saves'].push(input);
          return { id: itemId, ...item };
        }
        if (action === 'publish') {
          expect(body!['version']).toBe(item['version']);
          item['state'] = 'published';
          item['version']++;
          if (kind === 'chapters')
            grants
              .get(itemId!)!
              .push({ id: id('g-'), target: { type: 'all-authenticated' }, origin: { type: 'direct' } });
          return undefined;
        }
        if (kind === 'models' && method === 'PUT') {
          counts.modelPuts++;
          expect(body!['version']).toBe(item['version']);
          // As the API: the texts are replaced (absent = null), the files only when sent.
          item['description'] = body!['description'] ?? null;
          item['studentDescription'] = body!['studentDescription'] ?? null;
          if (body!['files']) {
            item['otherTextures'] = textures(body!['files'], item['otherTextures']);
            item['model'] = treeOf(body!['files']);
          }
          item['version']++;
          return { id: 'op', state: 'succeeded' };
        }
        if (kind === 'groups' && action === 'members') {
          item['memberIds'] = [...new Set([...item['memberIds'], ...body!['userIds']])];
          return undefined;
        }
        if (kind === 'chapters' && action === 'access-grants') {
          const list = grants.get(itemId!)!;
          if (method === 'GET') return list;
          if (method === 'DELETE') {
            grants.set(
              itemId!,
              list.filter((g) => g.id !== sub),
            );
            return undefined;
          }
          list.push({ id: id('g-'), target: body!['target'], origin: { type: 'direct' } });
          return list.at(-1);
        }
        if (kind === 'chapters' && action === 'reading-progress') {
          progress.push([login, itemId!, body!['subchapterId'], body!['read']]);
          return undefined;
        }
        return { id: itemId, ...item };
      },
    };
    return api as unknown as SeedApi;
  }
  const backdated: { token: string; days: number }[][] = [];
  const movedTokens = new Set<string>();
  const deps = (assets = fakeAssets()): DocsSeedDeps => ({
    signIn: async (login) => apiFor(login),
    assets,
    areaUv: () => [0.25, 0.75],
    // Like the real one: only records stored in the last day move, so a learner's records move once.
    backdate: async (learners) => {
      backdated.push([...learners]);
      const fresh = learners.filter((l) => !movedTokens.has(l.token));
      for (const l of fresh) movedTokens.add(l.token);
      return fresh.length * 10;
    },
    release: '2026.12.20-abcdef0',
    log: () => {},
    settleMs: 0,
  });
  return { store, grants, courseGrants, results, events, progress, counts, uploads, backdated, deps };
}

describe('seedDocs against a fake API', () => {
  it('builds the dataset once; a second run creates and replays nothing', async () => {
    const stack = fakeStack();
    const first = await seedDocs(stack.deps());

    // The model: six files, the orientation, the planned area in the first CSV and gone after the fix.
    const model = stack.store.models.get(first.modelId)!;
    expect(model['orientation']).toEqual(DOCS_MODEL.orientation);
    expect(stack.counts.modelPuts).toBe(1);
    // The file update keeps the description for students (a PUT replaces the texts).
    expect(model['studentDescription']).toBe(DOCS_MODEL.studentDescription);
    const parts1 = model['otherTextures'].find((t: { name: string }) => t.name === DOCS_TEXTURES.parts1);
    expect(parts1.csv).toBe(csvOf(fakeAreas('parts1')));
    expect(model['state']).toBe('published');

    // Group: every class member; chapters: two published (only the group directly), the draft untouched.
    const group = stack.store.groups.get(first.groupId)!;
    expect(group['memberIds']).toHaveLength(DOCS_GROUP.members.length);
    expect(DOCS_CHAPTERS.map((c) => stack.store.chapters.get(first.chapters[c.key])!['state'])).toEqual([
      'published',
      'published',
      'draft',
    ]);
    const direct = (key: 'proximal' | 'body') =>
      stack.grants
        .get(first.chapters[key])!
        .filter((g) => g.origin.type === 'direct')
        .map((g) => g.target);
    expect(direct('proximal')).toEqual([{ type: 'group', groupId: first.groupId }]);
    // The first chapter was saved twice: first without its later blocks (its history), then complete.
    const blockIds = (input: Json) => (input['content']['blocks'] as { id: string }[]).map((b) => b.id);
    const saves = stack.store.chapters.get(first.chapters.proximal)!['saves'] as Json[];
    expect(saves).toHaveLength(2);
    expect(blockIds(saves[0]!)).not.toContain('p-fossa');
    expect(blockIds(saves[1]!)).toEqual(expect.arrayContaining(['p-hlavice', 'p-fossa', 'l-spojnice']));
    expect(blockIds(saves[1]!)).toHaveLength(blockIds(saves[0]!).length + 2);
    // The body chapter was created with a link to the planned area, which the fix removed.
    expect(JSON.stringify(stack.store.chapters.get(first.chapters.body)!['input'])).toContain(DOCS_PLANNED_AREA.name);

    // Course: published, the three chapters in order, the co-owner, granted to the group.
    const course = stack.store.courses.get(first.courseId)!;
    expect(course['state']).toBe('published');
    expect(course['chapterIds']).toEqual(DOCS_CHAPTERS.map((c) => first.chapters[c.key]));
    expect(course['ownerIds']).toEqual(['sub-horakova', 'sub-svoboda']);
    expect(stack.courseGrants.get(first.courseId)!.map((g) => g.target)).toEqual([
      { type: 'group', groupId: first.groupId },
    ]);

    // The class: each result scores exactly what its plan says (the answers are right where the plan says so).
    expect(first.replayed).toBe(DOCS_CLASS.length);
    for (const plan of DOCS_CLASS)
      for (const quiz of DOCS_QUIZZES) {
        const pattern = plan[quiz.key];
        const got = stack.results.filter((r) => r.login === plan.login && r.quizId === first.quizzes[quiz.key]);
        if (!pattern) {
          expect(got).toEqual([]);
          continue;
        }
        const points = (quiz.input(modelRef(), 'c') as { questions: { points: number }[] }).questions.map(
          (q) => q.points,
        );
        expect(
          got.map((r) => r.score),
          `${plan.login} ${quiz.key}`,
        ).toEqual([pattern.reduce((s, ok, i) => s + (ok ? points[i]! : 0), 0)]);
      }
    const picks = stack.events.filter((e) => e['kind'] === 'area-select');
    expect(picks).toHaveLength(DOCS_PICKS.reduce((s, p) => s + p.students.length, 0));
    expect(picks.every((e) => e['textureId'] === parts1.id && e['context'] === 'model')).toBe(true);
    // Tereza: the whole first chapter and the first subchapter of the second.
    expect(stack.progress.filter(([l, , , read]) => l === 'novakova' && read).map(([, c, s]) => [c, s])).toEqual([
      ...DOCS_CHAPTERS[0]!.subchapters.map((s) => [first.chapters.proximal, s]),
      [first.chapters.body, DOCS_CHAPTERS[1]!.subchapters[0]],
    ]);
    // Every student's records moved back once, by their own number of days.
    expect(stack.backdated).toHaveLength(1);
    expect(stack.backdated[0]!.map((l) => l.days)).toEqual(DOCS_CLASS.map((_, i) => backdateDays(i)));

    const before = { ...stack.counts, results: stack.results.length, events: stack.events.length };
    const second = await seedDocs(stack.deps());
    expect(second).toMatchObject({ modelId: first.modelId, courseId: first.courseId, replayed: 0, backdated: 0 });
    expect({ ...stack.counts, results: stack.results.length, events: stack.events.length }).toEqual(before);
    // The backdating runs on every run (a failed earlier run may have left records of today); here nothing is left.
    expect(stack.backdated).toHaveLength(2);
    expect(stack.backdated[1]!.map((l) => l.days)).toEqual(DOCS_CLASS.map((_, i) => backdateDays(i)));
  });

  it('a CSV folder without an area the dataset names stops before anything is created', async () => {
    const stack = fakeStack();
    const assets = fakeAssets();
    assets.parts.parts1 = {
      ...assets.parts.parts1,
      areas: assets.parts.parts1.areas.filter((a) => a.name !== 'caput femoris'),
    };
    await expect(seedDocs(stack.deps(assets))).rejects.toThrow(
      /CSVs in MISH_DOCS_ASSETS lack areas the chapters, quizzes or picks of the docs dataset use: parts1: caput femoris/,
    );
    expect(stack.counts.created).toBe(0);
  });
});

describe('interiorPoint: where a heatmap pick lands inside its area', () => {
  const inRect = (x: number, y: number, x0: number, y0: number, x1: number, y1: number) =>
    x >= x0 && x <= x1 && y >= y0 && y <= y1;

  it('an area of two islands: the middle of the larger one, not the border between them', () => {
    // A 10 × 10 island at the top left, met first in row order, and a 31 × 31 one lower right: the centroid of all
    // cells lies in the gap, and the first island found is the small one.
    const area = (x: number, y: number) => inRect(x, y, 0, 5, 9, 14) || inRect(x, y, 60, 30, 90, 60);
    expect(interiorPoint(100, 100, area)).toEqual([75, 45]);
  });

  it('a C-shaped area whose centroid is outside it: a point deep inside the thickest part', () => {
    // A thick left bar (x 0..19) with thin arms right at the top and bottom.
    const area = (x: number, y: number) =>
      inRect(x, y, 0, 0, 19, 59) || inRect(x, y, 20, 0, 59, 4) || inRect(x, y, 20, 55, 59, 59);
    const [x, y] = interiorPoint(60, 60, area);
    expect(area(x, y)).toBe(true);
    expect(x).toBeGreaterThanOrEqual(8);
    expect(x).toBeLessThanOrEqual(11);
    expect(y).toBeGreaterThan(15);
    expect(y).toBeLessThan(45);
  });

  it('no cell of the area: an error', () => {
    expect(() => interiorPoint(10, 10, () => false)).toThrow(/no cell/);
  });
});

// jpegAreaUv loads jpeg-js through e2e/package.json (createRequire, not an import), so no dependency tool sees the use:
// this keeps the dependency from being removed as unused while `seed.ts --dataset docs` still needs it.
describe('jpegAreaUv (jpeg-js from the e2e package)', () => {
  const e2eManifest = path.resolve(import.meta.dirname, '../../e2e/package.json');

  // A plain Node without NODE_PATH, as the seed runs: pnpm's bin shims put .pnpm/node_modules on NODE_PATH, where
  // jpeg-js would still be found after it left e2e/package.json.
  it('plain Node resolves jpeg-js from e2e/package.json, as the seed does', () => {
    const script = `require('node:module').createRequire(process.argv[1]).resolve('jpeg-js')`;
    const env = { ...process.env, NODE_PATH: '' };
    expect(() => execFileSync(process.execPath, ['-e', script, e2eManifest], { env, stdio: 'pipe' })).not.toThrow();
  });

  const jpeg = createRequire(e2eManifest)('jpeg-js') as {
    encode: (img: { width: number; height: number; data: Uint8Array }, quality: number) => { data: Buffer };
  };

  it('decodes a real JPEG and finds a point inside the area of the colour', () => {
    const [width, height] = [32, 32];
    const data = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const right = i % width >= width / 2;
      data.set(right ? [0, 0, 255, 255] : [255, 0, 0, 255], i * 4);
    }
    const bytes = jpeg.encode({ width, height, data }, 100).data;
    const [u, v] = jpegAreaUv({ name: 'mask.jpg', type: 'image/jpeg', bytes }, '#0000ff');
    expect(u).toBeGreaterThan(0.5);
    expect(u).toBeLessThan(1);
    expect(v).toBeGreaterThan(0);
    expect(v).toBeLessThan(1);
  });
});
