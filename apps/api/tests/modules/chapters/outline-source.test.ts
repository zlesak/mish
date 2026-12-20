import { describe, expect, it } from 'vitest';
import type { ChapterContent } from '@mish/content';
import type { ChaptersService } from '../../../src/modules/chapters/chapters.service';
import { ChapterOutlineSourceImpl } from '../../../src/modules/chapters/outline-source';

// AN-5: the port analytics reads a chapter's owner and subchapters through.

const header = (id: string, level: number, text: string) => ({ id, type: 'header', data: { text, level } });
const para = (id: string) => ({ id, type: 'paragraph', data: { text: 'x' } });

describe('ChapterOutlineSourceImpl', () => {
  const content = {
    blocks: [para('p0'), header('s1', 1, 'Úvod'), para('p1'), header('h2', 2, 'Pod'), header('s2', 1, 'Kostra')],
  };
  const chapters = {
    get: async (id: string) =>
      id === 'c1' ? { ownerId: 'alice', content: content as unknown as ChapterContent } : null,
  };
  const source = new ChapterOutlineSourceImpl(chapters as unknown as ChaptersService);
  it('gives the owner and the level-1 headers (the subchapters) in order, nothing else', async () => {
    expect(await source.getOutline('c1')).toEqual({
      ownerId: 'alice',
      subchapters: [
        { id: 's1', title: 'Úvod' },
        { id: 's2', title: 'Kostra' },
      ],
    });
  });
  it('an unknown chapter is null', async () => {
    expect(await source.getOutline('nope')).toBeNull();
  });
});
