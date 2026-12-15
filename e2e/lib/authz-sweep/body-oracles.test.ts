import { describe, expect, it } from 'vitest';
import {
  chapterIdsIn,
  comparePairs,
  differences,
  heatmapProblems,
  overviewProblems,
  reachProblems,
  studyImpactProblems,
} from './body-oracles';
import { RateLimiter } from './client';

const notFound = (instance: string, extra: Record<string, string> = {}) => ({
  status: 404,
  headers: { 'content-type': 'application/problem+json', date: instance, 'x-request-id': instance, ...extra },
  body: JSON.stringify({ type: '/problems/not-found', status: 404, code: 'NOT_FOUND', instance }),
});

describe('D7 and same-answer comparisons', () => {
  it('ignores what names the request, sees what names the object', () => {
    expect(differences(notFound('a'), notFound('b'))).toEqual([]);
    expect(differences(notFound('a'), notFound('b', { 'x-owner': 'alice' }))).toHaveLength(1);
    expect(
      differences(notFound('a'), { ...notFound('b'), body: '{"code":"NOT_FOUND","detail":"draft"}' }),
    ).toHaveLength(1);
  });

  it('compares every cell of a key with its reference, only 404s for D7', () => {
    const cells = [
      { id: '1', label: 'nonexistent', key: 'k', reference: true, response: notFound('a') },
      { id: '2', label: 'hidden', key: 'k', reference: false, response: notFound('b', { 'x-hint': '1' }) },
      { id: '3', label: 'allowed', key: 'k', reference: false, response: { status: 200, headers: {}, body: '{}' } },
    ];
    const d7 = comparePairs(cells, true);
    expect(d7.pairs).toBe(1);
    expect(d7.problems[0]).toContain('hidden vs nonexistent');
    expect(comparePairs(cells, false).pairs).toBe(2);
  });
});

describe('derived views', () => {
  it('finds chapter ids in pages, arrays, courses and reading progress', () => {
    expect(chapterIdsIn('{"elements":[{"id":"a"},{"id":"b"}]}', 'elements.id')).toEqual(['a', 'b']);
    expect(chapterIdsIn('[{"id":"a"}]', 'array.id')).toEqual(['a']);
    expect(chapterIdsIn('[{"chapterId":"a"}]', 'array.chapterId')).toEqual(['a']);
    expect(chapterIdsIn('{"elements":[{"chapterId":null},{"chapterId":"q"}]}', 'elements.chapterId')).toEqual(['q']);
    expect(chapterIdsIn('{"elements":[{"chapter":{"id":"r"}}]}', 'elements.chapter.id')).toEqual(['r']);
    expect(chapterIdsIn('{"chapterIds":["a"],"chapters":[{"chapterId":"b"}]}', 'course')).toEqual(['a', 'b']);
    expect(chapterIdsIn('{"elements":[{"chapterIds":["a"]},{"chapterIds":["c"]}]}', 'courses')).toEqual(['a', 'c']);
  });
});

describe('k ≥ 5', () => {
  it('heatmap: bands only, exactly the visible cells', () => {
    const expected = { learnerCount: '5-9', cells: [{ x: 9, y: 22, learners: '5-9' }] };
    expect(heatmapProblems('{"learnerCount":"5-9","cells":[{"x":9,"y":22,"learners":"5-9"}]}', expected)).toEqual([]);
    expect(
      heatmapProblems(
        '{"learnerCount":"5-9","cells":[{"x":9,"y":22,"learners":"5-9"},{"x":1,"y":1,"learners":4}]}',
        expected,
      ),
    ).toHaveLength(2);
  });

  it('reach: nothing below 5 on either side, the fixture numbers', () => {
    const expected = {
      learnerCount: 10,
      subchapters: { a: { opened: null, completed: null }, b: { opened: 5, completed: 5 } },
    };
    const body = (a: number | null, b: number | null) =>
      JSON.stringify({
        learnerCount: 10,
        sufficient: true,
        subchapters: [
          { subchapterId: 'a', opened: a, completed: a },
          { subchapterId: 'b', opened: b, completed: b },
        ],
      });
    expect(reachProblems(body(null, 5), expected)).toEqual([]);
    expect(reachProblems(body(8, 5), expected).join()).toContain('other side (2)');
    expect(reachProblems(body(null, 3), expected).join()).toContain('below 5');
    expect(
      reachProblems('{"learnerCount":4,"sufficient":false,"subchapters":[]}', { learnerCount: null, subchapters: {} }),
    ).toHaveLength(2);
  });

  it('study impact: both sides or neither, as the fixture says', () => {
    expect(studyImpactProblems('{"readers":{"count":5},"others":{"count":5}}', true)).toEqual([]);
    expect(studyImpactProblems('{"readers":null,"others":null}', false)).toEqual([]);
    expect(studyImpactProblems('{"readers":{"count":2},"others":{"count":5}}', false)).toHaveLength(2);
  });

  it('results overview: detail only from 5 first attempts', () => {
    const q = (wrong: unknown[]) =>
      JSON.stringify({
        questions: [{ questionId: 'q1', wrongAnswers: wrong, areaConfusion: [], discrimination: null }],
      });
    expect(overviewProblems(q([{ answer: 'x' }]), true)).toEqual([]);
    expect(overviewProblems(q([]), false)).toEqual([]);
    expect(overviewProblems(q([{ answer: 'x' }]), false)).toHaveLength(1);
    expect(overviewProblems(q([]), true)).toHaveLength(1);
  });
});

describe('the rate limit of the sweep client', () => {
  it('spaces request starts 1000/rate ms apart', async () => {
    let now = 0;
    const starts: number[] = [];
    const limiter = new RateLimiter(
      10,
      () => now,
      async (ms) => {
        now += ms;
      },
    );
    for (let i = 0; i < 5; i++) {
      await limiter.slot();
      starts.push(now);
    }
    expect(starts).toEqual([0, 100, 200, 300, 400]);
  });
});
