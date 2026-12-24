/**
 * What the landing page says about the femur (#611): the structures (Latin, the same in every language; the areas of the
 * scan carry the same names), the terms of the chapter and the quiz. Anatomy only: nothing measured on the scan is here,
 * the camera's views of it come with the scan (stage.ts `ScanViews`).
 */
export const STRUCTURES: readonly string[] = [
  'caput femoris',
  'collum femoris',
  'trochanter major',
  'trochanter minor',
  'fossa trochanterica',
  'linea intertrochanterica',
  'crista intertrochanterica',
  'tuberositas glutealis',
  'linea pectinea',
  'labium mediale lineae asperae',
  'labium laterale lineae asperae',
  'linea supracondylaris medialis',
  'linea supracondylaris lateralis',
  'facies poplitea',
  'condylus medialis',
  'condylus lateralis',
  'epicondylus medialis',
  'epicondylus lateralis',
  'fossa intercondylaris',
  'facies patellaris',
];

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
