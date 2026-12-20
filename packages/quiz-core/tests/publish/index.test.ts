import { describe, expect, it } from 'vitest';
import { areasOf, sampleQuiz } from '../fixtures.js';
import type { Quiz } from '../../src/types/index.js';
import { checkQuizForPublish, checkQuizRefs, quizModelIds, type ModelCheckRef } from '../../src/publish/index.js';

const refs = (m: ModelCheckRef | null, chapterExists?: boolean) => ({
  models: new Map(m ? [['model-1', m]] : []),
  ...(chapterExists === undefined ? {} : { chapterExists }),
});
const published: ModelCheckRef = { published: true, areas: { 'tex-1': areasOf(['#aabbcc', '#112233']) } };
const codes = (f: { pointer: string; code: string }[]) => f.map((x) => `${x.pointer} ${x.code}`);

describe('references of texture questions (R43)', () => {
  it('R43: saving needs an existing model with the texture; a draft model and any area are fine', () => {
    expect(codes(checkQuizRefs(sampleQuiz, refs(null), 'save'))).toEqual(['/questions/5/modelId MODEL_NOT_FOUND']);
    expect(codes(checkQuizRefs(sampleQuiz, refs({ published: false, areas: { other: [] } }), 'save'))).toEqual([
      '/questions/5/textureId TEXTURE_NOT_FOUND',
    ]);
    expect(checkQuizRefs(sampleQuiz, refs({ published: false, areas: { 'tex-1': [] } }), 'save')).toEqual([]);
  });

  it('R43: publishing needs a published model (MODEL_NOT_PUBLISHED with pointer and question)', () => {
    expect(checkQuizForPublish(sampleQuiz, refs({ ...published, published: false }))).toEqual([
      { pointer: '/questions/5/modelId', code: 'MODEL_NOT_PUBLISHED', params: { question: 6 } },
    ]);
  });

  it('R43: publishing needs the key area in the texture CSV (AREA_NOT_FOUND)', () => {
    expect(
      codes(checkQuizForPublish(sampleQuiz, refs({ published: true, areas: { 'tex-1': areasOf(['#000000']) } }))),
    ).toEqual(['/questions/5/key/areaId AREA_NOT_FOUND']);
    expect(checkQuizForPublish(sampleQuiz, refs(published))).toEqual([]);
  });

  it('R43: a texture id inherited from the prototype is not a texture', () => {
    const q = { ...sampleQuiz, questions: [{ ...sampleQuiz.questions[5]!, textureId: 'constructor' }] } as Quiz;
    expect(codes(checkQuizRefs(q, refs(published), 'save'))).toEqual(['/questions/0/textureId TEXTURE_NOT_FOUND']);
  });

  it('QZ-004: publishing a quiz whose chapter is gone is refused; without a chapter it is fine', () => {
    const inChapter = { ...sampleQuiz, chapterId: 'ch-1' };
    expect(codes(checkQuizForPublish(inChapter, refs(published, false)))).toEqual(['/chapterId CHAPTER_NOT_FOUND']);
    expect(checkQuizForPublish(inChapter, refs(published, true))).toEqual([]);
  });

  it('#58: an invalid quiz cannot be published (validation findings first)', () => {
    expect(codes(checkQuizForPublish({ ...sampleQuiz, name: '' }, refs(published)))).toEqual(['/name QUIZ_NAME_EMPTY']);
  });

  it('R43: model ids of texture questions, distinct, for QuizModelsChanged', () => {
    const two = { ...sampleQuiz, questions: [...sampleQuiz.questions, sampleQuiz.questions[5]!] };
    expect(quizModelIds(two)).toEqual(['model-1']);
  });
});
