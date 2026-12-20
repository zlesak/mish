import { describe, expect, it, vi } from 'vitest';
import { checkDraft } from '../../src/editor/check';
import { emptyDraft } from '../../src/editor/draft';

// Done when (M3-8): the editor holds no copy of the rules. With quiz-core's checks switched off, an empty quiz shows
// nothing at all: every finding of the Kontrola panel comes from validateQuiz and checkQuizForPublish. (The same was
// shown on the real source: the name rule removed from packages/quiz-core, rebuilt, check.test.ts fails; report M3-8.)
vi.mock('@mish/quiz-core', async (original) => ({
  ...(await original<typeof import('@mish/quiz-core')>()),
  validateQuiz: () => [],
  checkQuizForPublish: () => [],
  checkQuizRefs: () => [],
}));

describe("mutant: quiz-core's checks switched off", () => {
  it('an empty quiz has no findings: the editor has no rules of its own', () => {
    const { findings } = checkDraft({ draft: emptyDraft(), models: new Map(), chapterExists: false });
    expect(findings).toEqual([]);
  });
});
