import { describe, expect, it } from 'vitest';
import { loadI18n } from '../render';
import { findingText } from '../../src/editor/findingText';
import type { ChapterContent } from '@mish/content';
import {
  checkEditor,
  hasErrors,
  mainAreasToSave,
  serverFindings,
  subchapterModelsToSave,
  subchapterTitles,
  REQUEST_ENVELOPE_BYTES,
  type EditorCheckInput,
} from '../../src/editor/findings';

const h1 = (id: string, text: string) => ({ id, type: 'header' as const, data: { text, level: 1 as const } });
const p = (id: string, text: string) => ({ id, type: 'paragraph' as const, data: { text } });
const link = (color: string) =>
  `<mark class="texture-link" data-model-id="femur" data-texture-id="mask" data-area-id="${color}">chocholík</mark>`;

const input = (over: Partial<EditorCheckInput> = {}): EditorCheckInput => ({
  title: 'Stehenní kost',
  raw: { blocks: [h1('s1', 'Hlavice'), p('p1', `Text ${link('a-choch')}.`)] },
  mainModelId: 'femur',
  subchapterModels: {},
  areas: { femur: { mask: ['a-choch'] } },
  areasReady: true,
  knownTitles: {},
  ...over,
});
const codes = (i: EditorCheckInput) => checkEditor(i).findings.map((f) => `${f.severity}:${f.code}:${f.blockId ?? ''}`);

describe('save request headroom (DEVCR-V11-6 MAJOR-2)', () => {
  const MiB = 1024 * 1024;
  /** A document of code blocks whose JSON is `bytes` long (give or take one block's framing, fixed up below). */
  const docOf = (bytes: number): ChapterContent => {
    const blocks = (chars: number) => {
      const out: ChapterContent['blocks'] = [h1('s1', 'Hlavice'), p('p1', 'Text')];
      for (let i = 0; chars > 0; i += 1, chars -= 40_000)
        out.push({ id: `c${i}`, type: 'code', data: { code: 'x'.repeat(Math.min(40_000, chars)) } });
      return out;
    };
    let chars = bytes;
    for (let i = 0; i < 4; i += 1) chars += bytes - Buffer.byteLength(JSON.stringify({ blocks: blocks(chars) }));
    return { blocks: blocks(chars) };
  };
  const wholeRequest = (content: ChapterContent) =>
    Buffer.byteLength(
      JSON.stringify({
        name: 'n'.repeat(200),
        description: 'd'.repeat(2000),
        mainModelId: 'm'.repeat(24),
        subchapterModels: Array.from({ length: 200 }, () => ({
          headingBlockId: 'h'.repeat(64),
          modelId: 'm'.repeat(24),
        })),
        version: 1_000_000,
        content,
      }),
    );

  it('a document Kontrola accepts, with the largest name, description and model list, is within the 2 MiB request', () => {
    const edge = docOf(2 * MiB - REQUEST_ENVELOPE_BYTES - 200);
    const result = checkEditor(input({ raw: edge }));
    expect(result.findings.map((f) => f.code)).not.toContain('DOCUMENT_TOO_LARGE');
    expect(result.content).not.toBeNull();
    expect(wholeRequest(edge)).toBeLessThanOrEqual(2 * MiB);
  });

  it('a document in the last 32 kB below the request limit is refused by Kontrola, not by the gateway', () => {
    const over = docOf(2 * MiB - REQUEST_ENVELOPE_BYTES + 200);
    expect(Buffer.byteLength(JSON.stringify(over))).toBeLessThan(2 * MiB);
    const result = checkEditor(input({ raw: over }));
    expect(result.findings.map((f) => f.code)).toContain('DOCUMENT_TOO_LARGE');
    expect(result.content).toBeNull();
  });
});

describe('CH-035: internal links in the Kontrola panel', () => {
  const linked = input({
    raw: {
      blocks: [
        h1('s1', 'Hlavice'),
        p('p1', 'Viz <a href="/chapters/does-not-exist">kapitola</a> a <a href="/models/m-1">model</a>.'),
      ],
    },
  });

  it('CH-035: a link to a target the lookup found missing is a warning on its block; the others are left alone', () => {
    expect(codes({ ...linked, missingTargets: new Set(['chapter:does-not-exist']) })).toContain(
      'warning:INTERNAL_LINK_MISSING:p1',
    );
    expect(
      checkEditor({ ...linked, missingTargets: new Set(['chapter:does-not-exist']) }).findings.filter(
        (f) => f.code === 'INTERNAL_LINK_MISSING',
      ),
    ).toHaveLength(1);
    // Not known (still looking, offline) is not "missing".
    expect(codes(linked).join()).not.toContain('INTERNAL_LINK_MISSING');
    expect(hasErrors(checkEditor({ ...linked, missingTargets: new Set(['chapter:does-not-exist']) }).findings)).toBe(
      false,
    );
  });
});

describe('checkEditor (the Kontrola panel)', () => {
  it('a complete chapter has no errors (warnings only)', () => {
    const result = checkEditor(input());
    expect(hasErrors(result.findings)).toBe(false);
    expect(result.content?.blocks).toHaveLength(2);
  });

  it('empty name, empty content and a link to a missing area are errors (mishappfrontend#79)', () => {
    expect(codes(input({ title: ' ' }))).toContain('error:CHAPTER_TITLE_EMPTY:');
    expect(codes(input({ raw: { blocks: [p('p1', '  ')] } }))).toContain('error:CHAPTER_CONTENT_EMPTY:');
    const missing = input({ raw: { blocks: [h1('s1', 'Hlavice'), p('p1', link('a-gone'))] } });
    expect(codes(missing)).toContain('error:AREA_LINK_MISSING:p1');
  });

  it('a missing main model is an error (CH-004, the API requires it)', () => {
    expect(codes(input({ mainModelId: null }))).toContain('error:CHAPTER_MAIN_MODEL_MISSING:');
  });

  it('while the models load, area links are not reported missing', () => {
    expect(codes(input({ areas: {}, areasReady: false }))).not.toContain('error:AREA_LINK_MISSING:p1');
    expect(codes(input({ areas: {}, areasReady: true }))).toContain('error:AREA_LINK_MISSING:p1');
  });

  it('a block the schema refuses is an error on that block, and there is no content to save', () => {
    const raw = {
      blocks: [h1('s1', 'Hlavice'), { id: 'x1', type: 'linkTool', data: {} }],
    } as unknown as ChapterContent;
    const result = checkEditor(input({ raw }));
    expect(result.content).toBeNull();
    expect(result.findings).toContainEqual({
      severity: 'error',
      code: 'BLOCK_INVALID',
      blockId: 'x1',
      params: { reason: 'unknown-block-type' },
    });
  });

  it('a deleted heading that had a model is a warning naming the heading (#50)', () => {
    const result = checkEditor(
      input({ subchapterModels: { gone: 'tibia' }, knownTitles: { gone: 'Distální <konec>' } }),
    );
    expect(result.findings).toContainEqual({
      severity: 'warning',
      code: 'SUBCHAPTER_MODEL_ORPHANED',
      blockId: 'gone',
      params: { title: 'Distální <konec>', modelId: 'tibia' },
    });
  });
});

describe('subchapter models', () => {
  const content: ChapterContent = { blocks: [h1('s1', 'Hlavice'), h1('s2', 'Tělo')] };
  it('saves only models of headings still in the document, in document order', () => {
    expect(subchapterModelsToSave(content, { s2: 'tibia', gone: 'femur', s1: 'femur' })).toEqual([
      { headingBlockId: 's1', modelId: 'femur' },
      { headingBlockId: 's2', modelId: 'tibia' },
    ]);
  });
  it('remembers subchapter titles by block id (rename keeps the id)', () => {
    expect(subchapterTitles(content)).toEqual({ s1: 'Hlavice', s2: 'Tělo' });
    expect(subchapterTitles(null)).toEqual({});
  });
});

describe('serverFindings', () => {
  it('maps field errors of a refused save onto their blocks', () => {
    const content: ChapterContent = { blocks: [h1('s1', 'A'), p('p1', 'x')] };
    expect(
      serverFindings(
        [
          { pointer: '/content/blocks/1', code: 'AREA_LINK_MISSING', params: { text: 'x', nested: { a: 1 } } },
          { pointer: '/subchapterModels', code: 'CHAPTER_TOO_MANY_MODELS', params: { max: 20 } },
        ],
        content,
      ),
    ).toEqual([
      { severity: 'error', code: 'AREA_LINK_MISSING', blockId: 'p1', params: { text: 'x' } },
      { severity: 'error', code: 'CHAPTER_TOO_MANY_MODELS', params: { max: 20 } },
    ]);
  });

  it('DEVCR-V11-5 R2-1: the server’s stored-size refusal (document-too-large on /content) is DOCUMENT_TOO_LARGE', () => {
    const content: ChapterContent = { blocks: [p('p1', 'x')] };
    expect(
      serverFindings(
        [{ pointer: '/content', code: 'CONTENT_INVALID', params: { reason: 'document-too-large' } }],
        content,
      ),
    ).toEqual([{ severity: 'error', code: 'DOCUMENT_TOO_LARGE' }]);
  });
});

describe('main areas (CH-050)', () => {
  const choch = { textureId: 'mask', areaId: 'a-choch' };

  it('saves those of existing subchapters and the introduction, in document order', () => {
    const content: ChapterContent = { blocks: [h1('s1', 'A'), h1('s2', 'B')] };
    expect(mainAreasToSave(content, { s2: choch, gone: choch, '': choch, s1: choch })).toEqual([
      { headingBlockId: null, ...choch },
      { headingBlockId: 's1', ...choch },
      { headingBlockId: 's2', ...choch },
    ]);
  });

  it('a lost area is an error once the models are read', () => {
    const lost = { mainAreas: { s1: { textureId: 'mask', areaId: 'a-gone' } } };
    expect(codes(input(lost))).toContain('error:MAIN_AREA_MISSING:s1');
    expect(codes(input({ ...lost, areasReady: false }))).not.toContain('error:MAIN_AREA_MISSING:s1');
  });

  it('a field error of an entry of mainAreas goes to its subchapter', () => {
    expect(
      serverFindings([{ pointer: '/mainAreas/1', code: 'MAIN_AREA_MISSING' }], { blocks: [] }, [
        { headingBlockId: null, ...choch },
        { headingBlockId: 's1', ...choch },
      ]),
    ).toEqual([{ severity: 'error', code: 'MAIN_AREA_MISSING', blockId: 's1' }]);
  });
});

describe('main areas taken away by a change of model (CH-050)', () => {
  it('are neither saved nor judged', () => {
    const gone = { textureId: 'mask', areaId: 'a-gone', dropped: { modelId: 'x', own: false, at: 1, name: 'A' } };
    expect(mainAreasToSave({ blocks: [h1('s1', 'A')] }, { s1: gone })).toEqual([]);
    expect(codes(input({ mainAreas: { s1: gone } }))).not.toContain('error:MAIN_AREA_MISSING:s1');
  });
});

describe('the words of the warning about pictures without an origin (CH-069)', () => {
  it('say how many there are', async () => {
    const i18n = await loadI18n();
    const t = i18n.getFixedT(null, 'chapters');
    const words = findingText(
      t,
      { severity: 'warning', code: 'IMAGE_CREDIT_MISSING', params: { count: 7 } },
      () => '',
      () => '',
    );
    expect(words).toContain('7');
  });
});
