import { beforeAll, describe, expect, it } from 'vitest';
import { createI18n, type I18n, type UiLanguage } from '@mish/i18n';
import { notConverted, skippedText } from '../../src/import/skippedText';

// Every summary code of the import (docs/runbooks/local-stack.md) has a catalogue text in cs and en, with no raw ICU
// left, also with missing params; an unknown code gets the generic text.
const CODES = [
  'MISSING_HTML',
  'HTML_TOO_LARGE',
  'HTML_TOO_COMPLEX',
  'UNSUPPORTED_ELEMENT',
  'MISSING_IMAGE',
  'EXTERNAL_IMAGE',
  'IMAGE_UNSUPPORTED_TYPE',
  'IMAGE_TOO_LARGE',
  'IMAGE_INVALID',
  'SVG_SANITIZED',
  'SVG_REJECTED',
  'ARCHIVE_LINK',
  'IMAGE_IN_INLINE',
  'TEXT_TRUNCATED',
  'CONTENT_LIMIT',
  'SUBCHAPTER_LIMIT',
  'MORE_SKIPPED',
  'MAIN_AREAS_DROPPED',
];

describe('skippedText', () => {
  const languages: Record<string, I18n> = {};
  beforeAll(async () => {
    for (const lng of ['cs', 'en'] as UiLanguage[])
      languages[lng] = await createI18n({ namespaces: ['chapters'], language: lng });
  });

  it.each(['cs', 'en'])('%s: every code has its own text, with and without params', (lng) => {
    const t = languages[lng]!.getFixedT(lng, 'chapters');
    const other = skippedText(t, { code: 'NEW_CODE' });
    for (const code of CODES) {
      for (const params of [undefined, { count: 3, maxMegabytes: 2, element: 'video', src: 'a.mp4', type: 'bmp' }]) {
        const text = skippedText(t, { code, ...(params ? { params } : {}) });
        expect(text, code).not.toMatch(/[{}]|import\.skipped/);
        expect(text, code).not.toBe(other);
      }
    }
  });

  it('values from the server are arguments, never markup; SVG_SANITIZED counts as converted', async () => {
    const t = languages['cs']!.getFixedT('cs', 'chapters');
    expect(skippedText(t, { code: 'EXTERNAL_IMAGE', params: { src: '<img src=x onerror=alert(1)>' } })).toContain(
      '<img src=x onerror=alert(1)>',
    );
    expect(notConverted([{ code: 'SVG_SANITIZED' }, { code: 'MISSING_IMAGE' }])).toEqual([{ code: 'MISSING_IMAGE' }]);
  });

  it('a page that did not fit is told apart from the rest being cut off', () => {
    const t = languages['cs']!.getFixedT('cs', 'chapters');
    const page = skippedText(t, { code: 'CONTENT_LIMIT', params: { reason: 'document' } });
    expect(page).toBe('Stránka se nevešla do limitu velikosti kapitoly');
    expect(skippedText(t, { code: 'CONTENT_LIMIT', params: { reason: 'blocks' } })).not.toBe(page);
  });

  it('MAIN_AREAS_DROPPED does not claim that no subchapter has the same name (two may share it)', () => {
    const t = languages['cs']!.getFixedT('cs', 'chapters');
    expect(skippedText(t, { code: 'MAIN_AREAS_DROPPED', params: { count: 1 } })).not.toMatch(/stejn/);
  });
});
