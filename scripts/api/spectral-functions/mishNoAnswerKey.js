// Spectral function for the rule mish-student-no-answer-key (.spectral.yaml, #73, docs/domain-rules.md AUTH-025): no
// response of an operation a student can call may contain the answer key of a quiz. A student can call an operation
// whose x-mish-roles is [] (any signed-in user) or names student, and a public one (x-mish-public).
//
// Two nets, both at any depth (Spectral hands over the resolved document, so $ref chains across files, allOf/oneOf/
// anyOf, items and nested properties are all followed):
//  1. Identity: every answer-key schema in the contracts carries `x-mish-answer-key: true` (AnswerKey, each
//     *AnswerKey, QuizWithAnswers). The marker survives $ref, so a field holding e.g. TextureClickAnswerKey (whose
//     key is areaId) is reported whatever it is called.
//  2. Name: a property named like a key (key, answers, answerKey, acceptableAnswers, areaColor, areaId – the texture key
//     since ADR 0009 R88 –, correct, isCorrect, correct…). A property that only looks like one is exempted with `x-mish-answer-key: false` on its own schema,
//     next to a description saying why; where it may stand is listed in answerKeyAllowList.js.
// The one place a student may receive the real key is a property marked `x-mish-answer-key-reveal` (R47: the
// correct answer in a closed attempt's result, only when the quiz shows it); the walk does not descend into it, and
// mishAnswerKeyMarkers.js allows the marker only where answerKeyAllowList.js lists it.
// Limit: a free-form object (`additionalProperties: true`, e.g. ContentBlock.data, Problem.params) has no schema to
// inspect; there the service test holds the rule (M3, #26/#27). Request bodies are not checked: the student sends his
// own answers (QuizSubmissionRequest.answers).

const KEY_NAME = /^(key|answers|answerKey|acceptableAnswers|areaColor|areaId|correct|isCorrect|correct[A-Z0-9_].*)$/;
// Keywords whose values are data, not schema. Applied only to keywords of a schema object, never to the names inside a
// `properties` map: a property may well be called `example` or `description`.
const DATA_KEYWORDS = new Set(['example', 'examples', 'description', 'default', 'enum', 'const']);

function studentCanCall(operation) {
  if (operation['x-mish-public'] === true) return true;
  const roles = operation['x-mish-roles'];
  return Array.isArray(roles) && (roles.length === 0 || roles.includes('student'));
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function walk(node, path, seen, found) {
  if (node === null || typeof node !== 'object' || seen.has(node)) return;
  seen.add(node);
  if (Array.isArray(node)) {
    node.forEach((item, i) => walk(item, [...path, i], seen, found));
    return;
  }
  if (node['x-mish-answer-key'] === true) {
    found.push({ why: 'a schema marked x-mish-answer-key', path });
    return; // everything below is the key; one report is enough
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === 'properties' && isObject(value)) {
      for (const [name, schema] of Object.entries(value)) {
        if (isObject(schema) && schema['x-mish-answer-key-reveal'] !== undefined) continue;
        const exempt = isObject(schema) && schema['x-mish-answer-key'] === false;
        if (KEY_NAME.test(name) && !exempt) found.push({ why: `property "${name}"`, path: [...path, key, name] });
        walk(schema, [...path, key, name], seen, found);
      }
    } else if (!DATA_KEYWORDS.has(key)) {
      walk(value, [...path, key], seen, found);
    }
  }
}

export default function mishNoAnswerKey(operation, _options, context) {
  if (!isObject(operation) || !studentCanCall(operation)) return [];
  const responses = operation.responses;
  if (!isObject(responses)) return [];
  const found = [];
  walk(responses, [...context.path, 'responses'], new WeakSet(), found);
  return found.map(({ why, path }) => ({
    message: `${operation.operationId ?? 'operation'}: a student-callable response contains ${why} (answer key, #73)`,
    path,
  }));
}
