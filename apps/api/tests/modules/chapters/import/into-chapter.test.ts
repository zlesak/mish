import { describe, expect, it } from 'vitest';
import type { ChapterContent, ContentBlock } from '@mish/content';
import type { ChapterDocument } from '../../../../src/modules/chapters/chapter';
import { composeImport, headingName, parseTarget } from '../../../../src/modules/chapters/import/into-chapter';

// PV-12 (CH-040, CH-041): what an import makes of an existing chapter, and the form fields of the target.

const h = (id: string, text: string): ContentBlock => ({ id, type: 'header', data: { text, level: 1 } });
const p = (id: string, text: string): ContentBlock => ({ id, type: 'paragraph', data: { text } });
const content = (...blocks: ContentBlock[]): ChapterContent => ({ blocks });

const chapter = (blocks: ContentBlock[], subchapterModels: ChapterDocument['subchapterModels']) =>
  ({
    _id: 'ch-1',
    name: 'Moje lebka',
    description: 'popis',
    mainModelId: 'm-main',
    content: content(...blocks),
    subchapterModels,
    version: 3,
  }) as unknown as ChapterDocument;

describe('CH-041: replace keeps the model of a subchapter with the same name', () => {
  it('matches by the heading as read (markup, entities, spaces); others lose their model', () => {
    const current = chapter(
      [h('a', '<b>Mozkovna</b>'), p('a1', 'x'), h('b', 'Kosti &amp; svaly'), h('c', 'Jiné')],
      [
        { headingBlockId: 'a', modelId: 'm-a' },
        { headingBlockId: 'b', modelId: 'm-b' },
        { headingBlockId: 'c', modelId: 'm-c' },
      ],
    );
    const imported = content(h('moodle-1', 'Mozkovna'), p('moodle-2', 'y'), h('moodle-3', 'Kosti  &amp;  svaly '));
    const out = composeImport(current, imported, 'replace', 'abc123');
    // #388: a heading that takes over a model takes over its heading's id too (the same subchapter in the history).
    expect(out.content).toEqual(content(h('a', 'Mozkovna'), p('moodle-2', 'y'), h('b', 'Kosti  &amp;  svaly ')));
    expect(out.subchapterModels).toEqual([
      { headingBlockId: 'a', modelId: 'm-a' },
      { headingBlockId: 'b', modelId: 'm-b' },
    ]);
    expect(out).toMatchObject({ name: 'Moje lebka', description: 'popis', mainModelId: 'm-main' });
  });

  it('two headings of the chapter with one name: the first one with a model counts; the import may repeat it', () => {
    const current = chapter([h('a', 'Úvod'), h('b', 'Úvod')], [{ headingBlockId: 'b', modelId: 'm-b' }]);
    const out = composeImport(current, content(h('x', 'Úvod'), h('y', 'Úvod')), 'replace', 't');
    // Only the first one takes over the id of `b`.
    expect((out.content as ChapterContent).blocks.map((b) => b.id)).toEqual(['b', 'y']);
    expect(out.subchapterModels).toEqual([
      { headingBlockId: 'b', modelId: 'm-b' },
      { headingBlockId: 'y', modelId: 'm-b' },
    ]);
  });

  it("two same-named headings both with a model: the first one's model is kept (the order the teacher sees)", () => {
    // DEVCR-PV-12 NIT 3 (d6).
    const current = chapter(
      [h('a', 'Úvod'), h('b', 'Úvod')],
      [
        { headingBlockId: 'a', modelId: 'm-a' },
        { headingBlockId: 'b', modelId: 'm-b' },
      ],
    );
    const out = composeImport(current, content(h('x', 'Úvod')), 'replace', 't');
    expect(out.subchapterModels).toEqual([{ headingBlockId: 'a', modelId: 'm-a' }]);
  });

  it('the name is compared exactly (no case folding) and only on level-1 headings', () => {
    const current = chapter([h('a', 'Mozkovna')], [{ headingBlockId: 'a', modelId: 'm-a' }]);
    const lower = composeImport(current, content(h('x', 'mozkovna')), 'replace', 't');
    expect(lower.subchapterModels).toEqual([]);
    const level2 = composeImport(
      current,
      content({ id: 'x', type: 'header', data: { text: 'Mozkovna', level: 2 } }),
      'replace',
      't',
    );
    expect(level2.subchapterModels).toEqual([]);
  });

  it('headingName: decodes the entities the importer writes, NFC', () => {
    expect(headingName(' <i>a</i>&nbsp;&lt;b&gt; &quot;c&quot; &#39;d&#39; &amp;amp; ')).toBe(`a <b> "c" 'd' &amp;`);
    expect(headingName('Lebká')).toBe('Lebká'.normalize('NFC'));
  });
});

describe('#388: an imported id never names another subchapter of the chapter or of its history', () => {
  it('replace over an earlier import: the heading with the model takes the own id, the others fresh ones', () => {
    // The issue's case: the own "Mozkovna" (model) and an earlier import with its "Mozkovna" (moodle-1).
    const current = chapter(
      [h('own', 'Mozkovna'), p('own-p', 'x'), h('moodle-1', 'Mozkovna'), p('moodle-2', 'y')],
      [{ headingBlockId: 'own', modelId: 'm-x' }],
    );
    const out = composeImport(current, content(h('moodle-1', 'Mozkovna'), p('moodle-2', 'z')), 'replace', 'abc123');
    expect((out.content as ChapterContent).blocks.map((b) => b.id)).toEqual(['own', 'moodle-2-abc123']);
    expect(out.subchapterModels).toEqual([{ headingBlockId: 'own', modelId: 'm-x' }]);
  });

  it('replace: ids only in older versions are taken too', () => {
    const current = chapter([h('a', 'Úvod')], []);
    const out = composeImport(
      current,
      content(h('moodle-1', 'Nové'), p('moodle-2', 'y')),
      'replace',
      't',
      new Set(['moodle-1']),
    );
    expect((out.content as ChapterContent).blocks.map((b) => b.id)).toEqual(['moodle-1-t', 'moodle-2']);
  });

  it('replace: the own id taken over never repeats in the rest of the import', () => {
    const current = chapter([h('moodle-2', 'Mozkovna')], [{ headingBlockId: 'moodle-2', modelId: 'm' }]);
    const out = composeImport(current, content(h('moodle-1', 'Mozkovna'), p('moodle-2', 'y')), 'replace', 't');
    expect((out.content as ChapterContent).blocks.map((b) => b.id)).toEqual(['moodle-2', 'moodle-2-t']);
  });

  it('append: ids only in older versions are taken too', () => {
    const current = chapter([h('a', 'Úvod')], [{ headingBlockId: 'a', modelId: 'm' }]);
    const out = composeImport(current, content(h('moodle-1', 'Nové')), 'append', 't', new Set(['moodle-1']));
    expect((out.content as ChapterContent).blocks.map((b) => b.id)).toEqual(['a', 'moodle-1-t']);
  });
});

describe('CH-040: append keeps the chapter and adds the import at the end', () => {
  it('keeps blocks and models; colliding ids of the import get the tag, the others stay', () => {
    const current = chapter(
      [h('moodle-1', 'Staré'), p('moodle-2', 'x')],
      [{ headingBlockId: 'moodle-1', modelId: 'm' }],
    );
    const out = composeImport(current, content(h('moodle-1', 'Nové'), p('moodle-3', 'y')), 'append', 'abc123');
    const blocks = (out.content as ChapterContent).blocks;
    expect(blocks.map((b) => b.id)).toEqual(['moodle-1', 'moodle-2', 'moodle-1-abc123', 'moodle-3']);
    expect(blocks.slice(0, 2)).toEqual(current.content.blocks);
    expect(out.subchapterModels).toEqual(current.subchapterModels);
  });

  it('a second collision gets a counter, ids stay within the 64-character limit', () => {
    const long = 'x'.repeat(64);
    const current = chapter([p(long, 'a'), p(`${long}`.slice(0, 60), 'b')], []);
    const out = composeImport(current, content(p(long, 'c'), p(long, 'd')), 'append', 'tag');
    const ids = (out.content as ChapterContent).blocks.map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => id.length <= 64)).toBe(true);
  });
});

describe('the target fields (IMPORT_TARGET_INCOMPLETE)', () => {
  it('none = a new chapter; all three = the target', () => {
    expect(parseTarget({ mainModelId: 'm' })).toEqual({ ok: true, value: null });
    expect(parseTarget({ targetChapterId: 'ch-1', targetVersion: '4', mode: 'append' })).toEqual({
      ok: true,
      value: { chapterId: 'ch-1', version: 4, mode: 'append' },
    });
  });

  it('one or two of them, or a bad value → 400', () => {
    const code = (f: Parameters<typeof parseTarget>[0]) => {
      const r = parseTarget(f);
      return r.ok ? null : r.error.errors?.[0];
    };
    expect(code({ mode: 'append' })).toEqual({ pointer: '/targetChapterId', code: 'IMPORT_TARGET_INCOMPLETE' });
    expect(code({ targetChapterId: 'ch-1', mode: 'append' })).toEqual({
      pointer: '/targetVersion',
      code: 'IMPORT_TARGET_INCOMPLETE',
    });
    expect(code({ targetChapterId: 'ch-1', targetVersion: '1' })).toEqual({
      pointer: '/mode',
      code: 'IMPORT_TARGET_INCOMPLETE',
    });
    expect(code({ targetChapterId: 'ch 1', targetVersion: '1', mode: 'append' })?.code).toBe('PATTERN');
    expect(code({ targetChapterId: 'ch-1', targetVersion: '1.5', mode: 'append' })?.code).toBe('INVALID_TYPE');
    expect(code({ targetChapterId: 'ch-1', targetVersion: '0', mode: 'append' })?.code).toBe('TOO_SMALL');
    expect(code({ targetChapterId: 'ch-1', targetVersion: '1', mode: 'merge' })?.code).toBe('INVALID_VALUE');
  });
});

describe('CH-041: main areas in an import', () => {
  const main = (headingBlockId: string | null) => ({
    headingBlockId,
    textureId: 't',
    areaId: headingBlockId ?? 'intro',
  });
  const current = {
    ...chapter([h('a', 'Mozkovna'), h('b', 'Obličej'), h('c', 'Jiné')], [{ headingBlockId: 'a', modelId: 'm-a' }]),
    mainAreas: [main(null), main('a'), main('b'), main('c')],
  } as ChapterDocument;

  it('a heading with a model goes before an earlier one of the same name with only a main area', () => {
    const twice = {
      ...chapter([h('a', 'Mozek'), h('b', 'Mozek')], [{ headingBlockId: 'b', modelId: 'm-b' }]),
      mainAreas: [main('a'), main('b')],
    } as ChapterDocument;
    const out = composeImport(twice, content(h('x', 'Mozek')), 'replace', 't');
    expect(out.subchapterModels).toEqual([{ headingBlockId: 'b', modelId: 'm-b' }]);
    expect(out.mainAreas).toEqual([main('b')]);
  });

  it('append changes nothing', () => {
    const out = composeImport(current, content(h('x', 'Nové')), 'append', 't');
    expect(out.mainAreas).toEqual(current.mainAreas);
  });

  it('replace keeps the introduction and the subchapters of the same name, also with only a main area', () => {
    const out = composeImport(current, content(h('x', 'Obličej'), h('y', 'Mozkovna')), 'replace', 't');
    expect((out.content as ChapterContent).blocks.map((b) => b.id)).toEqual(['b', 'a']);
    expect(out.subchapterModels).toEqual([{ headingBlockId: 'a', modelId: 'm-a' }]);
    expect(out.mainAreas).toEqual([main(null), main('a'), main('b')]);
  });
});
