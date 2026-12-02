import { describe, expect, it } from 'vitest';
import { lostReason, MAX_IMPACT_ITEMS, quizImpacts } from './impact';
import type { ModelQuizUse } from './ports';

// MOD-019 as a pure decision (ADR 0007 R63): the example of docs/domain-rules.md – texture T with areas #aabbcc and
// #112233, quiz "Lebka" asks about #aabbcc in question 3.
const before = { T: ['#aabbcc', '#112233'], U: ['#00ff00'] };
const lebka: ModelQuizUse = {
  quizId: 'qz-1',
  name: 'Lebka',
  questions: [{ questionId: 'q-3', number: 3, textureId: 'T', areaColor: '#aabbcc' }],
};

describe('MOD-019 impact of a replacement on texture questions', () => {
  it('MOD-019: a proposed CSV without the area → AREA_REMOVED by number, never the colour', () => {
    const out = quizImpacts([lebka], before, { T: ['#112233'], U: ['#00ff00'] });
    expect(out).toEqual([
      { quizId: 'qz-1', name: 'Lebka', questions: [{ questionId: 'q-3', number: 3, reason: 'AREA_REMOVED' }] },
    ]);
    expect(JSON.stringify(out)).not.toMatch(/aabbcc/i);
  });

  it('MOD-019: the texture missing from the proposed tree → TEXTURE_REMOVED', () => {
    expect(quizImpacts([lebka], before, { U: ['#00ff00'] })[0]?.questions[0]?.reason).toBe('TEXTURE_REMOVED');
    expect(lostReason(before, {}, 'T', '#aabbcc')).toBe('TEXTURE_REMOVED');
  });

  it('MOD-019: no change → empty; colours compare without case (ASM-036)', () => {
    expect(quizImpacts([lebka], before, before)).toEqual([]);
    expect(quizImpacts([lebka], before, { T: ['#AABBCC'] })).toEqual([]);
  });

  it('MOD-019: a question that does not resolve now is not this replacement’s impact', () => {
    expect(lostReason(before, {}, 'gone', '#aabbcc')).toBeNull();
    expect(lostReason(before, { T: [] }, 'T', '#999999')).toBeNull();
  });

  it('MOD-019: at most 200 quizzes (model.yaml maxItems)', () => {
    const many = Array.from({ length: 250 }, (_, i) => ({ ...lebka, quizId: `qz-${i}` }));
    expect(quizImpacts(many, before, {})).toHaveLength(MAX_IMPACT_ITEMS);
  });
});
