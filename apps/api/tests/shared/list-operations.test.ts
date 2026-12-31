import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { LIST_OPERATIONS } from './list-filter.fixture';

/** Lists whose pending filter is not turned into a query, so there is no condition map to check against the matrix. */
const NO_QUERY = [
  'listDocsGuides', // filtered in memory, an unknown condition is false
  'listChapterReadingProgress', // the controller refuses any other condition than the one it applies
  'getMyLearningSummary',
  'getMyLearningData',
];

/**
 * The operations a source takes a pending filter of: `@Operation(id, { filter: true })` routes and
 * `pendingFilterFor(matrix, id)` calls. Read from the syntax tree, so the order of the options and line breaks do not
 * matter.
 */
function listOperationsIn(source: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const [first, second] = node.arguments;
      if (node.expression.text === 'Operation' && first && ts.isStringLiteralLike(first)) {
        const filtered =
          second !== undefined &&
          ts.isObjectLiteralExpression(second) &&
          second.properties.some(
            (p) =>
              ts.isPropertyAssignment(p) &&
              p.name.getText() === 'filter' &&
              p.initializer.kind === ts.SyntaxKind.TrueKeyword,
          );
        if (filtered) found.push(first.text);
      }
      if (node.expression.text === 'pendingFilterFor' && second && ts.isStringLiteralLike(second))
        found.push(second.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest, true));
  return found;
}

const src = path.resolve(__dirname, '../../src');
const used = readdirSync(src, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.ts'))
  .flatMap((file) => listOperationsIn(readFileSync(path.join(src, file), 'utf8')));

describe('the list operations of the API', () => {
  it('are found whatever the order of the options and the line breaks', () => {
    const source = `
      class Controller {
        @Operation('afterAnObject', { audit: { action: 'read', entity: 'x' }, filter: true })
        a() {}
        @Operation(
          'overLines',
          {
            filter: true,
          },
        )
        b() {}
        @Operation('notAList', { load: Loader })
        c() {
          return pendingFilterFor(
            this.matrix,
            'withoutARoute',
            principal,
          );
        }
      }`;
    expect(listOperationsIn(source)).toEqual(['afterAnObject', 'overLines', 'withoutARoute']);
  });

  it('each is checked against the matrix by the tests of its module', () => {
    expect(used).toContain('listOperations');
    expect(used).toContain('getChapterVersion');
    const known: string[] = [...Object.values(LIST_OPERATIONS).flat(), ...NO_QUERY];
    expect(used.filter((operation) => !known.includes(operation))).toEqual([]);
  });
});
