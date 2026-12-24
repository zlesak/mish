// The invisible characters of a pasted text are listed where packages can't share the list: comparing open answers
// (packages/quiz-core/src/shared/text.ts) and the searches (@mish/content, the combo box and the select dialog of
// @mish/ui, the combobox of the viewer, the guides of the shell, the length of a student search in @mish/access). A
// search also drops every combining mark, the diacritics.
// The modules are imported by path at run time only, so the typecheck of this package stays within its own files.
import { beforeAll, describe, expect, it } from 'vitest';
import { inRepo } from '../src/repo';

type Fold = (text: string) => string;

let withoutInvisible: Fold;
let foldSearchChar: Fold;
let normalizeSearchText: Fold;
let normalizeText: Fold;
let foldViewer: Fold;
let foldGuide: Fold;
let studentQueryLength: (query: string) => number;

const load = async (file: string): Promise<Record<string, Fold>> =>
  (await import(/* @vite-ignore */ inRepo(file))) as Record<string, Fold>;

beforeAll(async () => {
  withoutInvisible = (await load('packages/quiz-core/src/shared/text.ts'))['withoutInvisible']!;
  const content = await load('packages/content/src/text/normalize.ts');
  foldSearchChar = content['foldSearchChar']!;
  // As normalizeSearchText (src/text/index.ts) does.
  const withMap = content['normalizeWithMap'] as unknown as (text: string) => { text: string };
  normalizeSearchText = (text) => withMap(text).text;
  normalizeText = (await load('packages/ui/src/internal/normalize.ts'))['normalizeText']!;
  foldViewer = (await load('packages/3d-viewer/src/react/foldSearch.ts'))['foldSearch']!;
  foldGuide = (await load('apps/shell/src/docs/guide.ts'))['fold']!;
  const query = await load('packages/access/src/student-query.ts');
  studentQueryLength = query['studentQueryLength'] as unknown as (q: string) => number;
});

const MARKS_ONLY = /^\p{M}+$/u;
const hex = (code: number) => `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;

/**
 * What comparing open answers drops, spelled out: U+034F is a combining mark, which every search drops anyway, so only
 * a list of its own shows that comparing still drops it.
 */
const INVISIBLE = [
  [0x00ad],
  [0x034f],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x2064],
  [0x2066, 0x2069],
  [0xfeff],
].flatMap(([from, to = from]) => Array.from({ length: to! - from! + 1 }, (_, i) => hex(from! + i)));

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

describe('comparing open answers drops the invisible characters', () => {
  it('exactly the listed ones', () => {
    const dropped: string[] = [];
    for (let code = 0; code <= 0x10ffff; code++)
      if (withoutInvisible(String.fromCodePoint(code)) === '') dropped.push(hex(code));
    expect(dropped).toEqual(INVISIBLE);
  });
});

describe('the searches drop the invisible characters that comparing open answers drops', () => {
  it('the search of @mish/content', () => {
    expect(differences((char) => foldSearchChar(char) === '')).toEqual([]);
  });

  it('the combo box of @mish/ui', () => {
    expect(differences((char) => normalizeText(`a${char}b`) === 'ab')).toEqual([]);
  });

  it('the combobox of the viewer', () => {
    expect(differences((char) => foldViewer(`a${char}b`) === 'ab')).toEqual([]);
  });

  it('the search of the guides', () => {
    expect(differences((char) => foldGuide(`a${char}b`) === 'ab')).toEqual([]);
  });

  it('the length of a student search, as the server measures it over the search of @mish/content', () => {
    const differs: string[] = [];
    for (let code = 0; code <= 0x10ffff; code++) {
      const query = `ab${String.fromCodePoint(code)}c`;
      if (studentQueryLength(query) !== [...normalizeSearchText(query.trim())].length) differs.push(hex(code));
    }
    expect(differs).toEqual([]);
  });
});
