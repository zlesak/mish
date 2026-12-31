// MF-05 (route budgets): the shell provides the shared `three` and `@tanstack/react-query` singletons from its own entries
// (apps/shell/src/shared), because a shared module is not tree-shaken. A symbol the release uses that an entry does not
// re-export is `undefined` at run time (unit tests import the real package and would not notice), and a symbol nobody
// uses is downloaded for nothing. So each list equals what the sources and the three add-ons they import take.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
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

/**
 * Names an add-on imports that only functions of it nobody calls read: left out of the entry, so the scene loads less.
 * Each is checked: the add-on still imports it, and nothing reached from what the release takes out of that add-on reads
 * it. Once something does, the guard asks for the name in the entry.
 */
const UNREACHED: Record<string, string> = {
  // Both only serve `retarget` and `retargetClip`; the release takes `clone` from this file (through GLTFLoader).
  AnimationMixer: 'utils/SkeletonUtils.js',
  SkeletonHelper: 'utils/SkeletonUtils.js',
};

interface Uses {
  names: string[];
  /** Imported add-on files, relative to three/examples/jsm. */
  addons: string[];
  unsupported: string[];
  /** Names taken from add-on files (`*`: any of them). */
  taken: [addon: string, name: string][];
}

/** The add-on a specifier names, relative to three/examples/jsm; `from` = the importing add-on. */
function addonOf(specifier: string, from?: string): string | undefined {
  const named = ADDON.exec(specifier)?.[1];
  if (named) return named;
  if (!from || !specifier.startsWith('.')) return undefined;
  const target = path.posix.join(path.posix.dirname(from), specifier);
  return target.startsWith('..') ? undefined : target;
}

/** What a module takes from the singleton at run time (types are erased). `addon` = its path when it is an add-on. */
export function usesOf(pkg: string, source: string, addon?: string): Uses {
  const file = ts.createSourceFile('x.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const uses: Uses = { names: [], addons: [], unsupported: [], taken: [] };
  const namespaces = new Set<string>();

  /** Sorts a specifier: the singleton itself (true), an add-on to follow, a second copy, or something else. */
  const isShared = (specifier: string, typeOnly: boolean): boolean => {
    if (specifier === pkg) return true;
    if (typeOnly) return false;
    const imported = pkg === 'three' ? addonOf(specifier, addon) : undefined;
    if (imported) uses.addons.push(imported);
    else if (addon && specifier.startsWith('.'))
      uses.unsupported.push(`import of ${specifier} from outside the add-ons`);
    else if (SECOND_COPY[pkg]!.test(specifier)) uses.unsupported.push(`import of ${specifier}`);
    return false;
  };

  /** What an import or re-export of an add-on takes from it (another package's specifier gives nothing). */
  const take = (specifier: string, names: readonly string[]) => {
    const target = pkg === 'three' ? addonOf(specifier, addon) : undefined;
    if (target) for (const name of names) uses.taken.push([target, name]);
  };
  const namesOf = (elements: ts.NodeArray<ts.ImportSpecifier | ts.ExportSpecifier>) =>
    elements.map((element) => (element.propertyName ?? element.name).text);

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const typeOnly =
        !!clause &&
        (clause.phaseModifier === ts.SyntaxKind.TypeKeyword ||
          (!clause.name && !!bindings && ts.isNamedImports(bindings) && bindings.elements.every((e) => e.isTypeOnly)));
      if (clause && !typeOnly)
        take(node.moduleSpecifier.text, [
          ...(clause.name ? ['default'] : []),
          ...(bindings ? (ts.isNamedImports(bindings) ? namesOf(bindings.elements) : ['*']) : []),
        ]);
      if (isShared(node.moduleSpecifier.text, typeOnly) && clause && !typeOnly) {
        if (clause.name) uses.unsupported.push('default import');
        if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
        if (bindings && ts.isNamedImports(bindings))
          for (const element of bindings.elements)
            if (!element.isTypeOnly) uses.names.push((element.propertyName ?? element.name).text);
      }
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const exported = node.exportClause;
      if (!node.isTypeOnly)
        take(node.moduleSpecifier.text, exported && ts.isNamedExports(exported) ? namesOf(exported.elements) : ['*']);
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
      if (loads && argument && ts.isStringLiteral(argument)) take(argument.text, ['*']);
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

/**
 * Identifiers read by what runs in a module when only `taken` is used of it: its top-level statements and, from there
 * and from the taken names, every function, class and variable they mention. `*` reaches everything.
 */
export function reachedIn(source: string, taken: ReadonlySet<string>): Set<string> {
  const file = ts.createSourceFile('addon.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const declared = new Map<string, ts.Node>();
  const queue: ts.Node[] = [];
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) continue;
    const exported = !!ts.getCombinedModifierFlags(statement as unknown as ts.Declaration);
    if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) {
      declared.set(statement.name.text, statement);
      if (exported && (taken.has(statement.name.text) || taken.has('*'))) queue.push(statement);
    } else queue.push(statement);
  }
  for (const name of taken) if (declared.has(name)) queue.push(declared.get(name)!);
  if (taken.has('*')) queue.push(...declared.values());
  const reached = new Set<string>();
  const visited = new Set<ts.Node>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && !reached.has(node.text)) {
      reached.add(node.text);
      const next = declared.get(node.text);
      if (next) queue.push(next);
    }
    ts.forEachChild(node, visit);
  };
  for (const node of queue) {
    if (visited.has(node)) continue;
    visited.add(node);
    visit(node);
  }
  return reached;
}

const readAddon = (file: string): string => readFileSync(path.join(addonsDir, file), 'utf8');

/** Both directions between an entry and the sources with every add-on file they reach. */
export function surfaceProblems(
  surface: Surface,
  entry: string,
  sources: Record<string, string>,
  addonSource: (file: string) => string = readAddon,
  unreached: Record<string, string> = surface.pkg === 'three' ? UNREACHED : {},
): string[] {
  const used = new Map<string, string>();
  /** Every file that imports a name, and what is taken from each add-on. */
  const users = new Map<string, Set<string>>();
  const taken = new Map<string, Set<string>>();
  const problems: string[] = [];
  const queue: [string, string, string?][] = Object.entries(sources).map(([file, source]) => [file, source]);
  const seen = new Set<string>();
  for (const [file, source, addon] of queue) {
    const uses = usesOf(surface.pkg, source, addon);
    for (const name of uses.names) {
      if (!used.has(name)) used.set(name, file);
      users.set(name, (users.get(name) ?? new Set()).add(file));
    }
    for (const [from, name] of uses.taken) taken.set(from, (taken.get(from) ?? new Set()).add(name));
    problems.push(...uses.unsupported.map((form) => `${file}: ${form} cannot come from ${surface.entry}`));
    for (const next of uses.addons) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push([`three/addons/${next}`, addonSource(next), next]);
    }
  }
  for (const [name, addon] of Object.entries(unreached)) {
    const file = `three/addons/${addon}`;
    if (!users.get(name)?.has(file)) {
      problems.push(`${name}: ${file} does not import it, remove the exception in this test`);
    } else if (users.get(name)!.size === 1 && !reachedIn(addonSource(addon), taken.get(addon) ?? new Set()).has(name)) {
      used.delete(name);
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

interface Manifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

/** What a package brings with it into a bundle: not its devDependencies. */
const brought = (manifest: Manifest) =>
  Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies });

/** The installed package `name` as seen from `dir` (pnpm: links and the nearest node_modules); absent: an unmet peer. */
function installed(dir: string, name: string): { dir: string; manifest: Manifest } | undefined {
  for (let at = realpathSync(dir); at !== path.dirname(at); at = path.dirname(at)) {
    const manifest = path.join(at, 'node_modules', name, 'package.json');
    if (existsSync(manifest))
      return { dir: path.dirname(manifest), manifest: JSON.parse(readFileSync(manifest, 'utf8')) as Manifest };
  }
  return undefined;
}

/** Package names the sources of a workspace import: a devDependency among them is bundled too. */
function imported(workspace: string, sources: Record<string, string>): string[] {
  return Object.entries(sources)
    .filter(([file]) => file.startsWith(`${workspace}/`))
    .flatMap(([, source]) => ts.preProcessFile(source, true, true).importedFiles.map((f) => f.fileName))
    .filter((specifier) => !specifier.startsWith('.') && !specifier.startsWith('node:'))
    .map((specifier) =>
      specifier
        .split('/')
        .slice(0, specifier.startsWith('@') ? 2 : 1)
        .join('/'),
    );
}

/** Every dependency chain from the roots to a package that takes three or the query library. */
export function takers(
  roots: readonly [workspace: string, dir: string, name: string][],
  find: typeof installed = installed,
): string[] {
  const own = new Set(['three', '@tanstack/react-query']);
  const queue = roots.map(([workspace, dir, name]) => ({ chain: [workspace], dir, name }));
  const seen = new Set<string>();
  const found: string[] = [];
  for (const { chain, dir, name } of queue) {
    // The singletons themselves, and our own packages, whose sources and manifests are read as workspaces.
    if (own.has(name) || name.startsWith('@mish/')) continue;
    const at = find(dir, name);
    if (!at || seen.has(at.dir)) continue;
    seen.add(at.dir);
    for (const next of brought(at.manifest)) {
      if (own.has(next)) found.push(`${[...chain, name].join(' > ')} uses ${next}; the guard must read what it takes`);
      else queue.push({ chain: [...chain, name], dir: at.dir, name: next });
    }
  }
  return found;
}

// A dependency that itself imports three or the query library takes symbols this guard does not read.
describe('MF-05 no other package an app or package brings takes from the shared entries', () => {
  it('directly, transitively or as a peer', () => {
    const sources = appSources();
    const roots = workspaces.flatMap((workspace): [string, string, string][] => {
      const file = inRepo(`${workspace}/package.json`);
      if (!existsSync(file)) return [];
      const manifest = JSON.parse(readFileSync(file, 'utf8')) as Manifest;
      return [...new Set([...brought(manifest), ...imported(workspace, sources)])].map((name) => [
        workspace,
        inRepo(workspace),
        name,
      ]);
    });
    expect(roots.length).toBeGreaterThan(50);
    expect(takers(roots)).toEqual([]);
  });

  it('mutant: a peer dependency two packages down is reported', () => {
    const graph: Record<string, Manifest> = {
      a: { dependencies: { b: '1' } },
      b: { peerDependencies: { three: '1' }, devDependencies: { c: '1' } },
    };
    expect(takers([['apps/x', '/', 'a']], (_, name) => graph[name] && { dir: name, manifest: graph[name] })).toEqual([
      'apps/x > a > b uses three; the guard must read what it takes',
    ]);
  });
});

describe('mutants: the guard reports', () => {
  const entry = "export { Box3, Vector3 } from '../../node_modules/three/build/three.module.js';";
  const problems = (source: string, addons: Record<string, string> = {}, unreached: Record<string, string> = {}) =>
    surfaceProblems(THREE, entry, { 'a.ts': source }, (file) => addons[file] ?? '', unreached);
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

  it('an excepted name once something reached reads it, and an exception nothing needs', () => {
    const addons = {
      'utils/U.js':
        "import { Ray } from 'three'; function clone() { return 1; } function retarget() { return new Ray(); }\n" +
        'export { clone, retarget };',
    };
    const except = { Ray: 'utils/U.js' };
    const take = (name: string) => `${both}import { ${name} } from 'three/addons/utils/U.js';`;
    expect(problems(take('clone'), addons, except)).toEqual([]);
    expect(problems(take('retarget'), addons, except)).toEqual([expect.stringContaining('uses Ray:')]);
    expect(problems(`${both}import * as U from 'three/addons/utils/U.js';`, addons, except)).toEqual([
      expect.stringContaining('uses Ray:'),
    ]);
    // Read by the app itself: no exception covers it.
    expect(problems(`${take('clone')}\nimport { Ray } from 'three';`, addons, except)).toEqual([
      expect.stringContaining('a.ts uses Ray:'),
    ]);
    expect(problems(both, addons, except)).toEqual([expect.stringContaining('remove the exception')]);
  });

  it('a real add-on whose excepted function is called', () => {
    const real = readFileSync(inRepo(THREE.entry), 'utf8');
    const found = surfaceProblems(THREE, real, {
      ...appSources(),
      'a.ts': "import { retargetClip } from 'three/addons/utils/SkeletonUtils.js';",
    });
    expect(found.join('\n')).toContain('uses AnimationMixer:');
    expect(found.join('\n')).toContain('uses SkeletonHelper:');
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
