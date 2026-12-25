/**
 * What the landing page says about the femur (#611): the structures (Latin, the same in every language; the areas of the
 * models carry the same names), the terms of the chapter and the quiz. Anatomy only: the camera's views come with each
 * model (stage.ts `ScanViews`).
 */
/** The terms of the chapter's two paragraphs, by the placeholder of the text (`landing.chapter.p1`, `p2`). */
export const CHAPTER_TERMS = [
  { head: 'caput femoris', neck: 'collum femoris' },
  {
    major: 'trochanter major',
    minor: 'trochanter minor',
    line: 'linea intertrochanterica',
    crest: 'crista intertrochanterica',
  },
] as const;

export interface Question {
  readonly ask: string;
  readonly options: readonly string[];
  /** Names the question's texts in `landing.quiz.why` and `landing.quiz.names`. */
  readonly why: 'trochanterMinor' | 'condylusMedialis' | 'faciesPatellaris';
}

export const QUIZ: readonly Question[] = [
  {
    ask: 'trochanter minor',
    options: ['trochanter major', 'crista intertrochanterica', 'caput femoris', 'trochanter minor'],
    why: 'trochanterMinor',
  },
  {
    ask: 'condylus medialis',
    options: ['condylus lateralis', 'fossa intercondylaris', 'condylus medialis', 'facies poplitea'],
    why: 'condylusMedialis',
  },
  {
    ask: 'facies patellaris',
    options: ['epicondylus medialis', 'facies patellaris', 'epicondylus lateralis'],
    why: 'faciesPatellaris',
  },
];

export const LETTERS = ['A', 'B', 'C', 'D'] as const;
