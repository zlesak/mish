// MF-05 (route budgets): the shell provides the shared `three` and `@tanstack/react-query` singletons from its own entries
// (apps/shell/src/shared), because a shared module is not tree-shaken. A symbol the release uses that an entry does not
// re-export is `undefined` at run time (unit tests import the real package and would not notice), and a symbol nobody
// uses is downloaded for nothing. So each list equals what the sources and the three add-ons they import take.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { inRepo } from '../src/repo';

interface Surface {
  pkg: string;
  entry: string;
  /** The package file the entry re-exports from: the bare name would consume itself. */
  from: RegExp;
}

const THREE: Surface = {
  pkg: 'three',
  entry: 'apps/shell/src/shared/three.ts',
  from: /node_modules\/three\/build\/three\.module\.js$/,
};
const QUERY: Surface = {
  pkg: '@tanstack/react-query',
  entry: 'apps/shell/src/shared/react-query.ts',
  from: /node_modules\/@tanstack\/react-query\/build\/modern\/index\.js$/,
};

/** Packages that are a second copy of the singleton (or a part of it) when imported beside it. */
const SECOND_COPY: Record<string, RegExp> = {
  three: /^three\//,
  '@tanstack/react-query': /^@tanstack\/(react-query\/|query-core(\/|$))/,
};

/** three's add-ons: bundled with their importer, and they take their classes from the shared `three`. */
const ADDON = /^three\/(?:addons|examples\/jsm)\/(.+)$/;
const addonsDir = inRepo('packages/3d-viewer/node_modules/three/examples/jsm');

interface Uses {
  names: string[];
  /** Imported add-on files, relative to three/examples/jsm. */
  addons: string[];
  unsupported: string[];
}

/** What a module takes from the singleton at run time (types are erased). `addon` = its path when it is an add-on. */
export function usesOf(pkg: string, source: string, addon?: string): Uses {
  const file = ts.createSourceFile('x.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const uses: Uses = { names: [], addons: [], unsupported: [] };
  const namespaces = new Set<string>();

  /** Sorts a specifier: the singleton itself (true), an add-on to follow, a second copy, or something else. */
  const isShared = (specifier: string, typeOnly: boolean): boolean => {
    if (specifier === pkg) return true;
    if (typeOnly) return false;
    const imported = pkg === 'three' ? ADDON.exec(specifier)?.[1] : undefined;
    if (imported) uses.addons.push(imported);
    else if (addon && specifier.startsWith('.')) {
      const target = path.posix.join(path.posix.dirname(addon), specifier);
      if (target.startsWith('..')) uses.unsupported.push(`import of ${specifier} from outside the add-ons`);
      else uses.addons.push(target);
    } else if (SECOND_COPY[pkg]!.test(specifier)) uses.unsupported.push(`import of ${specifier}`);
    return false;
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const typeOnly =
        !!clause &&
        (clause.phaseModifier === ts.SyntaxKind.TypeKeyword ||
          (!clause.name && !!bindings && ts.isNamedImports(bindings) && bindings.elements.every((e) => e.isTypeOnly)));
      if (isShared(node.moduleSpecifier.text, typeOnly) && clause && !typeOnly) {
        if (clause.name) uses.unsupported.push('default import');
        if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
        if (bindings && ts.isNamedImports(bindings))
          for (const element of bindings.elements)
            if (!element.isTypeOnly) uses.names.push((element.propertyName ?? element.name).text);
      }
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      if (isShared(node.moduleSpecifier.text, node.isTypeOnly) && !node.isTypeOnly) {
        const clause = node.exportClause;
        if (clause && ts.isNamedExports(clause)) {
          for (const element of clause.elements)
            if (!element.isTypeOnly) uses.names.push((element.propertyName ?? element.name).text);
        } else uses.unsupported.push('export *');
      }
    } else if (ts.isCallExpression(node)) {
      const [argument] = node.arguments;
      const loads =
        node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require');
      if (loads && argument && ts.isStringLiteral(argument) && isShared(argument.text, false))
        uses.unsupported.push('dynamic import or require');
    }
    ts.forEachChild(node, visit);
  };
  visit(file);

  /** Members taken from a namespace import; any other use of the namespace could take any symbol. */
  const members = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) return;
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
    if (ts.isIdentifier(node) && namespaces.has(node.text)) {
      const parent = node.parent;
      if (ts.isPropertyAccessExpression(parent)) {
        if (parent.expression === node) uses.names.push(parent.name.text);
      } else if (ts.isElementAccessExpression(parent) && ts.isStringLiteral(parent.argumentExpression)) {
        uses.names.push(parent.argumentExpression.text);
      } else if (
        ts.isVariableDeclaration(parent) &&
        ts.isObjectBindingPattern(parent.name) &&
        parent.name.elements.every((e) => !e.dotDotDotToken)
      ) {
        for (const element of parent.name.elements)
          uses.names.push((element.propertyName ?? element.name).getText(file));
      } else if (!((ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent)) && parent.name === node)) {
        uses.unsupported.push(`the namespace ${node.text} used as a value`);
      }
    }
    ts.forEachChild(node, members);
  };
  if (namespaces.size) members(file);
  return uses;
}

/** Names an entry re-exports, the files it takes them from and anything else it says. */
export function entryOf(source: string): { names: string[]; from: string[]; other: number } {
  const file = ts.createSourceFile('entry.ts', source, ts.ScriptTarget.Latest, true);
  const result = { names: [] as string[], from: [] as string[], other: 0 };
  for (const statement of file.statements) {
    if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
    ) {
      result.from.push(statement.moduleSpecifier.text);
      result.names.push(...statement.exportClause.elements.map((element) => element.name.text));
    } else result.other += 1;
  }
  return result;
}

const readAddon = (file: string): string => readFileSync(path.join(addonsDir, file), 'utf8');

/** Both directions between an entry and the sources with every add-on file they reach. */
export function surfaceProblems(
  surface: Surface,
  entry: string,
  sources: Record<string, string>,
  addonSource: (file: string) => string = readAddon,
): string[] {
  const used = new Map<string, string>();
  const problems: string[] = [];
  const queue: [string, string, string?][] = Object.entries(sources).map(([file, source]) => [file, source]);
  const seen = new Set<string>();
  for (const [file, source, addon] of queue) {
    const uses = usesOf(surface.pkg, source, addon);
    for (const name of uses.names) if (!used.has(name)) used.set(name, file);
    problems.push(...uses.unsupported.map((form) => `${file}: ${form} cannot come from ${surface.entry}`));
    for (const next of uses.addons) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push([`three/addons/${next}`, addonSource(next), next]);
    }
  }
  const provided = new Set(entryOf(entry).names);
  return [
    ...problems,
    ...[...used]
      .filter(([name]) => !provided.has(name))
      .map(
        ([name, file]) =>
          `${file} uses ${name}: add it to ${surface.entry} (or use \`import type\` if it is only a type)`,
      ),
    ...[...provided]
      .filter((name) => !used.has(name))
      .map((name) => `${name}: nothing uses it, remove it from ${surface.entry}`),
  ];
}

const workspaces = ['apps', 'packages'].flatMap((group) =>
  readdirSync(inRepo(group), { withFileTypes: true })
    .filter((dir) => dir.isDirectory())
    .map((dir) => `${group}/${dir.name}`),
);

/** Production sources of every app and package (tests, stories and test helpers never run in a release). */
function appSources(): Record<string, string> {
  const sources: Record<string, string> = {};
  const visit = (dir: string): void => {
    for (const entry of readdirSync(inRepo(dir))) {
      const relative = `${dir}/${entry}`;
      if (['node_modules', 'dist', 'test', 'test-results', 'storybook-static'].includes(entry)) continue;
      if (statSync(inRepo(relative)).isDirectory()) visit(relative);
      else if (/\.[cm]?[jt]sx?$/.test(entry) && !/\.(test|stories)\.[jt]sx?$/.test(entry))
        if (relative !== THREE.entry && relative !== QUERY.entry)
          sources[relative] = readFileSync(inRepo(relative), 'utf8');
    }
  };
  for (const workspace of workspaces)
    if (statSync(inRepo(`${workspace}/src`), { throwIfNoEntry: false })?.isDirectory()) visit(`${workspace}/src`);
  return sources;
}

describe.each([THREE, QUERY])('MF-05 the shared $pkg entry', (surface) => {
  const entry = readFileSync(inRepo(surface.entry), 'utf8');

  it('re-exports exactly what the apps, the packages and the three add-ons they import use', () => {
    const sources = appSources();
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    expect(surfaceProblems(surface, entry, sources)).toEqual([]);
  });

  it('takes it from the package file, not from the bare name, and does nothing else', () => {
    const { from, other } = entryOf(entry);
    expect(other).toBe(0);
    expect(from).toHaveLength(1);
    expect(from[0]).toMatch(surface.from);
    expect(statSync(path.resolve(path.dirname(inRepo(surface.entry)), from[0]!)).isFile()).toBe(true);
  });
});

// A dependency that itself imports three or the query library takes symbols this guard does not read.
describe('MF-05 no other dependency of an app or package takes from the shared entries', () => {
  it('depends on three or @tanstack/react-query', () => {
    const own = new Set(['three', '@tanstack/react-query']);
    const found = workspaces.flatMap((workspace) => {
      const manifest = inRepo(`${workspace}/package.json`);
      if (!existsSync(manifest)) return [];
      const { dependencies = {} } = JSON.parse(readFileSync(manifest, 'utf8')) as {
        dependencies?: Record<string, string>;
      };
      return Object.entries(dependencies)
        .filter(([name, version]) => !own.has(name) && !version.startsWith('workspace:'))
        .flatMap(([name]) => {
          const installed = JSON.parse(
            readFileSync(inRepo(`${workspace}/node_modules/${name}/package.json`), 'utf8'),
          ) as { dependencies?: Record<string, string>; peerDependencies?: Record<string, string> };
          return Object.keys({ ...installed.dependencies, ...installed.peerDependencies })
            .filter((dependency) => own.has(dependency))
            .map((dependency) => `${workspace}: ${name} uses ${dependency}; the guard must read what it takes`);
        });
    });
    expect(found).toEqual([]);
  });
});

describe('mutants: the guard reports', () => {
  const entry = "export { Box3, Vector3 } from '../../node_modules/three/build/three.module.js';";
  const problems = (source: string, addons: Record<string, string> = {}) =>
    surfaceProblems(THREE, entry, { 'a.ts': source }, (file) => addons[file] ?? '');
  const both = "import { Box3, Vector3 } from 'three';\n";

  it('a missing symbol and an unused one, each with what to do', () => {
    expect(problems(`${both}import { Mesh } from 'three';`)).toEqual([
      `a.ts uses Mesh: add it to ${THREE.entry} (or use \`import type\` if it is only a type)`,
    ]);
    expect(problems("import { Box3 } from 'three';")).toEqual([
      `Vector3: nothing uses it, remove it from ${THREE.entry}`,
    ]);
  });

  it('a symbol taken through a namespace import, a re-export or an alias', () => {
    expect(
      problems(
        `${both}import * as T from 'three';\nnew T.Mesh(); new T['Group'](); const { Color } = T;\nlet m: T.Material;`,
      ),
    ).toEqual(['Mesh', 'Group', 'Color'].map((name) => expect.stringContaining(`uses ${name}:`)));
    expect(problems(`${both}export { Ray as R } from 'three';`)).toEqual([expect.stringContaining('uses Ray:')]);
  });

  it('a symbol used only by an add-on, or by a file the add-on imports', () => {
    const addons = {
      'loaders/A.js': "import { Loader } from 'three'; import { b } from '../utils/B.js';",
      'utils/B.js': "import * as THREE from 'three'; export const b = () => new THREE.Skeleton();",
    };
    for (const specifier of ['three/addons/loaders/A.js', 'three/examples/jsm/loaders/A.js'])
      expect(problems(`${both}import { A } from '${specifier}';`, addons)).toEqual([
        expect.stringContaining('three/addons/loaders/A.js uses Loader:'),
        expect.stringContaining('three/addons/utils/B.js uses Skeleton:'),
      ]);
    expect(problems(`${both}const a = await import('three/addons/loaders/A.js');`, addons)).toHaveLength(2);
    expect(problems(`${both}export * from 'three/addons/loaders/A.js';`, addons)).toHaveLength(2);
  });

  it('a symbol only the real add-ons use', () => {
    const real = readFileSync(inRepo(THREE.entry), 'utf8');
    const without = real.replace(/^\s*InterleavedBufferAttribute,\n/m, '');
    expect(without).not.toBe(real);
    expect(surfaceProblems(THREE, without, appSources())).toEqual([
      expect.stringMatching(/^three\/addons\/.+ uses InterleavedBufferAttribute:/),
    ]);
  });

  it.each([
    "import * as T from 'three'; register(T);",
    "import * as T from 'three'; const x = T[key];",
    "import * as T from 'three'; const { ...all } = T;",
    "import * as T from 'three'; const o = { T };",
    "import T from 'three';",
    "export * from 'three';",
    "export * as T from 'three';",
    "const t = await import('three');",
    "const t = require('three');",
    "import { Vector2 } from 'three/src/math/Vector2.js';",
    "import { uniform } from 'three/tsl';",
    "import { WebGPURenderer } from 'three/webgpu';",
  ])('a form an entry cannot serve: %s', (source) => {
    expect(problems(`${both}${source}`)).toEqual([expect.stringContaining('cannot come from')]);
  });

  it('nothing for types', () => {
    expect(
      problems(
        `${both}import type { Mesh } from 'three';\nimport { type Group } from 'three';\n` +
          "import type * as T from 'three';\nimport * as V from 'three';\nlet a: V.Mesh; let b: typeof V.Group;\n" +
          "export type { Color } from 'three';",
      ),
    ).toEqual([]);
  });

  it('a second copy of the query library', () => {
    const query = readFileSync(inRepo(QUERY.entry), 'utf8');
    const found = surfaceProblems(QUERY, query, {
      ...appSources(),
      'a.ts': "import { QueryCache } from '@tanstack/query-core';",
    });
    expect(found).toEqual([expect.stringContaining('import of @tanstack/query-core')]);
  });
});
