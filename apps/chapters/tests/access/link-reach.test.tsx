// @vitest-environment jsdom
// CH-070: who the linked chapters are compared for, and which links are asked about.
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ChapterAccessGrant } from '@mish/api-client/chapters';
import type { ChapterContent } from '@mish/content';
import { linkReaders, useRestrictedTargets } from '../../src/access/link-reach';
import { DEFAULT_CHOICE } from '../../src/access/publish-choice';
import { hasUnjudgedTargets, MAX_TARGET_LOOKUPS } from '../../src/editor/useLinkTargets';

const asked = vi.hoisted(() => vi.fn());
vi.mock('@mish/api-client/chapters', () => ({
  useGetChapterLinkReach: asked,
  getChapterSummary: vi.fn(),
}));

const grant = (target: ChapterAccessGrant['target'], validTo: string | null = null): ChapterAccessGrant => ({
  id: 'x',
  chapterId: 'c1',
  target,
  validFrom: null,
  validTo,
  origin: { type: 'direct' },
  active: true,
  creatorId: 'a',
  created: '2026-01-01T00:00:00.000Z',
});
const doc = (...hrefs: string[]): ChapterContent => ({
  blocks: [{ id: 'p1', type: 'paragraph', data: { text: hrefs.map((h) => `<a href="${h}">odkaz</a>`).join(' ') } }],
});

describe('CH-070: the readers the links are compared for', () => {
  it('leaves out grants that are over', () => {
    const over = '2020-01-01T00:00:00.000Z';
    expect(
      linkReaders([grant({ type: 'group', groupId: 'old' }, over), grant({ type: 'all-authenticated' }, over)]),
    ).toEqual({ everybody: false, students: false, groupIds: [] });
  });

  it('adds the groups and students being chosen for publishing', () => {
    const choice = { ...DEFAULT_CHOICE, audience: 'selected' as const, groups: [{ id: 'g2', name: 'B' }] };
    expect(linkReaders([grant({ type: 'group', groupId: 'g1' })], choice).groupIds).toEqual(['g1', 'g2']);
    expect(linkReaders([], { ...choice, students: [{ id: 'erik', name: 'Erik' }] }).students).toBe(true);
  });

  it("counts a single student's grant as students", () => {
    expect(linkReaders([grant({ type: 'user', userId: 'bart' })])).toEqual({
      everybody: false,
      students: true,
      groupIds: [],
    });
  });

  it('does not ask about a link of the chapter to itself, and says it is being read', async () => {
    asked.mockReturnValue({ data: undefined, isPending: true });
    const content = doc('/chapters/own', '/chapters/other');
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
    );
    const readers = { everybody: true, students: false, groupIds: [] };
    const { result } = renderHook(() => useRestrictedTargets(content, readers, 'own'), { wrapper });
    await waitFor(() => expect(result.current.pending).toBe(true));
    expect(asked.mock.calls.at(-1)![0].chapterId).toEqual(['other']);
  });

  it('knows when links of all kinds together are past the cap', () => {
    const links = (n: number) =>
      doc(...Array.from({ length: n }, (_, i) => `/${i % 2 ? 'models' : 'chapters'}/id${i}`));
    expect(hasUnjudgedTargets(links(MAX_TARGET_LOOKUPS))).toBe(false);
    expect(hasUnjudgedTargets(links(MAX_TARGET_LOOKUPS + 1))).toBe(true);
  });
});
