// MF-05 (route budget 350 kB): the shell provides the shared `react-router` singleton from its own entry
// (apps/shell/src/shared/react-router.ts), because a shared module is not tree-shaken and the package's index is
// ~52 kB gzip heavier than what the apps use. The price: a symbol an app imports from 'react-router' that the entry
// does not re-export is `undefined` at run time in the release (unit tests import the real package and would not
// notice). This guard keeps the entry a superset of the apps' imports.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { inRepo } from '../src/repo';

const SHARED_ENTRY = 'apps/shell/src/shared/react-router.ts';
/** Built without Module Federation (prerender of the landing page): imports the package directly. */
const NOT_FEDERATED = ['apps/shell/src/landing/prerender.tsx'];

const isRouter = (node: ts.Expression | undefined): boolean =>
  node !== undefined && ts.isStringLiteral(node) && node.text === 'react-router';

/** Runtime names a source file takes from 'react-router', and the forms the entry cannot serve (`*`, default, dynamic). */
export function routerImports(source: string): { names: string[]; unsupported: string[] } {
  const file = ts.createSourceFile('x.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const names: string[] = [];
  const unsupported: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && isRouter(node.moduleSpecifier)) {
      const clause = node.importClause;
      if (clause && clause.phaseModifier !== ts.SyntaxKind.TypeKeyword) {
        if (clause.name) unsupported.push('default import');
        const bindings = clause.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) unsupported.push('namespace import');
        if (bindings && ts.isNamedImports(bindings))
          for (const element of bindings.elements)
            if (!element.isTypeOnly) names.push((element.propertyName ?? element.name).text);
      }
    }
    if (ts.isExportDeclaration(node) && isRouter(node.moduleSpecifier) && !node.isTypeOnly)
      unsupported.push('re-export');
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      isRouter(node.arguments[0])
    )
      unsupported.push('dynamic import');
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { names, unsupported };
}

/** Names the shared entry re-exports. */
export function entryExports(source: string): string[] {
  const file = ts.createSourceFile('entry.ts', source, ts.ScriptTarget.Latest, true);
  return file.statements.flatMap((statement) =>
    ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)
      ? statement.exportClause.elements.map((element) => element.name.text)
      : [],
  );
}

/** Missing names and unsupported forms of the given sources, against the entry. */
export function surfaceProblems(entry: string, sources: Record<string, string>): string[] {
  const provided = new Set(entryExports(entry));
  return Object.entries(sources).flatMap(([file, source]) => {
    const { names, unsupported } = routerImports(source);
    return [
      ...names.filter((name) => !provided.has(name)).map((name) => `${file}: ${name} is not in ${SHARED_ENTRY}`),
      ...unsupported.map((form) => `${file}: ${form} of react-router cannot come from ${SHARED_ENTRY}`),
    ];
  });
}

/** Production sources of every app and package (tests, stories and test helpers never run in a release). */
function appSources(): Record<string, string> {
  const sources: Record<string, string> = {};
  const visit = (dir: string): void => {
    for (const entry of readdirSync(inRepo(dir))) {
      const relative = `${dir}/${entry}`;
      if (['node_modules', 'dist', 'test', 'test-results', 'storybook-static'].includes(entry)) continue;
      if (statSync(inRepo(relative)).isDirectory()) visit(relative);
      else if (/\.tsx?$/.test(entry) && !/\.(test|stories)\.tsx?$/.test(entry) && !NOT_FEDERATED.includes(relative))
        sources[relative] = readFileSync(inRepo(relative), 'utf8');
    }
  };
  for (const group of ['apps', 'packages'])
    for (const dir of readdirSync(inRepo(group), { withFileTypes: true }))
      if (dir.isDirectory() && statSync(inRepo(`${group}/${dir.name}/src`), { throwIfNoEntry: false })?.isDirectory())
        visit(`${group}/${dir.name}/src`);
  return sources;
}

describe('MF-05 the shared react-router entry serves every import of the apps', () => {
  const entry = readFileSync(inRepo(SHARED_ENTRY), 'utf8');

  it('every runtime import of react-router in an app or package is re-exported by the shared entry', () => {
    const sources = appSources();
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    expect(surfaceProblems(entry, sources)).toEqual([]);
  });

  it('the entry takes the router from the package files, not from the bare name (that would consume itself)', () => {
    const file = ts.createSourceFile('entry.ts', entry, ts.ScriptTarget.Latest, true);
    const from = file.statements.flatMap((s) =>
      ts.isExportDeclaration(s) && s.moduleSpecifier && ts.isStringLiteral(s.moduleSpecifier)
        ? [s.moduleSpecifier.text]
        : [],
    );
    expect(from).toHaveLength(1);
    expect(from[0]).toMatch(/node_modules\/react-router\/dist\/production\/index\.js$/);
    expect(statSync(path.resolve(path.dirname(inRepo(SHARED_ENTRY)), from[0]!)).isFile()).toBe(true);
  });

  it('mutant: a symbol missing from the entry is reported', () => {
    const without = entry.replace(/^\s*useParams,\n/m, '');
    expect(without).not.toBe(entry);
    expect(surfaceProblems(without, { 'apps/x/src/A.tsx': "import { useParams } from 'react-router';" })).toEqual([
      `apps/x/src/A.tsx: useParams is not in ${SHARED_ENTRY}`,
    ]);
  });

  it('mutant: a namespace, default, re-export or dynamic import is reported, a type import is not', () => {
    const sources = {
      'a.tsx': "import * as router from 'react-router';",
      'b.tsx': "import router from 'react-router';",
      'c.ts': "export { Outlet } from 'react-router';",
      'd.ts': "const m = await import('react-router');",
      'e.ts':
        "import type { NavigateFunction } from 'react-router'; import { type Location, Link } from 'react-router';",
    };
    expect(surfaceProblems(entry, sources).map((problem) => problem.split(':')[0])).toEqual([
      'a.tsx',
      'b.tsx',
      'c.ts',
      'd.ts',
    ]);
  });
});
