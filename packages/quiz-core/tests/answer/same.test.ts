import { describe, expect, it } from 'vitest';
import { sameAnswer, type Answer } from '../../src/index.js';

const text = (value: string): Answer => ({ type: 'OPEN_TEXT', text: value });
const many = (...itemIds: string[]): Answer => ({ type: 'MULTIPLE_CHOICE', itemIds });
const order = (...ids: string[]): Answer => ({ type: 'ORDERING', order: ids });
const pairs = (matches: Record<string, string>): Answer => ({ type: 'MATCHING', matches });

describe('sameAnswer', () => {
  it.each<[string, Answer | null | undefined, Answer | null | undefined]>([
    ['spaces around', text('  femur\u00a0'), text('femur')],
    ['what cannot be seen', text('fe\u200bmur'), text('femur')],
    ['a letter and its accent apart', text('o\u0301s'), text('ós')],
    ['the order of ticking', many('b', 'a'), many('a', 'b')],
    ['the order of pairs', pairs({ l1: 'r1', l2: 'r2' }), pairs({ l2: 'r2', l1: 'r1' })],
    ['nothing and an empty answer', null, text(' ')],
    ['two empty ones', many(), undefined],
  ])('the same: %s', (_what, a, b) => {
    expect(sameAnswer(a, b)).toBe(true);
    expect(sameAnswer(b, a)).toBe(true);
  });

  it.each<[string, Answer | null, Answer | null]>([
    ['another word', text('femur'), text('tibia')],
    ['case, which a question may score by', text('Femur'), text('femur')],
    ['diacritics', text('kost'), text('kosť')],
    ['one option more', many('a'), many('a', 'b')],
    ['another order', order('a', 'b'), order('b', 'a')],
    ['another pair', pairs({ l1: 'r1' }), pairs({ l1: 'r2' })],
    ['another option', { type: 'SINGLE_CHOICE', itemId: 'a' }, { type: 'SINGLE_CHOICE', itemId: 'b' }],
    ['another area', { type: 'TEXTURE_CLICK', letter: 'A' }, { type: 'TEXTURE_CLICK', letter: 'B' }],
    ['an answer and none', text('femur'), null],
    ['another kind', { type: 'SINGLE_CHOICE', itemId: 'A' }, { type: 'TEXTURE_CLICK', letter: 'A' }],
  ])('not the same: %s', (_what, a, b) => {
    expect(sameAnswer(a, b)).toBe(false);
    expect(sameAnswer(b, a)).toBe(false);
  });
});
