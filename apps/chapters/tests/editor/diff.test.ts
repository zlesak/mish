import { describe, expect, it } from 'vitest';
import type { ChapterContent } from '@mish/content';
import { diffBySubchapter, lineDiff } from '../../src/editor/diff';

const h1 = (id: string, text: string) => ({ id, type: 'header' as const, data: { text, level: 1 as const } });
const p = (id: string, text: string) => ({ id, type: 'paragraph' as const, data: { text } });
const doc = (...blocks: ChapterContent['blocks']): ChapterContent => ({ blocks });

describe('lineDiff (a simple LCS line diff, no library)', () => {
  it('keeps common lines, marks the rest removed (only in a) or added (only in b), in order', () => {
    expect(lineDiff(['a', 'b', 'c'], ['a', 'x', 'c', 'd'])).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'removed', text: 'b' },
      { kind: 'added', text: 'x' },
      { kind: 'same', text: 'c' },
      { kind: 'added', text: 'd' },
    ]);
    expect(lineDiff([], ['a'])).toEqual([{ kind: 'added', text: 'a' }]);
    expect(lineDiff(['a'], [])).toEqual([{ kind: 'removed', text: 'a' }]);
    expect(lineDiff(['a'], ['a'])).toEqual([{ kind: 'same', text: 'a' }]);
  });

  it('a very large pair does not run the quadratic table: everything removed, then everything added', () => {
    const a = Array.from({ length: 2000 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 2000 }, (_, i) => `b${i}`);
    const out = lineDiff(a, b);
    expect(out).toHaveLength(4000);
    expect(out[0]).toEqual({ kind: 'removed', text: 'a0' });
    expect(out[3999]).toEqual({ kind: 'added', text: 'b1999' });
  });
});

describe('diffBySubchapter (the conflict dialog: my text vs the saved version, per subchapter)', () => {
  it('only changed subchapters, each with its title; the introduction too; inline markup is reduced to text', () => {
    const mine = doc(
      p('i1', 'Úvod <b>beze</b> změny'),
      h1('s1', 'Hlavice'),
      p('p1', 'Moje věta'),
      h1('s2', 'Tělo'),
      p('p2', 'Stejné'),
    );
    const theirs = doc(
      p('i1', 'Úvod beze změny'),
      h1('s1', 'Hlavice'),
      p('p1', 'Jejich věta'),
      h1('s2', 'Tělo'),
      p('p2', 'Stejné'),
    );
    expect(diffBySubchapter(mine, theirs)).toEqual([
      {
        id: 's1',
        title: 'Hlavice',
        lines: [
          { kind: 'same', text: 'Hlavice' },
          { kind: 'removed', text: 'Moje věta' },
          { kind: 'added', text: 'Jejich věta' },
        ],
      },
    ]);
  });

  it('a subchapter only in one version is all removed or all added; the saved order first, mine-only after', () => {
    const mine = doc(p('i1', 'Úvod'), h1('s1', 'Hlavice'), p('p1', 'A'), h1('mine', 'Moje nová'), p('m', 'M'));
    const theirs = doc(p('i1', 'Jiný úvod'), h1('s1', 'Hlavice'), p('p1', 'A'), h1('theirs', 'Jejich nová'));
    expect(diffBySubchapter(mine, theirs)).toEqual([
      {
        id: null,
        title: null,
        lines: [
          { kind: 'removed', text: 'Úvod' },
          { kind: 'added', text: 'Jiný úvod' },
        ],
      },
      { id: 'theirs', title: 'Jejich nová', lines: [{ kind: 'added', text: 'Jejich nová' }] },
      {
        id: 'mine',
        title: 'Moje nová',
        lines: [
          { kind: 'removed', text: 'Moje nová' },
          { kind: 'removed', text: 'M' },
        ],
      },
    ]);
  });

  it('the same text → no differences', () => {
    const same = doc(p('i1', 'Úvod'), h1('s1', 'Hlavice'));
    expect(diffBySubchapter(same, same)).toEqual([]);
  });
});

describe('diffBySubchapter and the origin of a picture (CH-069)', () => {
  const picture = (author: string) => ({
    id: 'i1',
    type: 'image' as const,
    data: { file: { imageId: 'a'.repeat(24) }, alt: 'Lebka', caption: '', credit: { author } },
  });

  it('a change of the origin alone is a difference', () => {
    const [changed] = diffBySubchapter(doc(picture('Jan')), doc(picture('Eva')), (credit) => [`A: ${credit.author}`]);
    expect(changed!.lines).toEqual([
      { kind: 'same', text: 'Lebka' },
      { kind: 'removed', text: 'A: Jan' },
      { kind: 'added', text: 'A: Eva' },
    ]);
  });
});
