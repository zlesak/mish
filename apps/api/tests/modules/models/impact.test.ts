import { describe, expect, it } from 'vitest';
import { lostReason, MAX_IMPACT_ITEMS, quizImpacts } from '../../../src/modules/models/impact';
import { areaIdOf, modelAreas as m } from '../../shared/areas.fixture';
import type { ModelQuizUse } from '../../../src/modules/models/ports';

// MOD-019 as a pure decision (ADR 0007 R63): the example of docs/domain-rules.md – texture T with areas #aabbcc and
// #112233, quiz "Lebka" asks about #aabbcc in question 3.
const before = m({ T: ['#aabbcc', '#112233'], U: ['#00ff00'] });
const lebka: ModelQuizUse = {
  quizId: 'qz-1',
  name: 'Lebka',
  questions: [{ questionId: 'q-3', number: 3, textureId: 'T', areaId: areaIdOf('#aabbcc') }],
};

describe('MOD-019 impact of a replacement on texture questions', () => {
  it('MOD-019: a proposed CSV without the area → AREA_REMOVED by number, never the area id', () => {
    const out = quizImpacts([lebka], before, m({ T: ['#112233'], U: ['#00ff00'] }));
    expect(out).toEqual([
      { quizId: 'qz-1', name: 'Lebka', questions: [{ questionId: 'q-3', number: 3, reason: 'AREA_REMOVED' }] },
    ]);
    expect(JSON.stringify(out)).not.toMatch(/aabbcc/i);
  });

  it('MOD-019: the texture missing from the proposed tree → TEXTURE_REMOVED', () => {
    expect(quizImpacts([lebka], before, m({ U: ['#00ff00'] }))[0]?.questions[0]?.reason).toBe('TEXTURE_REMOVED');
    expect(lostReason(before, {}, 'T', areaIdOf('#aabbcc'))).toBe('TEXTURE_REMOVED');
  });

  it('MOD-019: no change → empty; MOD-030: a recolour or rename keeping the area id loses nothing', () => {
    expect(quizImpacts([lebka], before, before)).toEqual([]);
    const recoloured = { T: [{ areaId: areaIdOf('#aabbcc'), color: '#ffffff', name: 'Jiný název' }] };
    expect(quizImpacts([lebka], before, recoloured)).toEqual([]);
    // the same colour under another id is another area
    const reissued = { T: [{ areaId: 'other', color: '#aabbcc', name: 'Oblast #aabbcc' }] };
    expect(quizImpacts([lebka], before, reissued)[0]?.questions[0]?.reason).toBe('AREA_REMOVED');
  });

  it('MOD-019: a question that does not resolve now is not this replacement’s impact', () => {
    expect(lostReason(before, {}, 'gone', areaIdOf('#aabbcc'))).toBeNull();
    expect(lostReason(before, { T: [] }, 'T', areaIdOf('#999999'))).toBeNull();
  });

  it('MOD-019: at most 200 quizzes (model.yaml maxItems)', () => {
    const many = Array.from({ length: 250 }, (_, i) => ({ ...lebka, quizId: `qz-${i}` }));
    expect(quizImpacts(many, before, {})).toHaveLength(MAX_IMPACT_ITEMS);
  });
});
