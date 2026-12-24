// Invisible characters in open answers (#739): a soft hyphen, a zero-width space or joiner, a word joiner or a byte
// order mark pasted from Word or a web page changes nothing a reader sees, so it changes nothing in the grade – in the
// student's answer and in the teacher's key. Stored texts stay as written.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createAttemptPlan } from '../../src/attempt/plan.js';
import { seededRng } from '../../src/attempt/rng.js';
import { grade } from '../../src/grading/index.js';
import { foldAnswer, isEmptyAnswer, parseQuiz, tidyAcceptableAnswers } from '../../src/index.js';
import { counterIds, snap } from '../fixtures.js';

const INVISIBLE = [
  ['soft hyphen', '\u00AD'],
  ['zero-width space', '\u200B'],
  ['zero-width non-joiner', '\u200C'],
  ['zero-width joiner', '\u200D'],
  ['word joiner', '\u2060'],
  ['byte order mark', '\uFEFF'],
  ['combining grapheme joiner', '\u034F'],
  ['left-to-right mark', '\u200E'],
  ['right-to-left mark', '\u200F'],
  ['left-to-right embedding', '\u202A'],
  ['right-to-left override', '\u202E'],
  ['function application', '\u2061'],
  ['invisible plus', '\u2064'],
  ['left-to-right isolate', '\u2066'],
  ['pop directional isolate', '\u2069'],
] as const;
const ALL = INVISIBLE.map(([, c]) => c).join('');

const open = (acceptableAnswers: string[], exactMatch: boolean) => ({
  name: 'K',
  description: 'd',
  chapterId: null,
  timeLimit: 0,
  maxAttempts: null,
  showCorrectAnswers: true,
  questions: [
    {
      questionId: 'o',
      type: 'OPEN_TEXT' as const,
      questionText: 'x',
      points: 1,
      key: { acceptableAnswers, exactMatch },
    },
  ],
});

const graded = (key: string, text: string, exact = false) => {
  const sn = snap(open([key], exact), new Map());
  return grade(sn, createAttemptPlan(sn, seededRng('o')), [{ questionId: 'o', answer: { type: 'OPEN_TEXT', text } }])
    .items[0]!;
};

describe.each(INVISIBLE)('%s', (_name, c) => {
  it.each([false, true])('in the answer changes nothing (exactMatch %s)', (exact) => {
    for (const text of [`Moze${c}ček`, `${c}Mozeček`, `Mozeček${c}`, ` ${c} Mozeček ${c} `])
      expect(graded('Mozeček', text, exact).outcome).toBe('correct');
  });

  it.each([false, true])('in the key changes nothing (exactMatch %s)', (exact) => {
    for (const key of [`Moze${c}ček`, `${c}Mozeček`, `Mozeček ${c}`])
      expect(graded(key, 'Mozeček', exact).outcome).toBe('correct');
  });

  it('alone is no answer', () => {
    expect(isEmptyAnswer({ type: 'OPEN_TEXT', text: ` ${c}${c} ` })).toBe(true);
    expect(graded('Mozek', c)).toMatchObject({ outcome: 'unanswered', points: 0, answer: null });
  });

  it('keeps an accented letter written in two code points together', () => {
    expect(graded('Mozeček', `Mozec${c}\u030Cek`).outcome).toBe('correct');
  });
});

// Word and web pages put a no-break space after a one-letter preposition: it reads as a space, so it counts as one.
describe.each([
  ['no-break space', '\u00A0'],
  ['narrow no-break space', '\u202F'],
  ['en quad', '\u2000'],
  ['thin space', '\u2009'],
  ['ideographic space', '\u3000'],
])('%s', (_name, space) => {
  it.each([false, true])('counts as a space, in the answer and in the key (exactMatch %s)', (exact) => {
    expect(graded('kost v noze', `kost v${space}noze`, exact).outcome).toBe('correct');
    expect(graded(`kost v${space}noze`, 'kost v noze', exact).outcome).toBe('correct');
    expect(graded('kost v noze', `kost v${space}${space}noze`, exact).outcome).toBe('incorrect');
  });

  it('merges keys that differ only by it, keeping the first as written', () => {
    expect(tidyAcceptableAnswers([`a${space}b`, 'a b'], true)).toEqual([`a${space}b`]);
  });
});

describe('what is written stays', () => {
  it('the result shows the answer and the key as written', () => {
    const item = graded('li\u00ADnea', 'lin\u200Bea');
    expect(item.outcome).toBe('correct');
    expect(item.answer).toEqual({ type: 'OPEN_TEXT', text: 'lin\u200Bea' });
    expect(item.correctAnswer).toMatchObject({ acceptableAnswers: ['li\u00ADnea'] });
  });

  it('a joined emoji is compared without the joiner and shown with it', () => {
    const family = '👨\u200D👩\u200D👧';
    expect(graded(family, family)).toMatchObject({ outcome: 'correct', answer: { text: family } });
    expect(graded(family, '👨👩👧').outcome).toBe('correct');
  });
});

describe('saving a key', () => {
  it('drops an answer of invisible characters only and merges answers that differ only by them', () => {
    expect(tidyAcceptableAnswers([ALL, 'Mo\u00ADzek', 'mozek', ` ${ALL} `], false)).toEqual(['Mo\u00ADzek']);
    expect(tidyAcceptableAnswers(['Mozek', 'Mozek\u200B', 'mozek'], true)).toEqual(['Mozek', 'mozek']);
  });

  it('a key of invisible characters only is no key', () => {
    const parsed = parseQuiz(open([ALL], false), { makeId: counterIds() });
    expect(parsed).toMatchObject({ ok: false, findings: [{ code: 'OPEN_ANSWERS_EMPTY' }] });
  });
});

describe('nothing else about the comparison changes', () => {
  it.each([
    ['diacritics', 'Mozeček', 'mozecek'],
    ['a space inside', 'collum femoris', 'collumfemoris'],
    ['two spaces inside', 'collum femoris', 'collum  femoris'],
    ['a no-break space more', 'collum femoris', 'collum \u00A0femoris'],
    ['a tab for a space', 'collum femoris', 'collum\tfemoris'],
    ['a hyphen', 'mezi-mozek', 'mezimozek'],
    ['a variation selector', 'mozek', 'mo\uFE0Fzek'],
    ['a ligature', 'fibula', '\uFB01bula'],
  ])('%s still decides', (_what, key, text) => {
    expect(graded(key, text).outcome).toBe('incorrect');
  });

  it('case decides with exactMatch only', () => {
    expect(graded('Mozek', 'mo\u00ADzek', true).outcome).toBe('incorrect');
    expect(graded('Mozek', 'mo\u00ADzek', false).outcome).toBe('correct');
  });

  it('a text without these characters and other spaces is folded as before', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary' }), fc.boolean(), (s, exact) => {
        fc.pre(!/\u00AD|\u034F|[\u200B-\u200F]|[\u202A-\u202E]|[\u2060-\u2064]|[\u2066-\u2069]|\uFEFF/.test(s));
        fc.pre(!/(?! )\p{Zs}/u.test(s));
        const t = s.normalize('NFC').trim();
        expect(foldAnswer(s, exact)).toBe(exact ? t : t.toLowerCase());
      }),
    );
  });
});
