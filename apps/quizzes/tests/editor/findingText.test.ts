import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import cs from '../../../../packages/i18n/locales/cs/quiz-editor.json' with { type: 'json' };
import en from '../../../../packages/i18n/locales/en/quiz-editor.json' with { type: 'json' };
import { FINDING_CODES, findingText } from '../../src/editor/findingText';

const core = (file: string) =>
  readFileSync(path.resolve(import.meta.dirname, '../../../../packages/quiz-core/src', file), 'utf8');

/** Every code quiz-core can report: the literal ones, and the `PREFIX_EMPTY` / `PREFIX_TOO_LONG` pairs of its `text()` helper. */
function coreCodes(): string[] {
  const sources = core('validate/index.ts') + core('publish/index.ts');
  const literal = [...sources.matchAll(/'((?:[A-Z][A-Z0-9]*_)+[A-Z0-9]+)'/g)].map((m) => m[1]!);
  const prefixes = [...sources.matchAll(/text\(push, [^\n]*?, '([A-Z_]+)', L\./g)].map((m) => m[1]!);
  return [
    ...new Set([
      ...literal.filter((code) => !prefixes.includes(code)),
      ...prefixes.flatMap((p) => [`${p}_EMPTY`, `${p}_TOO_LONG`]),
    ]),
  ].filter(
    // Not finding codes: the list of question types and the id pattern constants.
    (code) => !/^(SINGLE_CHOICE|MULTIPLE_CHOICE|OPEN_TEXT|TEXTURE_CLICK)$/.test(code),
  );
}

describe('every finding of quiz-core has a text in the editor', () => {
  const codes = coreCodes();

  it('the scan finds the codes (a broken scan would test nothing)', () => {
    expect(codes.length).toBeGreaterThan(35);
    expect(codes).toContain('QUESTION_TEXT_EMPTY');
    expect(codes).toContain('MODEL_NOT_PUBLISHED');
  });

  it.each(codes)('%s has a cs and an en sentence and is handled by findingText', (code) => {
    expect(FINDING_CODES).toContain(code);
    for (const catalog of [cs, en] as { findings: Record<string, string> }[]) {
      expect(catalog.findings[code], code).toBeTruthy();
    }
  });

  it('findingText gives the catalogue key for a known code and the generic sentence for an unknown one', () => {
    const t = ((key: string) => key) as never;
    expect(findingText(t, { code: 'KEY_ITEM_MISSING' })).toBe('quiz-editor:findings.KEY_ITEM_MISSING');
    expect(findingText(t, { code: 'SOMETHING_NEW' })).toBe('quiz-editor:findings.UNKNOWN');
  });
});

describe('every finding has the words of its kind (#867)', () => {
  it.each([cs, en] as { check: { kind: string } }[])('a select arm per code', ({ check }) => {
    for (const code of FINDING_CODES) expect(check.kind, code).toContain(` ${code} {`);
  });
});
