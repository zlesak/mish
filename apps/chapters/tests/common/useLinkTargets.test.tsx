// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@mish/api-client';
import type { ChapterContent } from '@mish/content';
import { distinctTargets, MAX_TARGET_LOOKUPS, useTargetStates } from '../../src/common/useLinkTargets';

const lookups = vi.hoisted(() => ({ chapter: vi.fn(), model: vi.fn(), quiz: vi.fn() }));
vi.mock('@mish/api-client/chapters', () => ({ getChapterSummary: lookups.chapter }));
vi.mock('@mish/api-client/models', () => ({ getModelSummary: lookups.model }));
vi.mock('@mish/api-client/quizzes', () => ({ getQuizSummary: lookups.quiz }));

const problem = (status: number) => new ApiError({ type: 'x', title: 'x', status, code: 'NOT_FOUND' });
const doc = (...hrefs: string[]): ChapterContent => ({
  blocks: [{ id: 'p1', type: 'paragraph', data: { text: hrefs.map((h) => `<a href="${h}">odkaz</a>`).join(' ') } }],
});
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);

describe('CH-035: the lookup of internal link targets', () => {
  it('CH-035: a 404 means missing; found, a server error and "still looking" are not judged missing', async () => {
    lookups.chapter.mockImplementation(async (id: string) => {
      if (id === 'gone') throw problem(404);
      if (id === 'broken') throw problem(500);
      return { id };
    });
    lookups.model.mockResolvedValue({ id: 'm-1' });
    lookups.quiz.mockRejectedValue(problem(404));
    const content = doc(
      '/chapters/gone',
      '/chapters/here',
      '/chapters/broken',
      '/models/m-1',
      '/quizzes/q-1',
      'https://example.org',
    );
    const { result } = renderHook(() => useTargetStates(content).missing, { wrapper });
    expect([...result.current]).toEqual([]);
    await waitFor(() => expect([...result.current].sort()).toEqual(['chapter:gone', 'quiz:q-1']));
  });

  it('CH-070: a target that is a draft is told apart from a published and a missing one', async () => {
    lookups.chapter.mockImplementation(async (id: string) => {
      if (id === 'gone') throw problem(404);
      return { id, state: id === 'draft' ? 'draft' : 'published' };
    });
    const content = doc('/chapters/draft', '/chapters/open', '/chapters/gone');
    const { result } = renderHook(() => useTargetStates(content), { wrapper });
    await waitFor(() => expect([...result.current.draft]).toEqual(['chapter:draft']));
    await waitFor(() => expect([...result.current.missing]).toEqual(['chapter:gone']));
  });

  it('CH-070: a draft chapter linking to itself is not told that students will not see the link', async () => {
    lookups.chapter.mockImplementation(async (id: string) => ({ id, state: 'draft' }));
    const content = doc('/chapters/own', '/chapters/other');
    const { result } = renderHook(() => useTargetStates(content, 'own'), { wrapper });
    await waitFor(() => expect([...result.current.draft]).toEqual(['chapter:other']));
  });

  it('CH-035: each target is asked once however often it is linked, and never past the cap', () => {
    const many = Array.from({ length: MAX_TARGET_LOOKUPS + 10 }, (_, i) => `/chapters/c${i}`);
    expect(distinctTargets(doc('/chapters/a', '/chapters/a', '/models/a'))).toEqual([
      { kind: 'chapter', id: 'a' },
      { kind: 'model', id: 'a' },
    ]);
    expect(distinctTargets(doc(...many))).toHaveLength(MAX_TARGET_LOOKUPS);
    expect(distinctTargets(null)).toEqual([]);
  });
});
