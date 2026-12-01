import { describe, expect, it } from 'vitest';
import type { ChapterContent } from '@mish/content';
import {
  checkEditor,
  hasErrors,
  serverFindings,
  subchapterModelsToSave,
  subchapterTitles,
  type EditorCheckInput,
} from './findings';

const h1 = (id: string, text: string) => ({ id, type: 'header' as const, data: { text, level: 1 as const } });
const p = (id: string, text: string) => ({ id, type: 'paragraph' as const, data: { text } });
const link = (color: string) =>
  `<mark class="texture-link" data-model-id="femur" data-texture-id="mask" data-color="${color}">chocholík</mark>`;

const input = (over: Partial<EditorCheckInput> = {}): EditorCheckInput => ({
  title: 'Stehenní kost',
  raw: { blocks: [h1('s1', 'Hlavice'), p('p1', `Text ${link('#ff0000')}.`)] },
  mainModelId: 'femur',
  subchapterModels: {},
  areas: { femur: { mask: ['#ff0000'] } },
  areasReady: true,
  knownTitles: {},
  ...over,
});
const codes = (i: EditorCheckInput) => checkEditor(i).findings.map((f) => `${f.severity}:${f.code}:${f.blockId ?? ''}`);

describe('checkEditor (the Kontrola panel)', () => {
  it('a complete chapter has no errors (warnings only)', () => {
    const result = checkEditor(input());
    expect(hasErrors(result.findings)).toBe(false);
    expect(result.content?.blocks).toHaveLength(2);
  });

  it('empty name, empty content and a link to a missing area are errors (mishappfrontend#79)', () => {
    expect(codes(input({ title: ' ' }))).toContain('error:CHAPTER_TITLE_EMPTY:');
    expect(codes(input({ raw: { blocks: [p('p1', '  ')] } }))).toContain('error:CHAPTER_CONTENT_EMPTY:');
    const missing = input({ raw: { blocks: [h1('s1', 'Hlavice'), p('p1', link('#0000ff'))] } });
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
