// Spectral function for the rule mish-answer-key-markers (.spectral.yaml, AUTH-025; M2-1 re-review NITs A and B). The
// rule mish-student-no-answer-key finds an answer key by its schema's `x-mish-answer-key: true` marker and lets a
// property that only looks like a key through with `x-mish-answer-key: false`. Both markers are therefore part of the
// guard and are checked here, on the unresolved components of each file:
//  B. every schema named like an answer key (AnswerKey, each *AnswerKey and *CorrectAnswer, QuizWithAnswers, and the
//     older names Answer, AnswerBase, *AnswerData) carries the marker `true`, and so does whatever a property named `key`
//     points at, so a new key schema cannot slip past the identity net unmarked (ADR 0006: the key is the `key`
//     property of a question);
//  A. the exemption `false` and the reveal marker `x-mish-answer-key-reveal` (R47) are allowed only where
//     answerKeyAllowList.js lists them (with the reason in the contract): a new exemption is a reviewed change of
//     that list, not a line anyone can add next to a real key.
import { NOT_A_KEY, REVEALED_KEY } from './answerKeyAllowList.js';

const KEY_SCHEMA =
  /^(AnswerKey|[A-Za-z0-9]*AnswerKey|[A-Za-z0-9]*CorrectAnswer|Answer|AnswerBase|QuizWithAnswers|[A-Za-z0-9]*AnswerData)$/;
const LOCAL_REF = /^#\/components\/schemas\/([^/]+)$|^\.\/[a-z-]+\.yaml#\/components\/schemas\/([^/]+)$/;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function markers(node, path, out) {
  if (!isObject(node) && !Array.isArray(node)) return;
  if (isObject(node)) {
    if (node['x-mish-answer-key'] === false) out.push({ kind: 'false', path });
    if (node['x-mish-answer-key-reveal'] !== undefined) out.push({ kind: 'reveal', path, schema: node });
    if (isObject(node.properties) && isObject(node.properties.key))
      out.push({ kind: 'key', path: [...path, 'properties', 'key'], schema: node.properties.key });
  }
  for (const [key, value] of Object.entries(node)) markers(value, [...path, key], out);
}

const DOC_KEYS = new Set(['description', 'x-mish-answer-key-reveal']);

/** A revealed key is exactly `$ref: '#/components/schemas/<target>'`, or `allOf` with that single $ref (NIT 1). */
function revealHolds(schema, target) {
  const ref = `#/components/schemas/${target}`;
  const rest = Object.keys(schema).filter((k) => !DOC_KEYS.has(k));
  if (rest.length === 1 && rest[0] === '$ref') return schema.$ref === ref;
  if (rest.length === 1 && rest[0] === 'allOf' && Array.isArray(schema.allOf) && schema.allOf.length === 1) {
    const only = schema.allOf[0];
    return isObject(only) && Object.keys(only).length === 1 && only.$ref === ref;
  }
  return false;
}

/** A property `key` must hold a marked key: a $ref to a key-named schema, or a schema marked true itself. */
function keyIsMarked(schema) {
  if (schema['x-mish-answer-key'] === true) return true;
  const match = typeof schema.$ref === 'string' ? LOCAL_REF.exec(schema.$ref) : null;
  return match !== null && KEY_SCHEMA.test(match[1] ?? match[2]);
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
    markers(schema, [name], found);
    for (const { kind, path, schema: keySchema } of found) {
      const where = path.join('.');
      if (kind === 'false' && !NOT_A_KEY.has(where))
        results.push({
          message: `${where}: x-mish-answer-key: false is not an allowed exemption (scripts/api/spectral-functions/answerKeyAllowList.js)`,
          path: [...context.path, ...path],
        });
      if (kind === 'reveal' && !REVEALED_KEY.has(where))
        results.push({
          message: `${where}: x-mish-answer-key-reveal is not an allowed reveal (scripts/api/spectral-functions/answerKeyAllowList.js)`,
          path: [...context.path, ...path],
        });
      else if (kind === 'reveal' && !revealHolds(keySchema, REVEALED_KEY.get(where)))
        results.push({
          message: `${where}: a revealed key must be exactly a $ref to ${REVEALED_KEY.get(where)} (answerKeyAllowList.js)`,
          path: [...context.path, ...path],
        });
      if (kind === 'key' && !keyIsMarked(keySchema))
        results.push({
          message: `${where}: a property "key" must hold an answer-key schema marked x-mish-answer-key: true (AUTH-025)`,
          path: [...context.path, ...path],
        });
    }
  }
  return results;
}
