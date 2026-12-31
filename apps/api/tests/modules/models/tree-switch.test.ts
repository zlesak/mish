import { describe, expect, it } from 'vitest';
import { decideTreeSwitch, releasableFiles } from '../../../src/modules/models/tree-switch';

// MOD-008, MOD-020, MOD-026: what happens to the replaced tree, over every combination of the facts.

const none: string[] = [];
/** The replaced files, by how many of them an older tree names. */
const trees = {
  'no old file': { oldIds: none, olderIds: ['x'] },
  'none older': { oldIds: ['a', 'b'], olderIds: none },
  'some older': { oldIds: ['a', 'b'], olderIds: ['a', 'x'] },
  'all older': { oldIds: ['a', 'b'], olderIds: ['a', 'b'] },
} as const;

const kept = { retain: true, retained: ['a', 'b'], released: none };
const nothing = { retain: false, retained: none, released: none };

describe('decideTreeSwitch', () => {
  // [old files, a quiz uses the model, a snapshot names a releasable file (null = nobody to ask), decision]
  // Some rows cannot come from the job (a quiz with a snapshot answer, an answer about no file): they decide the same
  // way whatever the answer is, which is why the job does not ask then.
  it.each([
    ['no old file', false, false, nothing],
    ['no old file', false, true, nothing],
    ['no old file', false, null, nothing],
    ['no old file', true, false, nothing],
    ['no old file', true, true, nothing],
    ['no old file', true, null, nothing],
    ['none older', false, false, { retain: false, retained: none, released: ['a', 'b'] }],
    ['none older', false, true, kept],
    ['none older', false, null, kept],
    ['none older', true, false, kept],
    ['none older', true, true, kept],
    ['none older', true, null, kept],
    ['some older', false, false, { retain: false, retained: ['a'], released: ['b'] }],
    ['some older', false, true, kept],
    ['some older', false, null, kept],
    ['some older', true, false, kept],
    ['some older', true, true, kept],
    ['some older', true, null, kept],
    ['all older', false, false, { retain: false, retained: ['a', 'b'], released: none }],
    ['all older', false, true, { retain: false, retained: ['a', 'b'], released: none }],
    ['all older', false, null, { retain: false, retained: ['a', 'b'], released: none }],
    ['all older', true, false, kept],
    ['all older', true, true, kept],
    ['all older', true, null, kept],
  ] as const)('%s, quiz %s, snapshot %s', (name, usedByQuiz, namedBySnapshot, expected) => {
    const { oldIds, olderIds } = trees[name];
    expect(decideTreeSwitch({ oldIds, olderIds: new Set(olderIds), usedByQuiz, namedBySnapshot })).toEqual(expected);
  });

  it('only old files that no older tree names are releasable', () => {
    expect(releasableFiles(['a', 'b', 'c'], new Set(['b', 'x']))).toEqual(['a', 'c']);
  });
});
