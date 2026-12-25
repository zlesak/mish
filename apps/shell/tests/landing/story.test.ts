// #611: the quiz and what the stage shows for the state of the page.
import { describe, expect, it } from 'vitest';
import { QUIZ } from '../../src/landing/anatomy';
import {
  highlightFor,
  labelsFor,
  QUIZ_START,
  quizReducer,
  storyShot,
  STORY_START,
  type QuizState,
  type StoryState,
} from '../../src/landing/story';
import { NEUTRAL_VIEWS, type ScanViews } from '../../src/landing/stage';

/** Made-up views: the real ones come with the model. */
const views: ScanViews = {
  ...NEUTRAL_VIEWS,
  areaRoll: { wide: 0.1, narrow: 0.2 },
  areas: { 'linea pectinea': { direction: [1, 0, 0], size: 1 } },
  questions: { 'trochanter minor': { direction: [0, 1, 0], height: 0.5 } },
};

const right = (index: number) => QUIZ[index]!.options.indexOf(QUIZ[index]!.ask);
const at = (over: Partial<StoryState>): StoryState => ({ ...STORY_START, ...over });

describe('the quiz', () => {
  it('counts right answers once, moves on only after an answer and starts again', () => {
    let quiz: QuizState = QUIZ_START;
    expect(quizReducer(quiz, { type: 'next' })).toBe(quiz);
    quiz = quizReducer(quiz, { type: 'answer', option: right(0) });
    expect(quizReducer(quiz, { type: 'answer', option: 0 })).toBe(quiz);
    expect(quiz.score).toBe(1);
    quiz = quizReducer(quiz, { type: 'next' });
    quiz = quizReducer(quiz, { type: 'answer', option: (right(1) + 1) % 4 });
    expect(quiz).toMatchObject({ index: 1, score: 1 });
    expect(quizReducer(quiz, { type: 'restart' })).toBe(QUIZ_START);
  });

  it('every question asks for one of its own options', () => {
    for (const question of QUIZ) expect(question.options).toContain(question.ask);
  });

  it('marks the chosen and the right letter after a wrong answer, and highlights the right area', () => {
    const option = (right(0) + 1) % 4;
    const state = at({ scene: 'quiz', quiz: { index: 0, answer: option, score: 0 } });
    const letters = labelsFor(state, 'wide').map((label) => label.letter);
    expect(letters[option]).toBe('wrong');
    expect(letters[right(0)]).toBe('right');
    expect(highlightFor(state)).toBe(QUIZ[0]!.ask);
  });

  it('before an answer and after the last question nothing is highlighted', () => {
    expect(highlightFor(at({ scene: 'quiz' }))).toBeNull();
    const done = at({ scene: 'quiz', quiz: { index: QUIZ.length, answer: null, score: 3 } });
    expect(labelsFor(done, 'wide')).toEqual([]);
    expect(storyShot(done, 'wide', views).area).toBeUndefined();
  });
});

describe('the stage for a step', () => {
  it('takes the direction, distance and quiz place from the views of the model', () => {
    const chosen = storyShot(at({ scene: 'model', modelArea: 'linea pectinea' }), 'wide', views);
    expect(chosen).toMatchObject({ direction: [1, 0, 0], size: 1, roll: 0.1 });
    // Without a view the area's own normal gives the direction.
    expect(storyShot(at({ scene: 'chapter' }), 'wide', views).direction).toBeUndefined();
    expect(storyShot(at({ scene: 'quiz' }), 'wide', views)).toMatchObject({
      direction: [0, 1, 0],
      at: [0.5, 0.5, 0.5],
    });
  });

  it('turns to the chosen area in the chapter and in the list', () => {
    expect(storyShot(at({ scene: 'chapter' }), 'wide', views).area).toBe('caput femoris');
    expect(storyShot(at({ scene: 'model', modelArea: 'linea pectinea' }), 'wide', views).area).toBe('linea pectinea');
    expect(storyShot(at({ scene: 'model' }), 'wide', views).area).toBeUndefined();
  });

  it('a narrow screen has its own shots and fewer labels at the opening', () => {
    expect(storyShot(STORY_START, 'narrow', views)).not.toEqual(storyShot(STORY_START, 'wide', views));
    expect(labelsFor(STORY_START, 'narrow').length).toBe(labelsFor(STORY_START, 'wide').length - 1);
  });
});
