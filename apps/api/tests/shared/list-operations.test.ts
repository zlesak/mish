import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LIST_OPERATIONS } from './list-filter.fixture';

/** Lists whose pending filter is not turned into a query, so there is no condition map to check against the matrix. */
const NO_QUERY = [
  'listDocsGuides', // filtered in memory, an unknown condition is false
  'listChapterReadingProgress', // the controller refuses any other condition than the one it applies
  'getMyLearningSummary',
  'getMyLearningData',
];

const src = path.resolve(__dirname, '../../src');
const sources = readdirSync(src, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.ts'))
  .map((file) => readFileSync(path.join(src, file), 'utf8'))
  .join('\n');

describe('the list operations of the API', () => {
  it('each is checked against the matrix by the tests of its module', () => {
    const used = [
      ...sources.matchAll(/@Operation\('(\w+)',\s*\{[^}]*filter: true/g),
      ...sources.matchAll(/pendingFilterFor\([^,()]*,\s*'(\w+)'/g),
    ].map((match) => match[1]!);
    expect(used).toContain('listOperations');
    expect(used).toContain('getChapterVersion');
    const known: string[] = [...Object.values(LIST_OPERATIONS).flat(), ...NO_QUERY];
    expect(used.filter((operation) => !known.includes(operation))).toEqual([]);
  });
});
