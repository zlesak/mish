// Question analysis from the stored results (AN-020…AN-025, R75 1, R77): pure functions over result snapshots, hand
// computed samples plus seeded property checks (no dependency added: a small PRNG drives the random populations).
import { describe, expect, it } from 'vitest';
import {
  DISCRIMINATION_MIN_STUDENTS,
  FirstAttemptCollector,
  MAX_TEXT_LENGTH,
  MAX_WRONG_ANSWERS,
  MIN_DETAIL_STUDENTS,
  MIN_TEXT_STUDENTS,
  analyseQuestions,
  analysisKey,
  countQuestions,
  shapeAnalysis,
  type AnalysisInput,
  type AnalysisItem,
  type QuestionCounts,
} from '../../../src/modules/assessment/item-analysis';

type Items = readonly AnalysisItem[];
let seq = 0;
function result(
  userId: string,
  percentage: number,
  items: Items,
  o: { completion?: 'submitted' | 'expired'; created?: number; attemptNumber?: number } = {},
): AnalysisInput {
  seq += 1;
  return {
    userId,
    percentage,
    created: new Date(o.created ?? 1_000 + seq),
    attemptNumber: o.attemptNumber ?? 1,
    completion: o.completion ?? 'submitted',
    items,
  };
}
const single = (outcome: AnalysisItem['outcome'], pick: string | null, questionId = 'q1'): AnalysisItem => ({
  questionId,
  outcome,
  question: { type: 'SINGLE_CHOICE' },
  answer: pick === null ? null : { type: 'SINGLE_CHOICE', itemId: pick },
  correctAnswer: { type: 'SINGLE_CHOICE', itemId: 'ok' },
});
const open = (outcome: AnalysisItem['outcome'], text: string | null, questionId = 'q1'): AnalysisItem => ({
  questionId,
  outcome,
  question: { type: 'OPEN_TEXT' },
  answer: text === null ? null : { type: 'OPEN_TEXT', text },
  correctAnswer: { type: 'OPEN_TEXT', acceptableAnswers: ['x'], exactMatch: false },
});
const LETTERS = [
  { letter: 'A', color: '#f00' },
  { letter: 'B', color: '#0f0' },
  { letter: 'C', color: '#00f' },
];
/** The fixtures' area of a colour: stable id and name (GradedItem.textureAreas, server only). */
const areaOf = (color: string, name = `Oblast ${color}`) => ({ areaId: `a-${color.slice(1)}`, name });
/** One cell of the matrix for the area of `color`. */
const cell = (color: string, count: number) => ({
  chosenAreaId: areaOf(color).areaId,
  areaName: areaOf(color).name,
  count,
});
/**
 * Texture question; `letters` differ per result (shuffled, R50); the key is `#f00`. The result keeps the chosen area
 * by id (what the matrix counts), as grading writes it.
 */
const texture = (letter: string | null, letters = LETTERS, questionId = 'q1'): AnalysisItem => {
  const keyLetter = letters.find((l) => l.color === '#f00')!.letter;
  const color = letters.find((l) => l.letter === letter)?.color;
  return {
    questionId,
    outcome: letter === null ? 'unanswered' : letter === keyLetter ? 'correct' : 'incorrect',
    question: { type: 'TEXTURE_CLICK' },
    answer: letter === null ? null : { type: 'TEXTURE_CLICK', letter },
    correctAnswer: { type: 'TEXTURE_CLICK', letter: keyLetter },
    textureAreas: { chosen: color === undefined ? null : areaOf(color) },
  };
};
const analyseRaw = (rs: readonly AnalysisInput[]) => {
  const c = new FirstAttemptCollector();
  for (const r of rs) c.add(r);
  return analyseQuestions(c);
};
/** Pads a small population to 5 students with item-less results, so the < 5 cut-off does not hide what is tested. */
const analyse = (rs: readonly AnalysisInput[]) => {
  const students = new Set(rs.map((r) => r.userId)).size;
  const pad = Array.from({ length: Math.max(0, 5 - students) }, (_, i) => result(`pad-${i}`, 0, []));
  return analyseRaw([...rs, ...pad]);
};

describe('constants (R75 1)', () => {
  it('AN-020/AN-022: thresholds are the approved ones', () => {
    expect(DISCRIMINATION_MIN_STUDENTS).toBe(10);
    expect(MIN_DETAIL_STUDENTS).toBe(5);
    expect(MIN_TEXT_STUDENTS).toBe(2);
    expect(MAX_WRONG_ANSWERS).toBe(5);
    expect(MAX_TEXT_LENGTH).toBe(100);
  });
});

describe('AN-024 first attempt of every student is the basis', () => {
  it('uses the earliest result of a student, whatever the order they arrive in', () => {
    const early = result('s1', 10, [single('incorrect', 'a')], { created: 100, attemptNumber: 1 });
    const late = result('s1', 100, [single('correct', 'ok')], { created: 200, attemptNumber: 2 });
    for (const rs of [
      [early, late],
      [late, early],
    ]) {
      const a = analyse(rs).get('q1')!;
      expect(a.wrongAnswers).toEqual([{ kind: 'item', itemId: 'a', count: 1 }]);
    }
  });

  it('ties on created are decided by the attempt number', () => {
    const one = result('s1', 10, [single('incorrect', 'a')], { created: 100, attemptNumber: 1 });
    const two = result('s1', 10, [single('incorrect', 'b')], { created: 100, attemptNumber: 2 });
    expect(analyse([two, one]).get('q1')!.wrongAnswers).toEqual([{ kind: 'item', itemId: 'a', count: 1 }]);
  });

  it('counts a student once in the denominators', () => {
    const rs = [
      result('s1', 0, [single('unanswered', null)], { completion: 'expired', created: 1 }),
      result('s1', 100, [single('correct', 'ok')], { created: 2, attemptNumber: 2 }),
      result('s2', 100, [single('correct', 'ok')], { created: 3 }),
    ];
    expect(analyse(rs).get('q1')!.timedOutShare).toBe(0.5);
  });
});

describe('AN-020 discrimination (upper 27 % minus lower 27 %)', () => {
  const students = (n: number, correctFor: (rank: number) => boolean) =>
    Array.from({ length: n }, (_, i) =>
      result(`s${i + 1}`, 100 - i * (90 / Math.max(1, n - 1)), [
        correctFor(i) ? single('correct', 'ok') : single('incorrect', 'a'),
      ]),
    );

  it('10 students: groups of 3, hand computed 1, 1/3, 0, -1', () => {
    // rank 0..2 upper, 7..9 lower
    expect(analyse(students(10, (r) => r < 5)).get('q1')!.discrimination).toBe(1);
    expect(analyse(students(10, (r) => [0, 1, 7].includes(r))).get('q1')!.discrimination).toBeCloseTo(1 / 3, 12);
    expect(analyse(students(10, () => true)).get('q1')!.discrimination).toBe(0);
    expect(analyse(students(10, (r) => r >= 7)).get('q1')!.discrimination).toBe(-1);
  });

  it('the middle of the class does not count', () => {
    // upper all correct, lower all wrong, middle inverted: still 1
    expect(analyse(students(10, (r) => r < 3)).get('q1')!.discrimination).toBe(1);
    expect(analyse(students(10, (r) => r < 3 || (r > 2 && r < 7))).get('q1')!.discrimination).toBe(1);
  });

  it('9 students is "not enough data": null; 10 is computed', () => {
    expect(analyse(students(9, (r) => r < 5)).get('q1')!.discrimination).toBeNull();
    expect(analyse(students(10, (r) => r < 5)).get('q1')!.discrimination).not.toBeNull();
  });

  it('the threshold counts students, not attempts', () => {
    const rs = students(9, (r) => r < 5);
    rs.push(result('s1', 5, [single('correct', 'ok')], { created: 9_999, attemptNumber: 2 }));
    expect(analyse(rs).get('q1')!.discrimination).toBeNull();
  });

  it('unanswered counts as not correct; ties in percentage are broken deterministically', () => {
    const rs = Array.from({ length: 10 }, (_, i) =>
      result(`s${i}`, 50, [single(i < 5 ? 'correct' : 'unanswered', null)]),
    );
    const a = analyse(rs).get('q1')!.discrimination;
    expect(a).toBe(analyse([...rs].reverse()).get('q1')!.discrimination);
    expect(a).toBe(1); // s0..s2 (upper by userId) all correct, s7..s9 unanswered
  });

  it('a question only some students have: groups are judged on those who have it; null if a group has none', () => {
    const rs = Array.from({ length: 10 }, (_, i) =>
      result(
        `s${i}`,
        100 - i,
        i < 3 ? [single('correct', 'ok'), single('correct', 'ok', 'q2')] : [single('incorrect', 'a')],
      ),
    );
    const out = analyse(rs);
    expect(out.get('q2')!.discrimination).toBeNull(); // nobody of the lower group has q2
    expect(out.get('q1')!.discrimination).toBe(1);
  });

  it('all correct and all wrong give 0, never NaN', () => {
    expect(analyse(students(25, () => true)).get('q1')!.discrimination).toBe(0);
    expect(analyse(students(25, () => false)).get('q1')!.discrimination).toBe(0);
  });
});

describe('AN-021 "ran out of time"', () => {
  it('share of first results that expired with the question unanswered (hand computed 2/4)', () => {
    const rs = [
      result('a', 10, [single('unanswered', null)], { completion: 'expired' }),
      result('b', 10, [single('unanswered', null)], { completion: 'expired' }),
      result('c', 10, [single('correct', 'ok')], { completion: 'expired' }), // expired but answered
      result('d', 10, [single('unanswered', null)], { completion: 'submitted' }), // skipped on purpose
    ];
    expect(analyse(rs).get('q1')!.timedOutShare).toBe(0.5);
  });

  it('is 0 when nobody ran out of time', () => {
    expect(analyse([result('a', 100, [single('correct', 'ok')])]).get('q1')!.timedOutShare).toBe(0);
  });
});

describe('AN-022 most common wrong answers', () => {
  it('choice: counts the wrong options picked, top 5, ties by itemId; never the correct one', () => {
    const picks = ['a', 'a', 'a', 'b', 'b', 'c', 'c', 'd', 'e', 'f', 'g', 'ok'];
    const rs = picks.map((p, i) => result(`s${i}`, 10, [single(p === 'ok' ? 'correct' : 'incorrect', p)]));
    expect(analyse(rs).get('q1')!.wrongAnswers).toEqual([
      { kind: 'item', itemId: 'a', count: 3 },
      { kind: 'item', itemId: 'b', count: 2 },
      { kind: 'item', itemId: 'c', count: 2 },
      { kind: 'item', itemId: 'd', count: 1 },
      { kind: 'item', itemId: 'e', count: 1 },
    ]);
  });

  it('multiple choice: each wrongly selected option once per student, a missed correct one is not an answer', () => {
    const mc = (picked: string[], outcome: AnalysisItem['outcome']): AnalysisItem => ({
      questionId: 'q1',
      outcome,
      question: { type: 'MULTIPLE_CHOICE' },
      answer: { type: 'MULTIPLE_CHOICE', itemIds: picked },
      correctAnswer: { type: 'MULTIPLE_CHOICE', itemIds: ['k1', 'k2'] },
    });
    const rs = [
      result('a', 1, [mc(['k1', 'x'], 'incorrect')]),
      result('b', 1, [mc(['x', 'x', 'y'], 'incorrect')]),
      result('c', 1, [mc(['k1'], 'incorrect')]),
    ];
    expect(analyse(rs).get('q1')!.wrongAnswers).toEqual([
      { kind: 'item', itemId: 'x', count: 2 },
      { kind: 'item', itemId: 'y', count: 1 },
    ]);
  });

  it('open text: normalised, shown only when at least 2 different students gave it', () => {
    const rs = [
      result('a', 1, [open('incorrect', '  Ahoj   Světe ')]),
      result('b', 1, [open('incorrect', 'ahoj svete')]),
      result('c', 1, [open('incorrect', 'jen já to napsal')]),
    ];
    const w = analyse(rs).get('q1')!.wrongAnswers;
    expect(w).toEqual([{ kind: 'text', text: 'ahoj svete', count: 2 }]);
    expect(JSON.stringify(analyse(rs).get('q1'))).not.toContain('jen já');
  });

  it('open text: invisible characters don’t split one wrong answer into several (#739)', () => {
    const rs = ['leb\u00ADka', 'leb\u200Bka', 'le\u200Cbka', 'leb\u200Dka', 'lebka\u2060', '\uFEFFLebka'].map(
      (text, i) => result(`s${i}`, 1, [open('incorrect', text)]),
    );
    expect(analyse(rs).get('q1')!.wrongAnswers).toEqual([{ kind: 'text', text: 'lebka', count: 6 }]);
  });

  it('open text from one student alone never appears, however often the student tried', () => {
    const rs = [
      result('a', 1, [open('incorrect', 'secret')], { created: 1 }),
      result('a', 1, [open('incorrect', 'secret')], { created: 2, attemptNumber: 2 }),
      result('b', 1, [open('incorrect', 'other')]),
    ];
    expect(analyse(rs).get('q1')!.wrongAnswers).toEqual([]);
  });

  it('open text: correct and empty answers are not listed, long text is cut to 100 characters', () => {
    const long = 'x'.repeat(150);
    const rs = [
      result('a', 1, [open('incorrect', long)]),
      result('b', 1, [open('incorrect', long)]),
      result('c', 1, [open('correct', 'right')]),
      result('d', 1, [open('correct', 'right')]),
      result('e', 1, [open('incorrect', '   ')]),
      result('f', 1, [open('incorrect', ' ')]),
      result('g', 1, [open('unanswered', null)]),
      result('h', 1, [open('unanswered', null)]),
    ];
    expect(analyse(rs).get('q1')!.wrongAnswers).toEqual([{ kind: 'text', text: 'x'.repeat(100), count: 2 }]);
  });

  it('ordering, matching and texture have no wrong-answer detail in this phase', () => {
    const ord: AnalysisItem = {
      questionId: 'q1',
      outcome: 'incorrect',
      question: { type: 'ORDERING' },
      answer: { type: 'ORDERING', order: ['b', 'a'] },
      correctAnswer: { type: 'ORDERING', order: ['a', 'b'] },
    };
    expect(analyse([result('a', 1, [ord]), result('b', 1, [ord])]).get('q1')!.wrongAnswers).toEqual([]);
  });
});

describe('AN-023 area confusion matrix (texture)', () => {
  it('counts the colour the student chose (through that attempt’s letters), correct choices included', () => {
    const shuffled = [
      { letter: 'A', color: '#0f0' },
      { letter: 'B', color: '#f00' },
      { letter: 'C', color: '#00f' },
    ];
    const rs = [
      result('a', 1, [texture('A')]), // #f00 correct
      result('b', 1, [texture('B')]), // #0f0
      result('c', 1, [texture('A', shuffled)]), // #0f0 (the same letter, another colour)
      result('d', 1, [texture('B', shuffled)]), // #f00
      result('e', 1, [texture('C')]), // #00f
      result('f', 1, [texture(null)]), // unanswered: not in the matrix
    ];
    expect(analyse(rs).get('q1')!.areaConfusion).toEqual([cell('#0f0', 2), cell('#f00', 2), cell('#00f', 1)]);
  });

  it('uses the student’s answer, not the key (mutant guard)', () => {
    const rs = [result('a', 1, [texture('B')]), result('b', 1, [texture('B')])];
    expect(analyse(rs).get('q1')!.areaConfusion).toEqual([cell('#0f0', 2)]);
  });

  it('only colours somebody chose (response size); not for other types; an unknown letter is skipped', () => {
    expect(analyse([result('a', 1, [texture('Z')])]).get('q1')!.areaConfusion).toEqual([]);
    expect(analyse([result('a', 1, [single('correct', 'ok')])]).get('q1')!.areaConfusion).toBeNull();
  });
});

describe('R73/R75 fewer than 5 first attempts: no detail', () => {
  const quiz = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      result(`s${i}`, 50, [open('incorrect', 'same'), single('incorrect', 'a', 'q2'), texture('B', LETTERS, 'q3')]),
    );
  it('4 students: no wrong answers, no area detail; 5 students: both appear', () => {
    const four = analyseRaw(quiz(4));
    expect(four.get('q1')!.wrongAnswers).toEqual([]);
    expect(four.get('q2')!.wrongAnswers).toEqual([]);
    expect(four.get('q3')!.areaConfusion).toEqual([]);
    const five = analyseRaw(quiz(5));
    expect(five.get('q1')!.wrongAnswers).toEqual([{ kind: 'text', text: 'same', count: 5 }]);
    expect(five.get('q2')!.wrongAnswers).toEqual([{ kind: 'item', itemId: 'a', count: 5 }]);
    expect(five.get('q3')!.areaConfusion).toEqual([cell('#0f0', 5)]);
  });
  it('the population is students, not attempts', () => {
    const rs = [...quiz(4), result('s0', 50, [open('incorrect', 'same')], { created: 99_999, attemptNumber: 2 })];
    expect(analyseRaw(rs).get('q1')!.wrongAnswers).toEqual([]);
  });
  it('the timed-out share (a plain share) is still given', () => {
    expect(
      analyseRaw([result('a', 1, [single('unanswered', null)], { completion: 'expired' })]).get('q1')!.timedOutShare,
    ).toBe(1);
  });
});

describe('R77 no individual is identifiable from the analysis', () => {
  it('the output has no user ids and no lone free text', () => {
    const rs = Array.from({ length: 12 }, (_, i) =>
      result(`user-${i}`, 10 * i, [i % 3 === 0 ? open('incorrect', `own text ${i}`) : open('incorrect', 'shared')]),
    );
    const json = JSON.stringify([...analyse(rs)]);
    expect(json).not.toMatch(/user-/);
    expect(json).not.toMatch(/own text/);
    expect(json).toContain('shared');
  });
});

// ------------------------------------------------------------------------------------------------ property style
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function population(rand: () => number): AnalysisInput[] {
  const n = Math.floor(rand() * 45);
  const out: AnalysisInput[] = [];
  for (let i = 0; i < n; i++) {
    const attempts = 1 + Math.floor(rand() * 3);
    for (let at = 1; at <= attempts; at++) {
      const roll = rand();
      const items: AnalysisItem[] = [
        roll < 0.5
          ? single('correct', 'ok')
          : roll < 0.8
            ? single('incorrect', 'abc'[Math.floor(rand() * 3)]!)
            : single('unanswered', null),
        texture(['A', 'B', 'C', null][Math.floor(rand() * 4)]!, LETTERS, 'q2'),
        open('incorrect', ['x', 'y', 'z'][Math.floor(rand() * 3)]!, 'q3'),
      ];
      out.push(
        result(`u${i}`, Math.floor(rand() * 101), items, {
          completion: rand() < 0.3 ? 'expired' : 'submitted',
          created: i * 10 + at,
          attemptNumber: at,
        }),
      );
    }
  }
  return out;
}

describe('properties (seeded, 300 populations)', () => {
  it('ranges, matrix sum, threshold, order independence', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const rand = prng(seed);
      const rs = population(rand);
      const students = new Set(rs.map((r) => r.userId)).size;
      const out = analyse(rs);
      if (rs.length === 0) {
        expect(out.size).toBe(0);
        continue;
      }
      const shuffled = [...rs].sort(() => rand() - 0.5);
      expect(analyse(shuffled)).toEqual(out);
      for (const a of out.values()) {
        if (a.discrimination !== null) {
          expect(a.discrimination).toBeGreaterThanOrEqual(-1);
          expect(a.discrimination).toBeLessThanOrEqual(1);
          expect(students).toBeGreaterThanOrEqual(10);
        }
        expect(a.timedOutShare).toBeGreaterThanOrEqual(0);
        expect(a.timedOutShare).toBeLessThanOrEqual(1);
        expect(a.wrongAnswers.length).toBeLessThanOrEqual(5);
        for (const w of a.wrongAnswers) if (w.kind === 'text') expect(w.count).toBeGreaterThanOrEqual(2);
      }
      if (students < 10) for (const a of out.values()) expect(a.discrimination).toBeNull();
      // matrix sum = first-attempt answers to the texture question
      const firsts = new Map<string, AnalysisInput>();
      for (const r of rs)
        if (!firsts.has(r.userId) || r.attemptNumber < firsts.get(r.userId)!.attemptNumber) firsts.set(r.userId, r);
      const answered = [...firsts.values()].filter((r) => r.items[1]!.answer !== null).length;
      expect(out.get('q2')!.areaConfusion!.reduce((s, c) => s + c.count, 0)).toBe(answered);
    }
  });
});

describe('area names from the results (AN-065, MOD-033)', () => {
  const named = (item: AnalysisItem, name: string): AnalysisItem => ({
    ...item,
    textureAreas: { chosen: { ...item.textureAreas!.chosen!, name } },
  });
  it('MOD-033: an area is named as the newest first attempt that chose it named it (its own model version)', () => {
    const rs = [
      result('u1', 50, [named(texture('B'), 'Starý název')], { created: 100 }),
      result('u2', 60, [named(texture('B'), 'Nový název')], { created: 200 }),
      result('u3', 70, [named(texture('B'), 'Prostřední')], { created: 150 }),
    ];
    expect(analyse(rs).get('q1')!.areaConfusion).toEqual([{ ...cell('#0f0', 3), areaName: 'Nový název' }]);
  });
  it('AN-065: the same area id under other letters and colours (a recolour) is one row', () => {
    const recoloured = [
      { letter: 'A', color: '#f00' },
      { letter: 'B', color: '#abc' },
      { letter: 'C', color: '#00f' },
    ];
    const sameId = (letter: string): AnalysisItem => ({
      ...texture(letter, recoloured),
      textureAreas: { chosen: areaOf('#0f0') },
    });
    const rs = [result('u1', 50, [texture('B')]), result('u2', 50, [sameId('B')])];
    expect(analyse(rs).get('q1')!.areaConfusion).toEqual([cell('#0f0', 2)]);
  });
  it('a result without the chosen area (no textureAreas) does not count in the matrix, and does not crash', () => {
    const bare: AnalysisItem = { ...texture('B'), textureAreas: undefined };
    expect(analyse([result('u1', 50, [bare])]).get('q1')!.areaConfusion).toEqual([]);
  });
});

describe('edited questions: each wording is analysed on its own (ASM-080)', () => {
  const at = (n: number) => ({ created: n });
  const of = (wording: string, item: AnalysisItem): AnalysisItem => ({ ...item, wording });
  it('a question changed from single choice to open text keeps its option ids apart from the texts', () => {
    const rs = [
      result('u1', 10, [of('a', single('incorrect', 'w1'))], at(100)),
      result('u2', 20, [of('a', single('incorrect', 'w1'))], at(110)),
      result('u3', 30, [of('b', open('incorrect', 'lebka'))], at(200)),
      result('u4', 40, [of('b', open('incorrect', 'lebka'))], at(210)),
      result('u5', 50, [of('b', open('incorrect', 'lebka'))], at(220)),
    ];
    const out = analyseRaw(rs);
    expect(out.get(analysisKey('q1', 'b'))).toMatchObject({ analysedStudents: 3, wrongAnswers: [] });
    expect(out.get(analysisKey('q1', 'a'))).toMatchObject({ analysedStudents: 2, wrongAnswers: [] });
  });
  it('a texture question re-pointed to another texture does not pool picks of the old texture’s areas', () => {
    const rs = [
      ...[1, 2, 3, 4, 5].map((i) => result(`old${i}`, i, [of('old', texture('B'))], at(100 + i))),
      ...[1, 2, 3, 4, 5].map((i) => result(`new${i}`, i, [of('new', texture(i === 1 ? 'C' : 'B'))], at(200 + i))),
    ];
    const out = analyseRaw(rs);
    expect(out.get(analysisKey('q1', 'old'))!.areaConfusion).toEqual([cell('#0f0', 5)]);
    expect(out.get(analysisKey('q1', 'new'))!.areaConfusion).toEqual([cell('#0f0', 4), cell('#00f', 1)]);
  });
});

describe('thresholds of a split question count only the first attempts with that very wording (ASM-080)', () => {
  it('10 attempts without the question, 1 with wording a and 1 with wording b: both are below every threshold', () => {
    const rs = [
      ...Array.from({ length: 10 }, (_, i) => result(`without${i}`, 100 - i, [])),
      result('a', 50, [{ ...single('incorrect', 'w1'), wording: 'a' }]),
      result('b', 40, [{ ...single('incorrect', 'w1'), wording: 'b' }]),
    ];
    const out = analyseRaw(rs);
    for (const wording of ['a', 'b'])
      expect(out.get(analysisKey('q1', wording))).toMatchObject({
        analysedStudents: 1,
        discrimination: null,
        wrongAnswers: [],
      });
  });
});

describe('a question is split by any result, also a repeated one (ASM-080)', () => {
  it('10 without the question, 1 first attempt with it who repeats with the new wording: the old row has 1', () => {
    const old = { ...single('incorrect', 'w1'), wording: 'a' };
    const rs = [
      ...Array.from({ length: 10 }, (_, i) => result(`without${i}`, 100 - i, [])),
      result('u', 50, [old], { created: 10 }),
      result('u', 60, [{ ...single('incorrect', 'w1'), wording: 'b' }], { created: 20, attemptNumber: 2 }),
    ];
    for (const order of [rs, [...rs].reverse()])
      expect(analyseRaw(order).get(analysisKey('q1', 'a'))).toMatchObject({
        analysedStudents: 1,
        discrimination: null,
        wrongAnswers: [],
      });
  });
});

describe('the phases of the analysis', () => {
  const first = (rs: readonly AnalysisInput[]) => {
    const c = new FirstAttemptCollector();
    for (const r of rs) c.add(r);
    return c.sorted();
  };
  const class_ = (size: number, item: (i: number) => AnalysisItem) =>
    Array.from({ length: size }, (_, i) => result(`u${i}`, 100 - i, [item(i)]));

  it.each([
    ['nobody', 0, false, undefined],
    ['too few for detail', MIN_DETAIL_STUDENTS - 1, false, 0],
    ['detail, no discrimination yet', MIN_DETAIL_STUDENTS, false, MIN_DETAIL_STUDENTS],
    ['enough to discriminate', DISCRIMINATION_MIN_STUDENTS, true, DISCRIMINATION_MIN_STUDENTS],
  ])('counts: %s', (_name, size, enough, wrong) => {
    const counts = countQuestions(first(class_(size, () => single('incorrect', 'x'))));
    const q = counts.questions.get('q1');
    expect(counts.enough).toBe(enough);
    expect(q?.results).toBe(size === 0 ? undefined : size);
    expect(q && (q.wrong.get('x') ?? 0)).toBe(wrong);
    expect(q && q.up.n + q.low.n > 0).toBe(q && enough);
  });

  const counted: QuestionCounts = {
    type: 'SINGLE_CHOICE',
    results: 4,
    correct: 1,
    unanswered: 2,
    timedOut: 1,
    up: { n: 2, ok: 2 },
    low: { n: 2, ok: 1 },
    wrong: new Map([
      ['b', 1],
      ['a', 1],
    ]),
    areas: new Map(),
  };
  const shaped = {
    correctShare: 0.25,
    unansweredShare: 0.5,
    discrimination: 0.5,
    timedOutShare: 0.25,
    wrongAnswers: [
      { kind: 'item', itemId: 'a', count: 1 },
      { kind: 'item', itemId: 'b', count: 1 },
    ],
    areaConfusion: null,
  };
  it.each([
    ['shares and wrong options', counted, true, shaped],
    ['no discrimination for a small class', counted, false, { ...shaped, discrimination: null }],
    ['a text one student wrote is dropped', { ...counted, type: 'OPEN_TEXT' }, true, { ...shaped, wrongAnswers: [] }],
    [
      'areas by count',
      {
        ...counted,
        type: 'TEXTURE_CLICK',
        wrong: new Map(),
        areas: new Map([
          ['a1', { count: 1, name: 'A', at: 1, user: 'u' }],
          ['a2', { count: 3, name: 'B', at: 1, user: 'u' }],
        ]),
      },
      true,
      {
        ...shaped,
        wrongAnswers: [],
        areaConfusion: [
          { chosenAreaId: 'a2', areaName: 'B', count: 3 },
          { chosenAreaId: 'a1', areaName: 'A', count: 1 },
        ],
      },
    ],
  ])('shapes: %s', (_name, counts, enough, expected) => {
    expect(shapeAnalysis({ enough, questions: new Map([['q1', counts]]) }).get('q1')).toEqual(expected);
  });
});
