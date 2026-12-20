import { describe, expect, it } from 'vitest';
import type { ChapterAccessGrant } from '@mish/api-client/chapters';
import { isRemovable, needsGrantWarning } from '../../src/reader/access-grants';

const grant = (patch: Partial<ChapterAccessGrant> = {}): ChapterAccessGrant => ({
  id: 'g1',
  chapterId: 'c1',
  target: { type: 'all-authenticated' },
  origin: { type: 'direct' },
  active: true,
  ...patch,
});

describe('access grant helpers (CRS-016…019: the page decides nothing, the server does)', () => {
  it('only a direct grant is removable here; one inherited from a course is not', () => {
    expect(isRemovable(grant())).toBe(true);
    expect(isRemovable(grant({ origin: { type: 'course', courseId: 'k1' } }))).toBe(false);
  });

  it('warns about a published chapter without an active grant, not about a draft or a reached chapter', () => {
    expect(needsGrantWarning('published', [])).toBe(true);
    expect(needsGrantWarning('published', [grant({ active: false })])).toBe(true);
    expect(needsGrantWarning('published', [grant({ active: false }), grant({ id: 'g2' })])).toBe(false);
    expect(needsGrantWarning('draft', [])).toBe(false);
  });
});
