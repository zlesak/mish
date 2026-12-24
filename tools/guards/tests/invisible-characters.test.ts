// The invisible characters of a pasted text are listed where packages can't share the list: comparing open answers
// (packages/quiz-core/src/shared/text.ts), the search (packages/content/src/text/normalize.ts) and the combo box of the
// filter bar (packages/ui/src/internal/normalize.ts). A search also drops every combining mark, the diacritics.
// The modules are imported by path at run time only, so the typecheck of this package stays within its own files.
import { beforeAll, describe, expect, it } from 'vitest';
import { inRepo } from '../src/repo';

type Fold = (text: string) => string;

let withoutInvisible: Fold;
let foldSearchChar: Fold;
let normalizeText: Fold;

const load = async (file: string): Promise<Record<string, Fold>> =>
  (await import(/* @vite-ignore */ inRepo(file))) as Record<string, Fold>;

beforeAll(async () => {
  withoutInvisible = (await load('packages/quiz-core/src/shared/text.ts'))['withoutInvisible']!;
  foldSearchChar = (await load('packages/content/src/text/normalize.ts'))['foldSearchChar']!;
  normalizeText = (await load('packages/ui/src/internal/normalize.ts'))['normalizeText']!;
});

const MARKS_ONLY = /^\p{M}+$/u;
const hex = (code: number) => `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;

/** Code points where `drops` differs from "invisible in an open answer, or a combining mark". */
function differences(drops: (char: string) => boolean): string[] {
  const out: string[] = [];
  for (let code = 0; code <= 0x10ffff; code++) {
    const char = String.fromCodePoint(code);
    const expected = withoutInvisible(char) === '' || MARKS_ONLY.test(char.normalize('NFD'));
    if (drops(char) !== expected) out.push(hex(code));
  }
  return out;
}

describe('the searches drop the invisible characters that comparing open answers drops', () => {
  it('the search of @mish/content', () => {
    expect(differences((char) => foldSearchChar(char) === '')).toEqual([]);
  });

  it('the combo box of @mish/ui', () => {
    expect(differences((char) => normalizeText(`a${char}b`) === 'ab')).toEqual([]);
  });
});
