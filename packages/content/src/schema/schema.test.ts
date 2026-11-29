import { describe, expect, expectTypeOf, it } from 'vitest';
import type * as z from 'zod/mini';
import legacy from '../test/fixtures/legacy-chapter.json' with { type: 'json' };
import { PNG_1PX } from '../test/docs.js';
import { describeScaling, MAX_GROWTH_4N, measureScaling } from '../test/scaling.js';
import type { ChapterContent } from '../types.js';
import { chapterContentSchema, CONTENT_LIMITS, MAX_CONTENT_ERRORS, parseContent, parseContentJson } from './index.js';

const valid = {
  time: 1764300000000,
  version: '2.31.0',
  blocks: [
    { id: 'h1a', type: 'header', data: { text: 'Lebka', level: 1 } },
    { id: 'p1', type: 'paragraph', data: { text: '<b>Kosti</b> lebky<script>alert(1)</script>' } },
    {
      id: 'l1',
      type: 'list',
      data: {
        style: 'ordered',
        meta: { start: 2, counterType: 'lower-roman' },
        items: [{ content: 'a', meta: {}, items: [{ content: '<i>b</i>', items: [] }] }],
      },
    },
    { id: 'q1', type: 'quote', data: { text: 'Citát', caption: 'Autor', alignment: 'left' } },
    { id: 't1', type: 'table', data: { withHeadings: true, content: [['A', 'B']], caption: 'Popisek' } },
    { id: 'c1', type: 'code', data: { code: '<b>not html</b>' } },
    { id: 'i1', type: 'image', data: { file: { url: PNG_1PX }, alt: 'Lebka zepředu', caption: '', stretched: false } },
    { id: 'u1', type: 'unconverted', data: { origin: 'moodle', text: 'Interaktivní prvek H5P' } },
  ],
};

describe('chapterContentSchema / parseContent', () => {
  it('the parsed type is exactly ChapterContent', () => {
    expectTypeOf<z.output<typeof chapterContentSchema>>().toEqualTypeOf<ChapterContent>();
  });

  it('accepts every v1 block type and sanitizes inline HTML, not code', () => {
    const result = parseContent(valid);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.content.blocks).toHaveLength(8);
    expect(result.content.blocks[1]).toEqual({ id: 'p1', type: 'paragraph', data: { text: '<b>Kosti</b> lebky' } });
    expect(result.content.blocks[5]).toEqual({ id: 'c1', type: 'code', data: { code: '<b>not html</b>' } });
  });

  it('drops unknown keys', () => {
    const result = parseContent({
      blocks: [{ id: 'a', type: 'paragraph', data: { text: 'x', html: '<x>' }, tunes: {} }],
      x: 1,
    });
    expect(result).toEqual({ ok: true, content: { blocks: [{ id: 'a', type: 'paragraph', data: { text: 'x' } }] } });
  });

  it.each([
    [
      'unknown block type (linkTool, R33)',
      { blocks: [{ id: 'a', type: 'linkTool', data: { link: 'https://x' } }] },
      '/blocks/0/type',
      'unknown-block-type',
    ],
    [
      'header level 5',
      { blocks: [{ id: 'a', type: 'header', data: { text: 'x', level: 5 } }] },
      '/blocks/0/data/level',
      'invalid-value',
    ],
    [
      'image without alt',
      { blocks: [{ id: 'a', type: 'image', data: { file: { url: PNG_1PX }, caption: '' } }] },
      '/blocks/0/data/alt',
      'invalid-type',
    ],
    [
      'image from a URL',
      {
        blocks: [
          { id: 'a', type: 'image', data: { file: { url: 'https://evil.example/x.png' }, alt: '', caption: '' } },
        ],
      },
      '/blocks/0/data/file/url',
      'image-not-data-url',
    ],
    [
      'SVG image',
      {
        blocks: [
          {
            id: 'a',
            type: 'image',
            data: { file: { url: 'data:image/svg+xml;base64,PHN2Zz4=' }, alt: '', caption: '' },
          },
        ],
      },
      '/blocks/0/data/file/url',
      // M2-11 (D2): an SVG is stored only in the canonical whitelisted form; `<svg>` alone is not it.
      'image-unsafe-svg',
    ],
    [
      'SVG with the canonical prefix but a hostile body (server-only whitelist, F7)',
      {
        blocks: [
          {
            id: 'a',
            type: 'image',
            data: {
              file: {
                url: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIG9ubG9hZD0iYWxlcnQoMSkiPjxyZWN0IHdpZHRoPSIxIi8+PC9zdmc+',
              },
              alt: '',
              caption: '',
            },
          },
        ],
      },
      '/blocks/0/data/file/url',
      'image-unsafe-svg',
    ],
    [
      'duplicate block id',
      {
        blocks: [
          { id: 'a', type: 'paragraph', data: { text: 'x' } },
          { id: 'a', type: 'paragraph', data: { text: 'y' } },
        ],
      },
      '/blocks/1/id',
      'duplicate-id',
    ],
    [
      'block id with markup',
      { blocks: [{ id: '"><x', type: 'paragraph', data: { text: 'x' } }] },
      '/blocks/0/id',
      'invalid-format',
    ],
    [
      'text too long',
      { blocks: [{ id: 'a', type: 'paragraph', data: { text: 'x'.repeat(CONTENT_LIMITS.inline + 1) } }] },
      '/blocks/0/data/text',
      'too-big',
    ],
    ['no blocks array', { blocks: 'x' }, '/blocks', 'invalid-type'],
  ])('%s → CONTENT_INVALID at %s', (_name, input, pointer, reason) => {
    const result = parseContent(input);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toContainEqual({ code: 'CONTENT_INVALID', pointer, params: { reason } });
  });

  it('limits nesting of lists', () => {
    let items: unknown[] = [];
    for (let i = 0; i < CONTENT_LIMITS.listDepth + 1; i += 1) items = [{ content: 'x', items }];
    const result = parseContent({ blocks: [{ id: 'a', type: 'list', data: { style: 'unordered', items } }] });
    expect(result.ok).toBe(false);
  });

  it('reports at most MAX_CONTENT_ERRORS errors', () => {
    const blocks = Array.from({ length: 50 }, (_, i) => ({ id: `b${i}`, type: 'linkTool', data: {} }));
    const result = parseContent({ blocks });
    expect(result.ok || result.errors.length).toBe(MAX_CONTENT_ERRORS);
  });

  it('parseContentJson: invalid JSON points at the root', () => {
    expect(parseContentJson('{"blocks":')).toEqual({
      ok: false,
      errors: [{ code: 'CONTENT_INVALID', pointer: '', params: { reason: 'invalid-json' } }],
    });
    expect(parseContentJson('{"blocks":[]}')).toEqual({ ok: true, content: { blocks: [] } });
  });

  it('an old-system document fails only where v1 is stricter (alt is required)', () => {
    const result = parseContent(legacy);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(new Set(result.errors.map((e) => e.params.reason))).toEqual(new Set(['invalid-type']));
    expect(result.errors.every((e) => /^\/blocks\/\d+\/data\/alt$/.test(e.pointer))).toBe(true);
  });

  it('pointer is a JSON Pointer into the document (RFC 6901)', () => {
    const result = parseContent({ blocks: [{ id: 'a', type: 'paragraph', data: { text: 1 } }] });
    expect(!result.ok && result.errors[0]!.pointer).toBe('/blocks/0/data/text');
  });
});

// DEVCR-M2-2 round 2
describe('document budget (MINOR-3) and parse cost (MINOR-1)', () => {
  it('a document over CONTENT_LIMITS.documentBytes is refused at the root', () => {
    const big = { blocks: [{ id: 'a', type: 'code', data: { code: 'x'.repeat(CONTENT_LIMITS.code) } }] };
    const many = {
      ...big,
      blocks: Array.from({ length: Math.ceil(CONTENT_LIMITS.documentBytes / CONTENT_LIMITS.code) + 1 }, (_, i) => ({
        ...big.blocks[0]!,
        id: `b${i}`,
      })),
    };
    const error = {
      ok: false,
      errors: [{ code: 'CONTENT_INVALID', pointer: '', params: { reason: 'document-too-large' } }],
    };
    expect(parseContent(many)).toEqual(error);
    expect(parseContentJson(JSON.stringify(many))).toEqual(error);
    expect(parseContent(big).ok).toBe(true);
  });

  it('parse cost grows linearly with the document (1.25 → 5 MB of limit-sized hostile fields)', () => {
    // Growth, not milliseconds (test/scaling.ts): CI ran this 5 MB case in 5.8 s with linear code (run 46212192039).
    // Fields are capped at CONTENT_LIMITS.inline, so the document grows by its number of fields; per-document work
    // repeated per block (e.g. measuring the whole document again for every block) would grow ~16×.
    const text = '<span>'.repeat(Math.floor(CONTENT_LIMITS.inline / 6));
    const json = new Map(
      [62, 248].map((n) => [
        n,
        JSON.stringify({
          blocks: Array.from({ length: n }, (_, i) => ({ id: `p${i}`, type: 'paragraph', data: { text } })),
        }),
      ]),
    );
    expect(parseContentJson(json.get(248)!).ok).toBe(true);
    const scaling = measureScaling((n) => parseContentJson(json.get(n)!), 62, 3);
    console.info(
      describeScaling(`parseContentJson (${(json.get(248)!.length / 1e6).toFixed(1)} MB at 4n)`, 62, scaling),
    );
    expect(scaling.growth).toBeLessThan(MAX_GROWTH_4N);
    expect(scaling.large).toBeLessThan(60_000); // sanity ceiling only
  }, 300_000);
});
