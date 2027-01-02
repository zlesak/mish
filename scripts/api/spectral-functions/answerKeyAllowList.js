// The reviewed exceptions of the answer-key rules (AUTH-025, .spectral.yaml; ADR 0006 R45, R47). Both lists name
// `Schema.properties.property` relative to components.schemas of the contract file. A new entry is a reviewed change
// of this file, never a marker someone adds next to a real key; mishAnswerKeyMarkers.js rejects a marker anywhere else.

/**
 * `x-mish-answer-key: false`: a property that is derived from the student's own answer, not the key, so a student may
 * receive it. (It also lifts the name net of mishNoAnswerKey for a property named like a key.)
 */
export const NOT_A_KEY = new Set([
  // Grading of the student's own answer: correct / incorrect / unanswered (R45).
  'QuizResultItem.properties.outcome',
  // Points of the student's own answer (0 or maxPoints): the same information as outcome.
  'QuizResultItem.properties.points',
  // model.yaml (ADR 0009 R88): the stable id of an area of the model (as visible as the CSV); which area is correct is
  // only in TextureClickAnswerKey.
  'TextureArea.properties.areaId',
  // chapter.yaml (CH-050, #615): the same area id as the area the text opens on; no quiz is involved.
  'MainArea.properties.areaId',
  // chapter.yaml (CH-078): the same area id in the public sample's models; the sample holds no quiz.
  'PublicTextureArea.properties.areaId',
]);

/**
 * `x-mish-answer-key-reveal: <decision>`: a property that holds the real key and that the server sends to a student
 * only under the decision's condition (R47: closed attempt and showCorrectAnswers on). mishNoAnswerKey does not descend
 * into it; the service test of the condition holds the rule there (M3-5 canary test). The value is the one schema of
 * the same file the property may hold: exactly a $ref (or allOf with that single $ref) to it, nothing else inside.
 */
export const REVEALED_KEY = new Map([
  ['QuizResultItem.properties.correctAnswer', 'CorrectAnswer'],
  // analytics.yaml (ADR 0008 R76, AN-032): the area the student should have picked, named – the key in the student's
  // terms; the summary carries it only for a result that may show correct answers (R47).
  ['WeakSpot.properties.areas', 'WeakSpotAreas'],
  ['ModelAreaRecommendation.properties.area', 'LearningArea'],
]);
