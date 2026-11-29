// Spectral function for the rule mish-answer-key-markers (.spectral.yaml, AUTH-025; M2-1 re-review NITs A and B). The
// rule mish-student-no-answer-key finds an answer key by its schema's `x-mish-answer-key: true` marker and lets a
// property that only looks like a key through with `x-mish-answer-key: false`. Both markers are therefore part of the
// guard and are checked here, on the unresolved components of each file:
//  B. every schema named like an answer key (Answer, AnswerBase, QuizWithAnswers, each *AnswerData) carries the
//     marker `true`, so a new key schema cannot slip past the identity net unmarked;
//  A. the exemption `false` is allowed only where it is listed below (with the reason in the contract): a new
//     exemption is a reviewed change of this list, not a line anyone can add next to a real key.

const KEY_SCHEMA = /^(Answer|AnswerBase|QuizWithAnswers|[A-Za-z0-9]*AnswerData)$/;

/** schema.path.to.property, relative to components.schemas of its file. */
const EXEMPTIONS = new Set([
  // Whether the student's own answer was right: his result, not the key (assessment.yaml).
  'QuizValidationQuestion.properties.isCorrect',
]);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function falseMarkers(node, path, out) {
  if (!isObject(node) && !Array.isArray(node)) return;
  if (isObject(node) && node['x-mish-answer-key'] === false) out.push(path);
  for (const [key, value] of Object.entries(node)) falseMarkers(value, [...path, key], out);
}

export default function mishAnswerKeyMarkers(schemas, _options, context) {
  if (!isObject(schemas)) return [];
  const results = [];
  for (const [name, schema] of Object.entries(schemas)) {
    if (KEY_SCHEMA.test(name) && !(isObject(schema) && schema['x-mish-answer-key'] === true))
      results.push({
        message: `${name}: an answer-key schema must carry x-mish-answer-key: true (AUTH-025)`,
        path: [...context.path, name],
      });
    const found = [];
    falseMarkers(schema, [name], found);
    for (const path of found)
      if (!EXEMPTIONS.has(path.join('.')))
        results.push({
          message: `${path.join('.')}: x-mish-answer-key: false is not an allowed exemption (scripts/api/spectral-functions/mishAnswerKeyMarkers.js)`,
          path: [...context.path, ...path],
        });
  }
  return results;
}
