/** The interactive part of the landing page as data (#611): its state, and what the stage shows for it. */
import type { StageShot } from '@mish/3d-viewer';
import { LETTERS, QUIZ } from './anatomy';
import type { ScanViews, StageLayout } from './stage';

export type Scene = 'intro' | 'chapter' | 'model' | 'quiz';
export const SCENES: readonly Scene[] = ['intro', 'chapter', 'model', 'quiz'];

export interface QuizState {
  readonly index: number;
  /** The chosen option of the current question. */
  readonly answer: number | null;
  readonly score: number;
}

export const QUIZ_START: QuizState = { index: 0, answer: null, score: 0 };

export type QuizAction = { type: 'answer'; option: number } | { type: 'next' } | { type: 'restart' };

export function quizReducer(state: QuizState, action: QuizAction): QuizState {
  if (action.type === 'restart') return QUIZ_START;
  const question = QUIZ[state.index];
  if (!question) return state;
  if (action.type === 'next') return state.answer === null ? state : { ...state, index: state.index + 1, answer: null };
  if (state.answer !== null || !question.options[action.option]) return state;
  const right = question.options[action.option] === question.ask;
  return { ...state, answer: action.option, score: state.score + (right ? 1 : 0) };
}

export interface StoryState {
  readonly scene: Scene;
  readonly chapterArea: string;
  readonly modelArea: string | null;
  readonly paint: boolean;
  readonly quiz: QuizState;
}

export const STORY_START: StoryState = {
  scene: 'intro',
  chapterArea: 'caput femoris',
  modelArea: null,
  paint: false,
  quiz: QUIZ_START,
};

// Wide: the stage fills the window and a card covers its left side. Narrow: the stage is a band above the content.
const spot = (layout: StageLayout): [number, number] => (layout === 'wide' ? [0.69, 0.52] : [0.5, 0.5]);
const zoom = (layout: StageLayout) => (layout === 'wide' ? 1 : 0.95);

const wholeShot = (views: ScanViews, layout: StageLayout, direction: StageShot['direction']): StageShot => ({
  direction,
  roll: views.wholeRoll[layout],
  size: layout === 'wide' ? 0.86 : 0.95,
  center: spot(layout),
});

const areaShot = (views: ScanViews, layout: StageLayout, area: string): StageShot => ({
  area,
  direction: views.areas[area]?.direction,
  roll: views.areaRoll[layout],
  size: (views.areas[area]?.size ?? views.areaSize) * zoom(layout),
  center: spot(layout),
});

/** What the camera shows of the scan. */
export function scanShot(state: StoryState, layout: StageLayout, views: ScanViews): StageShot {
  const { scene, chapterArea, modelArea, quiz } = state;
  if (scene === 'intro') return { ...views.intro[layout], sway: true };
  if (scene === 'chapter') return areaShot(views, layout, chapterArea);
  if (scene === 'model') return modelArea ? areaShot(views, layout, modelArea) : wholeShot(views, layout, views.list);
  const question = QUIZ[quiz.index];
  const view = question && views.questions[question.ask];
  if (!view) return wholeShot(views, layout, views.done);
  return {
    direction: view.direction,
    at: [0.5, view.height, 0.5],
    size: views.quizSize * zoom(layout),
    center: spot(layout),
  };
}

/** The stand-in model has no areas: it only moves out of the card's way. */
export function standInShot({ scene }: StoryState, layout: StageLayout): StageShot {
  const view = { direction: [0, 0.574, 0.819] as const };
  if (scene === 'intro')
    return layout === 'wide'
      ? { ...view, size: 0.62, center: [0.74, 0.45], sway: true }
      : { ...view, size: 0.62, center: [0.5, 0.5], sway: true };
  return { ...view, size: layout === 'wide' ? 0.6 : 0.62, center: spot(layout) };
}

/** The area drawn on the model: the one the reader chose, and in the quiz the right one after the answer. */
export function highlightFor({ scene, chapterArea, modelArea, quiz }: StoryState): string | null {
  if (scene === 'chapter') return chapterArea;
  if (scene === 'model') return modelArea;
  if (scene === 'quiz' && quiz.answer !== null) return QUIZ[quiz.index]?.ask ?? null;
  return null;
}

export interface AreaLabel {
  readonly id: string;
  readonly area: string;
  readonly text: string;
  readonly side: 'left' | 'right';
  /** A quiz letter instead of a name. */
  readonly letter?: 'open' | 'right' | 'wrong' | undefined;
}

const named = (area: string, side: AreaLabel['side'] = 'right'): AreaLabel => ({
  id: area,
  area,
  text: area,
  side,
});

export function labelsFor(state: StoryState, layout: StageLayout): AreaLabel[] {
  const { scene, chapterArea, modelArea, quiz } = state;
  if (scene === 'intro')
    return [
      named('caput femoris'),
      named('trochanter major', 'left'),
      ...(layout === 'wide' ? [named('linea intertrochanterica', 'left')] : []),
    ];
  if (scene === 'chapter') return [named(chapterArea)];
  if (scene === 'model') return modelArea ? [named(modelArea)] : [];
  const question = QUIZ[quiz.index];
  if (!question) return [];
  return question.options.map((area, option) => ({
    id: `option-${option}`,
    area,
    text: LETTERS[option]!,
    side: 'right',
    letter: quiz.answer === null ? 'open' : area === question.ask ? 'right' : option === quiz.answer ? 'wrong' : 'open',
  }));
}
