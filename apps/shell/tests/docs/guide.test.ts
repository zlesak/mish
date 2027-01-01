// The documentation format (M2-13, R37): the DOC rules for who sees a guide, the schema check (no data URLs, alt on
// every image), and the files the manifest and the guides refer to.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DocsArea } from '@mish/api-client/docs';
import {
  docsAreas,
  fold,
  guideProblems,
  isDocsImage,
  isRoleDocsImage,
  manifestProblems,
  matchesQuery,
  mayRead,
  neighbours,
  visibleEntries,
  type DocsEntry,
  type DocsGuide,
} from '../../src/docs/guide';

/** Role guides always reference their images by URL (v1.1 image blocks may also carry an id, R58). */
const urlOf = (file: { url: string } | { imageId: string }): string => ('url' in file ? file.url : '');

const publicDir = path.resolve(import.meta.dirname, '../../public');
const readJson = <T>(file: string) => JSON.parse(readFileSync(path.join(publicDir, file), 'utf8')) as T;
/** The role guides' store in the app image (M2-14a): the API serves it after the role check. */
const storeDir = path.resolve(import.meta.dirname, '../../../api/guides');
const readStore = <T>(file: string) => JSON.parse(readFileSync(path.join(storeDir, file), 'utf8')) as T;

const entry = (id: string, roles: string[], over: Partial<DocsEntry> = {}): DocsEntry => ({
  id,
  title: id,
  area: 'chapter',
  roles,
  summary: '',
  status: 'ready',
  ...over,
});

describe('who sees a guide (DOC rules)', () => {
  it('DOC-001: an entry without an id is ignored', () => {
    const list = [null, entry('', []), entry('ok', [])] as unknown as DocsEntry[];
    expect(visibleEntries(list, ['student']).map((e) => e.id)).toEqual(['ok']);
  });

  it('DOC-002: no roles (empty or missing) means public, also for a user without roles', () => {
    expect(mayRead([], [])).toBe(true);
    expect(mayRead(null, ['student'])).toBe(true);
    expect(mayRead(undefined, [])).toBe(true);
  });

  it('DOC-003: a guide with roles is for a user with any of them; ROLE_ prefix and case do not matter', () => {
    const list = [entry('a', ['admin']), entry('s', ['student']), entry('t', ['ROLE_TEACHER']), entry('p', [])];
    expect(visibleEntries(list, ['student']).map((e) => e.id)).toEqual(['s', 'p']);
    expect(visibleEntries(list, ['teacher']).map((e) => e.id)).toEqual(['t', 'p']);
    expect(visibleEntries(list, ['ROLE_ADMIN']).map((e) => e.id)).toEqual(['a', 'p']);
  });

  it('DOC-004: ADMINISTRATOR is ADMIN', () => {
    expect(mayRead(['ROLE_ADMIN'], ['ROLE_ADMINISTRATOR'])).toBe(true);
    expect(mayRead(['admin'], ['administrator'])).toBe(true);
  });

  it('a student does not see a teacher-only guide; a planned (unwritten) topic is never shown', () => {
    const list = [entry('teacher-only', ['teacher', 'admin']), entry('todo', [], { status: 'planned' })];
    expect(visibleEntries(list, ['student'])).toEqual([]);
    expect(visibleEntries(list, ['teacher']).map((e) => e.id)).toEqual(['teacher-only']);
  });

  it('mutant: ignoring the roles would show the teacher guide to a student (the test above fails on it)', () => {
    const leaky = (list: DocsEntry[]) => list.filter((e) => !!e.id && e.status === 'ready');
    expect(leaky([entry('teacher-only', ['teacher'])]).length).toBe(1);
    expect(visibleEntries([entry('teacher-only', ['teacher'])], ['student']).length).toBe(0);
  });
});

describe('search and neighbours', () => {
  it('search ignores case and diacritics and needs every word', () => {
    expect(fold('Kapitolu NAJÍT')).toBe('kapitolu najit');
    const e = entry('x', [], { title: 'Jak najít kapitolu', summary: 'Hledání v názvech' });
    expect(matchesQuery(e, 'najit KAPITOLU')).toBe(true);
    expect(matchesQuery(e, 'hledani nazvech')).toBe(true);
    expect(matchesQuery(e, 'model')).toBe(false);
    expect(matchesQuery(e, 'na\u200Ejit \u2067KAPI\u00ADTOLU\u2069')).toBe(true);
    expect(matchesQuery({ ...e, title: 'Ja\u200Bk' }, 'jak')).toBe(true);
    expect(matchesQuery(e, '')).toBe(true);
  });

  it('#1057: another form of a Czech word finds the guide („skupinu“ finds „skupiny“)', () => {
    const e = { title: 'Zapsat se do skupiny kódem', summary: 'Kód od vyučujícího, kapitoly a kvízy.' };
    for (const query of [
      'skupinu',
      'skupina',
      'skupinách',
      'skupinou',
      'kapitolu',
      'kvíz',
      'kódu skupinu',
      'vyučujícím',
    ])
      expect(matchesQuery(e, query), query).toBe(true);
    // Another word with a similar start stays unfound.
    for (const query of ['skupování', 'kapitán', 'kódovací', 'model'])
      expect(matchesQuery(e, query), query).toBe(false);
  });

  it('previous / next follow the order the user sees; related defaults to the same area', () => {
    const list = [entry('a', []), entry('b', [], { area: 'model' }), entry('c', []), entry('d', [], { area: 'model' })];
    expect(neighbours(list, 'b').previous?.id).toBe('a');
    expect(neighbours(list, 'b').next?.id).toBe('c');
    expect(neighbours(list, 'b').related.map((e) => e.id)).toEqual(['d']);
    expect(neighbours(list, 'a').previous).toBeUndefined();
    expect(neighbours(list, 'zzz').related).toEqual([]);
  });
});

const image = (url: unknown, alt: unknown) => ({ id: 'i', type: 'image', data: { file: { url }, alt, caption: '' } });
const guide = (...blocks: unknown[]): unknown => ({ id: 'g', title: 'G', area: 'chapter', roles: [], blocks });
const text = { id: 'p', type: 'paragraph', data: { text: 'x' } };

describe('schema check', () => {
  it('accepts a guide with a file image and alt', () => {
    expect(guideProblems(guide(text, image('/docs/img/a-b.webp', 'Seznam')))).toEqual([]);
  });

  it('mutant: a data URL image is refused (no base64 in the format)', () => {
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    expect(guideProblems(guide(image(png, 'x')))).toEqual([expect.stringContaining('no data URL')]);
  });

  it('mutant: an image without alt (missing, empty, blank) is refused', () => {
    for (const alt of [undefined, '', '  '])
      expect(guideProblems(guide(image('/docs/img/a.webp', alt)))).toEqual([expect.stringContaining('without alt')]);
  });

  it('refuses an image outside /docs/img, another format, a path trick and an external URL', () => {
    for (const url of [
      '/x/a.webp',
      '/docs/img/a.png',
      '/docs/img/../a.webp',
      'https://evil.example/a.webp',
      '/docs/img/',
    ])
      expect(isDocsImage(url), url).toBe(false);
  });

  it('refuses a block type that is not part of the format, a wrong role, an empty guide', () => {
    expect(guideProblems(guide({ id: 'x', type: 'unconverted', data: {} }))).not.toEqual([]);
    expect(guideProblems({ ...(guide(text) as object), roles: ['wizard'] })).toEqual(['roles']);
    expect(guideProblems({ ...(guide(text) as object), blocks: [] })).toContain('blocks');
    expect(guideProblems(null)).not.toEqual([]);
  });

  it('manifest: duplicate ids, a missing status and a bad area are reported', () => {
    expect(manifestProblems([entry('a', []), entry('a', [])])).toEqual([expect.stringContaining('duplicate')]);
    expect(manifestProblems([{ ...entry('b', []), status: 'soon' }])).toEqual([expect.stringContaining('status')]);
    expect(manifestProblems([{ ...entry('b', []), area: 'x' }])).toEqual([expect.stringContaining('area')]);
    expect(manifestProblems({})).not.toEqual([]);
  });
});

/** The role guides added in v1.1 (V11-11): the overview, groups, joining a group by code, access to a chapter. */
const V11_GUIDES = ['dashboard', 'groups', 'group-join', 'chapter-access'];
/** The guides of #488: courses, learning analytics and the student's own study overview. */
const DOCS_488_GUIDES = ['course-view', 'course-manage', 'learning-analytics', 'my-study'];

describe('the shipped documentation', () => {
  const manifest = readJson<DocsEntry[]>('docs/index.json');
  const store = readStore<DocsEntry[]>('index.json');

  it('the public manifest and the role store are valid and together list the 12 topics of the old documentation, the quiz results, the v1.1 and the #488 guides', () => {
    expect(manifestProblems(manifest)).toEqual([]);
    expect(manifestProblems(store)).toEqual([]);
    expect(manifestProblems([...manifest, ...store])).toEqual([]); // no id in both
    // The 12 topics of the old documentation are all for signed-in roles, so all of them live in the store, next to
    // the admin guide `owner-change` (M2-14c), the teacher guide `quiz-results` (M3-13, new in M3) and the four
    // guides of v1.1 (V11-11) and of #488.
    const added = ['owner-change', 'teacher-leaving', 'quiz-results', ...V11_GUIDES, ...DOCS_488_GUIDES];
    expect(store.filter((e) => !added.includes(e.id))).toHaveLength(12);
    expect(manifest.filter((e) => e.status === 'ready').length).toBeGreaterThan(0);
  });

  it('M2-14c, M3-13: every topic of the system (chapters, models, quizzes, account) is a written guide', () => {
    const status = Object.fromEntries([...manifest, ...store].map((e) => [e.id, e.status]));
    const written = ['chapter-find', 'chapter-view', 'chapter-create', 'chapter-edit', 'chapter-delete'];
    written.push('model-view', 'model-create', 'model-edit', 'model-delete', 'profile-roles', 'owner-change', 'teacher-leaving');
    written.push('quiz-view', 'quiz-create', 'quiz-edit', 'quiz-delete', 'quiz-results', ...V11_GUIDES);
    written.push(...DOCS_488_GUIDES);
    for (const id of written) expect(status[id], id).toBe('ready');
    expect([...manifest, ...store].filter((e) => e.status !== 'ready').map((e) => e.id)).toEqual([]);
  });

  it('M3-13: the quiz guides are for the roles that can do what they describe', () => {
    const role = (id: string) => store.find((e) => e.id === id)?.roles;
    expect(role('quiz-view')).toEqual(['student', 'teacher', 'admin']);
    // #681: only a teacher creates; an administrator edits by the same steps, so the guide stays and says so.
    for (const id of ['quiz-create', 'chapter-create', 'model-create'])
      expect(JSON.stringify(readStore<DocsGuide>(`${id}.json`))).toContain('správce bez role učitele může');
    for (const id of ['quiz-create', 'quiz-edit', 'quiz-delete', 'quiz-results']) {
      expect(role(id), id).toEqual(['teacher', 'admin']);
      expect(
        visibleEntries(store, ['student']).map((e) => e.id),
        id,
      ).not.toContain(id);
    }
    expect(visibleEntries(store, ['student']).map((e) => e.id)).toContain('quiz-view');
    expect(visibleEntries(store, ['teacher']).map((e) => e.id)).toContain('quiz-results');
  });

  // #681: the guides name what the app's own texts name.
  it('#681: the quiz guides offer what the app offers', () => {
    const catalog = <T>(name: string) =>
      JSON.parse(
        readFileSync(path.resolve(import.meta.dirname, `../../../../packages/i18n/locales/cs/${name}.json`), 'utf8'),
      ) as T;
    const { leave } = catalog<{ leave: Record<string, string> }>('quiz-editor');
    const { filters } = catalog<{
      list: { filters: { state: { label: string }; updatedFrom: string; updatedTo: string } };
    }>('quizzes').list;
    const text = (id: string) => JSON.stringify(readStore<DocsGuide>(`${id}.json`));
    // The question before leaving: a draft and a published quiz offer different saves.
    expect(text('quiz-edit')).toContain(`u konceptu <b>${leave['saveDraft']}</b>`);
    expect(text('quiz-edit')).toContain(`u publikovaného kvízu <b>${leave['savePublished']}</b>`);
    // Teachers and administrators filter by the state and the dates too.
    for (const label of [filters.state.label, filters.updatedFrom, filters.updatedTo])
      expect(text('quiz-view')).toContain(`<b>${label}</b>`);
    // A new quiz is kept in the browser like an edited one (R57).
    expect(text('quiz-create')).not.toContain('se neukládá sám');
  });

  it('V11-11: the v1.1 guides are for the roles that can do what they describe', () => {
    const role = (id: string) => store.find((e) => e.id === id)?.roles;
    expect(role('dashboard')).toEqual(['student', 'teacher', 'admin']);
    expect(role('group-join')).toEqual(['student']);
    for (const id of ['groups', 'chapter-access']) {
      expect(role(id), id).toEqual(['teacher', 'admin']);
      expect(
        visibleEntries(store, ['student']).map((e) => e.id),
        id,
      ).not.toContain(id);
    }
    expect(visibleEntries(store, ['student']).map((e) => e.id)).toEqual(
      expect.arrayContaining(['dashboard', 'group-join']),
    );
    expect(visibleEntries(store, ['teacher']).map((e) => e.id)).not.toContain('group-join');
  });

  it('#488: every area the shell knows and every guide uses is in the API contract (DocsArea of docs/api/docs.yaml)', () => {
    const contract = Object.values(DocsArea);
    expect([...docsAreas].sort()).toEqual([...contract].sort());
    const entries = [...manifest, ...store];
    for (const e of entries) expect(contract, e.id).toContain(e.area);
    const guides = [
      ...manifest.map((e) => readJson<DocsGuide>(`docs/${e.id}.json`)),
      ...store.map((e) => readStore<DocsGuide>(`${e.id}.json`)),
    ];
    for (const g of guides) expect(contract, g.id).toContain(g.area);
  });

  it('#488: the course and study guides are for students, course management and learning analytics for teachers', () => {
    const entry = (id: string) => store.find((e) => e.id === id);
    expect(entry('course-view')).toMatchObject({ area: 'course', roles: ['student'] });
    expect(entry('course-manage')).toMatchObject({ area: 'course', roles: ['teacher', 'admin'] });
    expect(entry('my-study')).toMatchObject({ area: 'account', roles: ['student'] });
    expect(entry('learning-analytics')?.roles).toEqual(['teacher', 'admin']);
    // Groups and joining with a code live under Kurzy in the navigation, so they belong to the course area.
    expect(entry('groups')?.area).toBe('course');
    expect(entry('group-join')?.area).toBe('course');
    const student = visibleEntries(store, ['student']).map((e) => e.id);
    expect(student).toEqual(expect.arrayContaining(['course-view', 'my-study']));
    expect(student).not.toContain('course-manage');
    expect(student).not.toContain('learning-analytics');
    const teacher = visibleEntries(store, ['teacher']).map((e) => e.id);
    expect(teacher).toEqual(expect.arrayContaining(['course-manage', 'learning-analytics']));
    expect(teacher).not.toContain('course-view');
  });

  it('#1061: the guide for a teacher who leaves is for teachers and administrators, without pictures', () => {
    expect(store.find((e) => e.id === 'teacher-leaving')).toMatchObject({ area: 'account', roles: ['teacher', 'admin'] });
    const guide = readStore<DocsGuide>('teacher-leaving.json');
    expect(guideProblems(guide, isRoleDocsImage)).toEqual([]);
    expect(guide.blocks.filter((b) => b.type === 'image')).toEqual([]);
  });

  it('#1061: the guides promise no search by a student’s name among the results and no view of the audit record', () => {
    const text = (id: string) => JSON.stringify(readStore<DocsGuide>(`${id}.json`));
    expect(text('quiz-results')).not.toContain('podle názvu kvízu nebo jména studenta');
    expect(text('owner-change')).toContain('v aplikaci ho zobrazit nejde');
  });

  it('M2-14c: account guides: the profile is public, the owner change only for administrators', () => {
    expect(manifest.find((e) => e.id === 'profile-roles')).toMatchObject({ area: 'account', roles: [] });
    expect(store.find((e) => e.id === 'owner-change')).toMatchObject({ area: 'account', roles: ['admin'] });
    expect(visibleEntries(store, ['teacher']).map((e) => e.id)).not.toContain('owner-change');
    expect(visibleEntries(store, ['student']).map((e) => e.id)).not.toContain('owner-change');
    expect(visibleEntries(store, ['admin']).map((e) => e.id)).toContain('owner-change');
  });

  it('M2-14c: every written guide has numbered steps, and every picture a caption next to its alt', () => {
    const guides = [
      ...manifest.filter((e) => e.status === 'ready').map((e) => readJson<DocsGuide>(`docs/${e.id}.json`)),
      ...store.filter((e) => e.status === 'ready').map((e) => readStore<DocsGuide>(`${e.id}.json`)),
    ];
    for (const g of guides) {
      const ordered = g.blocks.filter((b) => b.type === 'list' && b.data.style === 'ordered');
      expect(ordered.length, `${g.id}: numbered steps`).toBeGreaterThan(0);
      for (const b of g.blocks)
        if (b.type === 'image')
          expect(b.data.caption?.trim(), `${g.id}: caption of ${urlOf(b.data.file)}`).toBeTruthy();
    }
  });

  it('M2-14a: the public folder has no guide for a role; every role guide is in the store (served by the API)', () => {
    expect(manifest.filter((e) => e.roles.length > 0).map((e) => e.id)).toEqual([]);
    expect(store.filter((e) => e.roles.length === 0).map((e) => e.id)).toEqual([]);
    for (const e of store) expect(existsSync(path.join(publicDir, `docs/${e.id}.json`)), e.id).toBe(false);
  });

  it('DEVCR M2-14a MINOR 7: the public folder holds only index.json, public guides and the images they show', () => {
    // A file nobody lists (a role guide copied here, a role screenshot) would ship publicly unnoticed.
    const ready = manifest.filter((e) => e.status === 'ready' && e.roles.length === 0);
    const shown = new Set(
      ready
        .flatMap((e) => readJson<DocsGuide>(`docs/${e.id}.json`).blocks)
        .flatMap((b) => (b.type === 'image' ? [urlOf(b.data.file).replace('/docs/img/', '')] : [])),
    );
    const docsDir = path.join(publicDir, 'docs');
    const files = readdirSync(docsDir).filter((f) => f !== 'img');
    expect(files.filter((f) => f !== 'index.json' && !ready.some((e) => `${e.id}.json` === f))).toEqual([]);
    expect(readdirSync(path.join(docsDir, 'img')).filter((f) => !shown.has(f))).toEqual([]);
  });

  it('every written guide has its file, is valid, matches its manifest entry and every image file exists', () => {
    const check = (
      entries: DocsEntry[],
      read: (file: string) => DocsGuide,
      isImage: (url: string) => boolean,
      file: (url: string) => string,
    ) => {
      for (const e of entries.filter((m) => m.status === 'ready')) {
        const g = read(`${e.id}.json`);
        expect(guideProblems(g, isImage), e.id).toEqual([]);
        expect([g.id, g.title, g.area, g.roles]).toEqual([e.id, e.title, e.area, e.roles]);
        for (const block of g.blocks)
          if (block.type === 'image')
            expect(existsSync(file(urlOf(block.data.file))), urlOf(block.data.file)).toBe(true);
      }
    };
    check(
      manifest,
      (f) => readJson<DocsGuide>(`docs/${f}`),
      isDocsImage,
      (url) => path.join(publicDir, url),
    );
    check(
      store,
      (f) => readStore<DocsGuide>(f),
      isRoleDocsImage,
      (url) => path.join(storeDir, 'img', url.replace('/api/docs/images/', '')),
    );
  });

  it('a public guide shows no API image and a role guide no public one (each store serves its own)', () => {
    expect(isRoleDocsImage('/docs/img/a.webp')).toBe(false);
    expect(isDocsImage('/api/docs/images/a.webp')).toBe(false);
    expect(isRoleDocsImage('/api/docs/images/a-b.webp')).toBe(true);
    for (const bad of ['/api/docs/images/../index.json', '/api/docs/images/a.png', '/api/docs/images/', 'blob:x'])
      expect(isRoleDocsImage(bad), bad).toBe(false);
  });

  it('a planned topic has no file yet', () => {
    for (const e of manifest.filter((m) => m.status === 'planned'))
      expect(existsSync(path.join(publicDir, `docs/${e.id}.json`)), e.id).toBe(false);
    for (const e of store.filter((m) => m.status === 'planned'))
      expect(existsSync(path.join(storeDir, `${e.id}.json`)), e.id).toBe(false);
  });

  it('no file of the documentation carries base64 data', () => {
    for (const e of manifest.filter((m) => m.status === 'ready'))
      expect(readFileSync(path.join(publicDir, `docs/${e.id}.json`), 'utf8')).not.toMatch(/base64|data:image/);
    for (const e of store.filter((m) => m.status === 'ready'))
      expect(readFileSync(path.join(storeDir, `${e.id}.json`), 'utf8')).not.toMatch(/base64|data:image/);
  });
});
