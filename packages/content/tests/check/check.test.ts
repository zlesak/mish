import { describe, expect, it } from 'vitest';
import { describeScaling, MAX_GROWTH_4N, measureScaling } from '../scaling.js';
import { area, doc, h, img, p, table } from '../../src/test/docs.js';
import type { ChapterContent } from '../../src/types.js';
import {
  areaLinks,
  checkChapter,
  hasCheckErrors,
  internalHref,
  internalLinks,
  parseInternalHref,
  SEVERITY,
  targetKey,
  type AreaIndex,
  type CheckCode,
  type CheckContext,
} from '../../src/check/index.js';

const areas: AreaIndex = { skull: { tex1: ['a-red', 'a-green'] } };
const CREDIT = { author: 'Jan Novák', license: 'CC0 1.0' };
/** A chapter that passes the check: one subchapter with a model and text, everything described. */
const clean = (): ChapterContent =>
  doc(
    h('s1', 1, 'Lebka'),
    p('p1', `Čelní kost je ${area('skull', 'tex1', 'a-red', 'červená oblast')}.`),
    { ...img('i1', 'Lebka zepředu'), data: { ...img('i1', 'Lebka zepředu').data, credit: CREDIT } },
    table('t1'),
    h('s1a', 2, 'Detail'),
    p('p2', '<a href="https://example.org/atlas">Atlas kostí lebky</a>'),
  );
const ctx = (extra: Partial<CheckContext> = {}): CheckContext => ({
  title: 'Kosti hlavy',
  areas,
  subchapterModels: { s1: 'skull' },
  ...extra,
});
const codes = (content: ChapterContent, context = ctx()) => checkChapter(content, context).map((f) => f.code);

describe('checkChapter (#49)', () => {
  it('a clean chapter has no findings', () => {
    expect(checkChapter(clean(), ctx())).toEqual([]);
  });

  it('every finding has its severity from the table: errors block saving, warnings only ask', () => {
    const errors: CheckCode[] = [
      'CHAPTER_TITLE_EMPTY',
      'CHAPTER_CONTENT_EMPTY',
      'AREA_LINK_MISSING',
      'MAIN_AREA_MISSING',
    ];
    for (const [code, severity] of Object.entries(SEVERITY)) {
      expect(severity, code).toBe(errors.includes(code as CheckCode) ? 'error' : 'warning');
    }
  });

  // Errors
  it('CHAPTER_TITLE_EMPTY: blank title (CH-001)', () => {
    expect(checkChapter(clean(), ctx({ title: '   ' }))).toContainEqual({
      severity: 'error',
      code: 'CHAPTER_TITLE_EMPTY',
    });
  });

  it.each([
    ['no blocks', doc()],
    ['empty paragraph', doc(p('a', ''))],
    ['only markup and spaces', doc(p('a', '<b> </b><br>'))],
    ['image without caption or alt', doc(img('a', ''))],
  ])('CHAPTER_CONTENT_EMPTY: %s (CH-003)', (_name, content) => {
    expect(checkChapter(content, ctx())).toContainEqual({ severity: 'error', code: 'CHAPTER_CONTENT_EMPTY' });
  });

  it('CH-003: one paragraph with text is content', () => {
    expect(codes(doc(p('a', 'Lebka')))).not.toContain('CHAPTER_CONTENT_EMPTY');
  });

  it('AREA_LINK_MISSING: link to an area, texture or model the chapter does not have', () => {
    const content = doc(
      h('s1', 1, 'Lebka'),
      p('p1', area('skull', 'tex1', 'a-gone', 'modrá')),
      p('p2', area('skull', 'texX', 'a-red', 'jiná textura')),
      p('p3', area('femur', 'tex1', 'a-red', 'jiný model')),
    );
    // The whole area reference too: "Přejít" selects exactly the broken link (#390), not a same-text one beside it.
    const missing = (blockId: string, text: string, modelId: string, textureId: string, areaId: string) => ({
      severity: 'error',
      code: 'AREA_LINK_MISSING',
      blockId,
      params: { text, modelId, textureId, areaId },
    });
    expect(checkChapter(content, ctx()).filter((f) => f.code === 'AREA_LINK_MISSING')).toEqual([
      missing('p1', 'modrá', 'skull', 'tex1', 'a-gone'),
      missing('p2', 'jiná textura', 'skull', 'texX', 'a-red'),
      missing('p3', 'jiný model', 'femur', 'tex1', 'a-red'),
    ]);
    expect(hasCheckErrors(checkChapter(content, ctx()))).toBe(true);
  });

  it('AREA_LINK_MISSING: found in lists, tables, quotes and captions too', () => {
    const missing = area('skull', 'tex1', 'a-gone', 'x');
    const content = doc(
      h('s1', 1, 'Lebka'),
      {
        id: 'l',
        type: 'list',
        data: { style: 'unordered', items: [{ content: 'a', items: [{ content: missing, items: [] }] }] },
      },
      table('t', { content: [['A'], [missing]] }),
      { id: 'q', type: 'quote', data: { text: 'q', caption: missing } },
      img('i', 'alt', missing),
    );
    expect(
      checkChapter(content, ctx())
        .filter((f) => f.code === 'AREA_LINK_MISSING')
        .map((f) => f.blockId),
    ).toEqual(['l', 't', 'q', 'i']);
  });

  // Warnings
  it('LINK_TEXT_NOT_DESCRIPTIVE: CH-022 examples', () => {
    const link = (text: string) => `<a href="https://example.org">${text}</a>`;
    const found = (html: string) =>
      checkChapter(doc(h('s1', 1, 'L'), p('a', html)), ctx())
        .filter((f) => f.code === 'LINK_TEXT_NOT_DESCRIPTIVE')
        .map((f) => f.params?.['text']);
    expect(found(link('ZDE'))).toEqual(['ZDE']);
    expect(found(`${link('Klikněte zde!')} a ${link('<b>více</b>')}`)).toEqual(['Klikněte zde!', 'více']);
    expect(found(`${link('zde')}${link('zde')}`)).toEqual(['zde']);
    expect(found(link('Atlas kostí lebky'))).toEqual([]);
    expect(found('<a href="https://example.org"></a>')).toEqual([]);
    expect(found(area('skull', 'tex1', 'a-red', 'tady'))).toEqual(['tady']);
  });

  it('IMAGE_ALT_MISSING: image without text for a screen reader', () => {
    const content = doc(h('s1', 1, 'L'), p('p', 'x'), img('i1', ' '));
    expect(checkChapter(content, ctx())).toContainEqual({
      severity: 'warning',
      code: 'IMAGE_ALT_MISSING',
      blockId: 'i1',
    });
  });

  it('SUBCHAPTER_WITHOUT_MODEL: subchapter uses the default model', () => {
    const content = doc(h('s1', 1, 'Lebka'), p('p1', 'x'), h('s2', 1, 'Páteř'), p('p2', 'y'));
    expect(checkChapter(content, ctx())).toContainEqual({
      severity: 'warning',
      code: 'SUBCHAPTER_WITHOUT_MODEL',
      blockId: 's2',
      params: { title: 'Páteř' },
    });
  });

  it('SUBCHAPTER_WITHOUT_TEXT: only headers (or nothing) up to the next subchapter', () => {
    const content = doc(h('s1', 1, 'Lebka'), h('s1a', 2, 'Detail'), h('s2', 1, 'Páteř'), p('p2', 'y'));
    const found = checkChapter(content, ctx({ subchapterModels: { s1: 'skull', s2: 'skull' } }));
    expect(found.filter((f) => f.code === 'SUBCHAPTER_WITHOUT_TEXT')).toEqual([
      { severity: 'warning', code: 'SUBCHAPTER_WITHOUT_TEXT', blockId: 's1', params: { title: 'Lebka' } },
    ]);
  });

  it('SUBCHAPTER_MODEL_ORPHANED: the header that had a model was deleted (#50)', () => {
    const previous = doc(h('s1', 1, 'Lebka'), p('p1', 'x'), h('s2', 1, 'Páteř'), p('p2', 'y'));
    const content = doc(h('s2', 1, 'Páteř'), p('p2', 'y'));
    expect(checkChapter(content, ctx({ subchapterModels: { s1: 'skull', s2: 'spine' }, previous }))).toContainEqual({
      severity: 'warning',
      code: 'SUBCHAPTER_MODEL_ORPHANED',
      blockId: 's1',
      params: { title: 'Lebka', modelId: 'skull' },
    });
  });

  it('TABLE_HEADINGS_MISSING: table without a header row', () => {
    expect(checkChapter(doc(h('s1', 1, 'L'), table('t1', { withHeadings: false })), ctx())).toContainEqual({
      severity: 'warning',
      code: 'TABLE_HEADINGS_MISSING',
      blockId: 't1',
    });
  });

  it.each([
    ['missing', undefined],
    ['blank', ' <b></b>'],
  ])('TABLE_CAPTION_MISSING: caption %s', (_name, caption) => {
    const t = table('t1');
    if (caption === undefined) delete t.data.caption;
    else t.data.caption = caption;
    expect(checkChapter(doc(h('s1', 1, 'L'), t), ctx())).toContainEqual({
      severity: 'warning',
      code: 'TABLE_CAPTION_MISSING',
      blockId: 't1',
    });
  });

  it('HEADING_LEVEL_SKIPPED: a level jumps by more than one (also at the start)', () => {
    const content = doc(
      h('a', 2, 'Úvod'),
      p('p', 'x'),
      h('b', 1, 'L'),
      h('c', 3, 'Hluboko'),
      h('d', 2, 'Zpět'),
      p('q', 'y'),
    );
    expect(
      checkChapter(content, ctx({ subchapterModels: { b: 'skull' } })).filter(
        (f) => f.code === 'HEADING_LEVEL_SKIPPED',
      ),
    ).toEqual([
      { severity: 'warning', code: 'HEADING_LEVEL_SKIPPED', blockId: 'a', params: { from: 0, to: 2 } },
      { severity: 'warning', code: 'HEADING_LEVEL_SKIPPED', blockId: 'c', params: { from: 1, to: 3 } },
    ]);
  });

  it('MOODLE_BLOCK_UNCONVERTED: a block the import could not convert', () => {
    const content = doc(h('s1', 1, 'L'), p('p', 'x'), {
      id: 'u1',
      type: 'unconverted',
      data: { origin: 'moodle', text: 'H5P' },
    });
    expect(checkChapter(content, ctx())).toContainEqual({
      severity: 'warning',
      code: 'MOODLE_BLOCK_UNCONVERTED',
      blockId: 'u1',
    });
  });

  describe('CH-035: internal links (R59)', () => {
    const withLinks = doc(
      h('s1', 1, 'Lebka'),
      p(
        'p1',
        'Viz <a href="/chapters/ch-1">kapitolu</a>, <a href="/models/m_2">model</a> a <a href="/quizzes/q-3">kvíz</a>.',
      ),
      p(
        'p2',
        '<a href="https://example.org/chapters/x">cizí</a> <a href="/chapters/ch-1/edit">editor</a> <a href="/admin">jiné</a>',
      ),
    );

    it('CH-035: the dialog writes a relative address and the check reads it back', () => {
      for (const target of [
        { kind: 'chapter', id: 'ch-1' },
        { kind: 'model', id: '665f1c2ab4a3e21f9c0d1e7a' },
        { kind: 'quiz', id: 'q_3' },
      ] as const) {
        expect(parseInternalHref(internalHref(target))).toEqual(target);
      }
      expect(internalHref({ kind: 'chapter', id: 'ch-1' })).toBe('/chapters/ch-1');
    });

    it('CH-035: only /chapters/{id}, /models/{id} and /quizzes/{id} are internal targets', () => {
      expect(internalLinks(withLinks)).toEqual([
        { kind: 'chapter', id: 'ch-1', blockId: 'p1', text: 'kapitolu' },
        { kind: 'model', id: 'm_2', blockId: 'p1', text: 'model' },
        { kind: 'quiz', id: 'q-3', blockId: 'p1', text: 'kvíz' },
      ]);
      for (const other of [
        'https://example.org/chapters/x',
        '//evil/chapters/x',
        '/chapters/',
        '/chapters/a/b',
        '/chapters',
        'chapters/x',
      ])
        expect(parseInternalHref(other), other).toBeNull();
    });

    it('CH-035: a link to a target known not to exist is a warning on its block, naming the text and the kind', () => {
      const missing = new Set([targetKey({ kind: 'chapter', id: 'ch-1' }), targetKey({ kind: 'quiz', id: 'q-3' })]);
      expect(
        checkChapter(withLinks, ctx({ missingTargets: missing })).filter((f) => f.code === 'INTERNAL_LINK_MISSING'),
      ).toEqual([
        {
          severity: 'warning',
          code: 'INTERNAL_LINK_MISSING',
          blockId: 'p1',
          params: { text: 'kapitolu', kind: 'chapter' },
        },
        { severity: 'warning', code: 'INTERNAL_LINK_MISSING', blockId: 'p1', params: { text: 'kvíz', kind: 'quiz' } },
      ]);
    });

    it('CH-070: a draft target and one some readers may not open are warnings, each link with its text', () => {
      const draftTargets = new Set([targetKey({ kind: 'model', id: 'm_2' })]);
      const restrictedTargets = new Set([targetKey({ kind: 'chapter', id: 'ch-1' })]);
      expect(
        checkChapter(withLinks, ctx({ draftTargets, restrictedTargets })).filter((f) =>
          f.code.startsWith('INTERNAL_LINK_'),
        ),
      ).toEqual([
        {
          severity: 'warning',
          code: 'INTERNAL_LINK_RESTRICTED',
          blockId: 'p1',
          params: { text: 'kapitolu', kind: 'chapter' },
        },
        { severity: 'warning', code: 'INTERNAL_LINK_DRAFT', blockId: 'p1', params: { text: 'model', kind: 'model' } },
      ]);
    });

    it("CH-035: a target not judged (no lookup yet) and the server's check (no lookup at all) report nothing", () => {
      expect(codes(withLinks)).not.toContain('INTERNAL_LINK_MISSING');
      expect(codes(withLinks, ctx({ missingTargets: new Set() }))).not.toContain('INTERNAL_LINK_MISSING');
    });
  });

  it('warnings alone do not block saving', () => {
    expect(hasCheckErrors(checkChapter(doc(h('s1', 1, 'L'), p('p', 'x'), img('i', '')), ctx()))).toBe(false);
  });
});

describe('the generic link text check: the cost of a link text', () => {
  it('grows linearly with a run of punctuation that does not end the text', () => {
    const check = (n: number) =>
      checkChapter(
        {
          blocks: [{ id: 'p1', type: 'paragraph', data: { text: `<a href="/x">${'.'.repeat(n)}x</a>` } }],
        },
        { title: 'T', areas: {} },
      );
    const scaling = measureScaling(check, 5_000);
    expect(scaling.growth, describeScaling('punctuation run', 5_000, scaling)).toBeLessThan(MAX_GROWTH_4N);
  });

  it.each(['zde.', 'zde …!?', 'here:;, '])('still reads "%s" without its trailing punctuation', (text) => {
    const findings = checkChapter(
      { blocks: [{ id: 'p1', type: 'paragraph', data: { text: `<a href="/x">${text}</a>` } }] },
      { title: 'T', areas: {} },
    );
    expect(findings.map((f) => f.code)).toContain('LINK_TEXT_NOT_DESCRIPTIVE');
  });
});

describe('main areas of the subchapters (CH-050)', () => {
  const content = () =>
    doc(p('i1', 'Úvod.'), h('s1', 1, 'Lebka'), p('p1', 'Text.'), h('s2', 1, 'Krk'), p('p2', 'Text.'));
  const two: AreaIndex = { skull: { tex1: ['a-red'] }, neck: { tex2: ['a-blue'] } };
  const main = (headingBlockId: string | null, textureId: string, areaId: string) => ({
    headingBlockId,
    textureId,
    areaId,
  });
  const run = (mainAreas: CheckContext['mainAreas'], extra: Partial<CheckContext> = {}) =>
    checkChapter(content(), {
      title: 'Kosti',
      areas: two,
      mainModelId: 'skull',
      subchapterModels: { s2: 'neck' },
      mainAreas,
      ...extra,
    }).filter((f) => f.code.includes('MAIN_AREA'));

  it('areas of the shown model pass: own model, default model and the introduction', () => {
    expect(run([main(null, 'tex1', 'a-red'), main('s1', 'tex1', 'a-red'), main('s2', 'tex2', 'a-blue')])).toEqual([]);
  });

  it('an area that is not in the shown model is an error at its subchapter (none for the introduction)', () => {
    expect(run([main(null, 'tex1', 'a-gone'), main('s2', 'tex1', 'a-red')])).toEqual([
      {
        severity: 'error',
        code: 'MAIN_AREA_MISSING',
        params: { place: 'intro', title: '', modelId: 'skull', textureId: 'tex1', areaId: 'a-gone' },
      },
      {
        severity: 'error',
        code: 'MAIN_AREA_MISSING',
        blockId: 's2',
        params: { place: 'subchapter', title: 'Krk', modelId: 'neck', textureId: 'tex1', areaId: 'a-red' },
      },
    ]);
  });

  it('a chapter without a main model judges only the subchapters with a model of their own', () => {
    expect(run([main('s1', 'tex1', 'a-gone')], { mainModelId: undefined })).toEqual([]);
  });

  it('a heading without text is not taken for the introduction', () => {
    const untitled = doc(h('s1', 1, ''), p('p1', 'Text.'));
    const found = checkChapter(untitled, {
      title: 'Kosti',
      areas: two,
      mainModelId: 'skull',
      mainAreas: [main('s1', 'tex1', 'a-gone')],
    }).find((f) => f.code === 'MAIN_AREA_MISSING');
    expect(found?.params).toMatchObject({ place: 'untitled', title: '' });
  });

  it('the area of a deleted heading is announced, not an error', () => {
    const previous = doc(h('old', 1, 'Zaniklá'));
    expect(run([main('old', 'tex1', 'a-red')], { previous })).toEqual([
      {
        severity: 'warning',
        code: 'SUBCHAPTER_MAIN_AREA_ORPHANED',
        blockId: 'old',
        params: { title: 'Zaniklá', modelId: 'skull', textureId: 'tex1', areaId: 'a-red' },
      },
    ]);
  });
});

describe('areaLinks (#615)', () => {
  it('lists the areas the text links to, in reading order', () => {
    const link = (id: string) =>
      `<mark class="texture-link" data-model-id="m" data-texture-id="t" data-area-id="${id}">x</mark>`;
    const blocks = [p('a', `<b>${link('one')}</b> a ${link('two')}`), h('s', 1, link('three'))];
    expect(areaLinks(doc(...blocks)).map((a) => a.areaId)).toEqual(['one', 'two', 'three']);
  });
});

describe('IMAGE_CREDIT_MISSING (CH-069)', () => {
  const credited = (id: string, credit?: { author?: string; source?: string; license?: string }) => {
    const block = img(id, 'x');
    return { ...block, data: { ...block.data, ...(credit ? { credit } : {}) } };
  };
  const of = (...blocks: ChapterContent['blocks']) =>
    checkChapter(doc(h('s1', 1, 'L'), p('p', 'x'), ...blocks), ctx()).filter((f) => f.code === 'IMAGE_CREDIT_MISSING');

  it('one warning for all pictures without an author or a licence, leading to the first of them', () => {
    expect(
      of(
        credited('ok', { author: 'Jan', license: 'CC0 1.0' }),
        credited('a', { author: 'Jan' }),
        credited('b', { license: 'CC0 1.0' }),
        credited('c'),
      ),
    ).toEqual([{ severity: 'warning', code: 'IMAGE_CREDIT_MISSING', blockId: 'a', params: { count: 3 } }]);
  });

  it('a source is not required', () => {
    expect(of(credited('ok', { author: 'Jan', license: 'own-work' }))).toEqual([]);
  });
});
