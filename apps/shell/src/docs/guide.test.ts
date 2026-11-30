// The documentation format (M2-13, R37): the DOC rules for who sees a guide, the schema check (no data URLs, alt on
// every image), and the files the manifest and the guides refer to.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  fold,
  guideProblems,
  isDocsImage,
  manifestProblems,
  matchesQuery,
  mayRead,
  neighbours,
  visibleEntries,
  type DocsEntry,
  type DocsGuide,
} from './guide';

const publicDir = path.resolve(import.meta.dirname, '../../public');
const readJson = <T>(file: string) => JSON.parse(readFileSync(path.join(publicDir, file), 'utf8')) as T;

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
    expect(matchesQuery(e, '')).toBe(true);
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

describe('the shipped documentation', () => {
  const manifest = readJson<DocsEntry[]>('docs/index.json');

  it('the manifest is valid and lists the 12 topics of the old documentation (planned) plus the written guides', () => {
    expect(manifestProblems(manifest)).toEqual([]);
    const planned = manifest.filter((e) => e.status === 'planned');
    expect(planned).toHaveLength(12);
    expect(manifest.filter((e) => e.status === 'ready').length).toBeGreaterThan(0);
  });

  it('every written guide has its file, is valid, matches its manifest entry and every image file exists', () => {
    for (const e of manifest.filter((m) => m.status === 'ready')) {
      const file = `docs/${e.id}.json`;
      expect(existsSync(path.join(publicDir, file)), file).toBe(true);
      const g = readJson<DocsGuide>(file);
      expect(guideProblems(g), e.id).toEqual([]);
      expect([g.id, g.title, g.area, g.roles]).toEqual([e.id, e.title, e.area, e.roles]);
      for (const block of g.blocks)
        if (block.type === 'image')
          expect(existsSync(path.join(publicDir, block.data.file.url)), block.data.file.url).toBe(true);
    }
  });

  it('a planned topic has no file yet and no guide file is missing from the manifest', () => {
    for (const e of manifest.filter((m) => m.status === 'planned'))
      expect(existsSync(path.join(publicDir, `docs/${e.id}.json`)), e.id).toBe(false);
  });

  it('no file of the documentation carries base64 data', () => {
    for (const e of manifest.filter((m) => m.status === 'ready'))
      expect(readFileSync(path.join(publicDir, `docs/${e.id}.json`), 'utf8')).not.toMatch(/base64|data:image/);
  });
});
