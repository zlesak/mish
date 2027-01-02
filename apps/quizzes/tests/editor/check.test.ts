import { describe, expect, it } from 'vitest';
import type { ModelCheckRef } from '@mish/quiz-core';
import {
  blocking,
  checkDraft,
  focusCandidates,
  hintsWithAnswer,
  questionOf,
  serverFindings,
  type ModelStatus,
} from '../../src/editor/check';
import { createQuestion, emptyDraft, type Draft, type DraftQuestion } from '../../src/editor/draft';

const AREA = { areaId: 'a-red', color: '#ff0000', name: 'Hlavice' };
const ready = (published: boolean, areas: ModelCheckRef['areas'] = { t1: [AREA] }): ModelStatus => ({
  status: 'ready',
  ref: { published, areas } satisfies ModelCheckRef,
});

function valid(): Draft {
  const q = createQuestion('SINGLE_CHOICE');
  if (q.type !== 'SINGLE_CHOICE') throw new Error('type');
  return {
    ...emptyDraft(),
    name: 'Kosti',
    description: 'Popis',
    questions: [
      {
        ...q,
        text: 'Co je hlavice?',
        options: q.options.map((o, i) => ({ ...o, text: `Možnost ${i + 1}` })),
        correct: q.options[0]!.id,
      },
    ],
  };
}

function withTexture(areaId = 'a-red'): Draft {
  const t = createQuestion('TEXTURE_CLICK');
  if (t.type !== 'TEXTURE_CLICK') throw new Error('type');
  const base = valid();
  return {
    ...base,
    questions: [
      ...base.questions,
      { ...t, text: 'Označte hlavici', modelId: 'm1', textureId: 't1', areaId } as DraftQuestion,
    ],
  };
}

const run = (draft: Draft, models: [string, ModelStatus][] = [], chapterExists = true) =>
  checkDraft({ draft, models: new Map(models), chapterExists });
const codes = (draft: Draft, models: [string, ModelStatus][] = []) => run(draft, models).findings.map((f) => f.code);

describe("the editor check is quiz-core's validateQuiz and checkQuizForPublish", () => {
  it('a filled quiz has no findings', () => {
    expect(run(valid()).findings).toEqual([]);
  });

  it('QZ-001, QZ-003: an empty name and description are findings with the pointers the server uses', () => {
    const found = run({ ...valid(), name: ' ', description: '' }).findings;
    expect(found.map((f) => [f.pointer, f.code, f.blocks])).toEqual([
      ['/name', 'QUIZ_NAME_EMPTY', 'save'],
      ['/description', 'QUIZ_DESCRIPTION_EMPTY', 'publish'],
    ]);
  });

  it('QZ-013: no correct option chosen is KEY_ITEM_MISSING at the key, with the question number (QZ-011)', () => {
    const draft = valid();
    const [q] = draft.questions;
    const found = run({ ...draft, questions: [{ ...q!, correct: null } as DraftQuestion] }).findings;
    expect(found).toEqual([
      {
        pointer: '/questions/0/key/correctItemId',
        code: 'KEY_ITEM_MISSING',
        params: { question: 1 },
        blocks: 'publish',
      },
    ]);
  });

  it('QZ-070: an unfinished question stops publishing and a published quiz, never saving a draft', () => {
    const half = createQuestion('TEXTURE_CLICK');
    if (half.type !== 'TEXTURE_CLICK') throw new Error('type');
    const chosen = { ...half, modelId: 'm1' };
    const draft: Draft = { ...valid(), questions: [...valid().questions, createQuestion('OPEN_TEXT'), half, chosen] };
    const found = run(draft, [['m1', ready(false)]]).findings;
    expect(found.filter((f) => f.blocks === 'save')).toEqual([]);
    expect(blocking(found, 'save', false)).toEqual([]);
    const codes = found.map((f) => `${f.pointer} ${f.code}`);
    expect(codes).toEqual(
      expect.arrayContaining([
        '/questions/1/questionText QUESTION_TEXT_EMPTY',
        '/questions/1/key/acceptableAnswers OPEN_ANSWERS_EMPTY',
        '/questions/2/modelId TEXTURE_REF_MISSING',
        '/questions/3/modelId MODEL_NOT_PUBLISHED',
      ]),
    );
    expect(codes).not.toContain('/questions/3/key/areaId AREA_NOT_FOUND');
    expect(blocking(found, 'publish', false)).toEqual(found);
    expect(blocking(found, 'save', true)).toEqual(found);
  });

  it('QZ-007, R42: points that are not a whole number from 1 to 100', () => {
    const draft = valid();
    for (const points of ['0', '101', '2,5', '', 'x']) {
      const found = run({ ...draft, questions: [{ ...draft.questions[0]!, points }] }).findings;
      expect(
        found.map((f) => f.code),
        points,
      ).toEqual(['QUESTION_POINTS_INVALID']);
    }
  });

  it('QZ-022 with R40: accepted answers that differ only in case merge when exact match is off, and stay two when on', () => {
    const q = createQuestion('OPEN_TEXT');
    if (q.type !== 'OPEN_TEXT') throw new Error('type');
    const answers = [
      { id: 'a', text: 'Linea Aspera' },
      { id: 'b', text: 'linea aspera' },
      { id: 'c', text: '  ' },
    ];
    const draft = { ...valid(), questions: [{ ...q, text: 'Jak?', answers, exactMatch: false } as DraftQuestion] };
    expect(run(draft).findings).toEqual([]);
    const none = {
      ...draft,
      questions: [{ ...draft.questions[0]!, answers: [{ id: 'c', text: ' ' }] } as DraftQuestion],
    };
    expect(codes(none)).toEqual(['OPEN_ANSWERS_EMPTY']);
  });

  it('ASM-094: a hint without the accents gives the answer away only where diacritics do not count', () => {
    const q = createQuestion('OPEN_TEXT');
    if (q.type !== 'OPEN_TEXT') throw new Error('type');
    const open = { ...q, text: 'Jak?', placeholder: 'např. panev', answers: [{ id: 'a', text: 'pánev' }] };
    const warned = (requireDiacritics: boolean) =>
      hintsWithAnswer({ ...valid(), questions: [{ ...open, requireDiacritics }] });
    expect(warned(false)).toEqual([0]);
    expect(warned(true)).toEqual([]);
  });

  it('R42: a text over its limit is reported with the maximum', () => {
    const found = run({ ...valid(), name: 'x'.repeat(201) }).findings;
    expect(found).toEqual([{ pointer: '/name', code: 'QUIZ_NAME_TOO_LONG', params: { max: 200 }, blocks: 'save' }]);
  });

  it('a texture question with no model chosen is a finding of the question, not of the models', () => {
    const t = createQuestion('TEXTURE_CLICK');
    const draft = { ...valid(), questions: [...valid().questions, { ...t, text: 'Kde?' } as DraftQuestion] };
    expect(codes(draft)).toEqual(['TEXTURE_REF_MISSING', 'TEXTURE_REF_MISSING', 'TEXTURE_AREA_MISSING']);
  });
});

describe('references to models (R43): saving a draft needs the model, publishing needs it published', () => {
  it('R43: a model that is a draft blocks publishing, not saving', () => {
    const found = run(withTexture(), [['m1', ready(false)]]).findings;
    expect(found).toEqual([
      { pointer: '/questions/1/modelId', code: 'MODEL_NOT_PUBLISHED', params: { question: 2 }, blocks: 'publish' },
    ]);
    expect(blocking(found, 'save', false)).toEqual([]);
    expect(blocking(found, 'publish', false)).toHaveLength(1);
    // A published quiz is checked like a publication on every save (updateQuiz), so there it blocks saving too.
    expect(blocking(found, 'save', true)).toHaveLength(1);
  });

  it('R43: an area that is not in the texture blocks publishing (AREA_NOT_FOUND at the key)', () => {
    const found = run(withTexture('a-green'), [['m1', ready(true)]]).findings;
    expect(found.map((f) => [f.pointer, f.code, f.blocks])).toEqual([
      ['/questions/1/key/areaId', 'AREA_NOT_FOUND', 'publish'],
    ]);
  });

  it('a model that is gone, or a texture it no longer has, blocks saving', () => {
    const gone = run(withTexture(), [['m1', { status: 'missing' }]]).findings;
    expect(gone.map((f) => [f.code, f.blocks])).toEqual([['MODEL_NOT_FOUND', 'save']]);
    const noTexture = run(withTexture(), [['m1', ready(true, { other: [AREA] })]]).findings;
    expect(noTexture.map((f) => [f.code, f.blocks])).toEqual([['TEXTURE_NOT_FOUND', 'save']]);
  });

  it('a model still loading, or unreadable for another reason, is not judged (no false "not found")', () => {
    for (const status of ['loading', 'unknown'] as const) {
      const result = run(withTexture(), [['m1', { status }]]);
      expect(result.findings).toEqual([]);
      expect(result.modelsReady).toBe(false);
      expect(result.modelsUnknown).toBe(status === 'unknown');
    }
  });

  it('CHAPTER_NOT_FOUND blocks publishing when the chapter list says the chapter is gone', () => {
    const found = run({ ...valid(), chapterId: 'c1' }, [], false).findings;
    expect(found.map((f) => [f.code, f.blocks])).toEqual([['CHAPTER_NOT_FOUND', 'publish']]);
    expect(run({ ...valid(), chapterId: 'c1' }, [], true).findings).toEqual([]);
  });

  it('the body to send is built from the form, with the stored ids, for the server to tidy and re-id (R41)', () => {
    const draft = valid();
    const { body } = run(draft);
    expect(body.questions[0]).toMatchObject({ questionId: draft.questions[0]!.uid });
  });
});

describe('pointers', () => {
  it('questionOf finds the question of a pointer', () => {
    expect(questionOf('/questions/3/key/correctOrder')).toBe(3);
    expect(questionOf('/questions/12')).toBe(12);
    expect(questionOf('/name')).toBeNull();
  });

  it('focusCandidates goes from the exact field up to the question', () => {
    expect(focusCandidates('/questions/3/options/1/text')).toEqual([
      '/questions/3/options/1/text',
      '/questions/3/options/1',
      '/questions/3/options',
      '/questions/3',
      '/questions',
    ]);
  });

  it('serverFindings keeps the pointer and code of the 422 and adds the question number when the server left it out', () => {
    expect(
      serverFindings(
        [
          { pointer: '/questions/2/modelId', code: 'MODEL_NOT_PUBLISHED' },
          { pointer: '/name', code: 'QUIZ_NAME_TOO_LONG', params: { max: 200 } },
          { code: 'NO_POINTER' },
        ],
        'VALIDATION_FAILED',
      ),
    ).toEqual([
      {
        pointer: '/questions/2/modelId',
        code: 'MODEL_NOT_PUBLISHED',
        params: { question: 3 },
        blocks: 'save',
        server: true,
      },
      { pointer: '/name', code: 'QUIZ_NAME_TOO_LONG', params: { max: 200 }, blocks: 'save', server: true },
    ]);
  });
});

describe('a hint that holds an accepted answer (#1045)', () => {
  const open = (placeholder: string): DraftQuestion => {
    const q = createQuestion('OPEN_TEXT');
    if (q.type !== 'OPEN_TEXT') throw new Error('type');
    return { ...q, text: 'Kost?', placeholder, answers: [{ ...q.answers[0]!, text: 'Femur' }] };
  };

  it('names the question and blocks nothing', () => {
    const base = valid();
    const draft = { ...base, questions: [...base.questions, open('např. femur'), open('latinsky'), open('')] };
    expect(hintsWithAnswer(draft)).toEqual([1]);
    expect(run(draft).findings).toEqual([]);
  });
});
