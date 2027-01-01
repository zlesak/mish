// #1003: the information page says what the application keeps in the browser and what the browser sends by itself
// (apps/shell/src/info/browserStorage.ts). This compares that list with the sources, both ways. The sources are read as
// syntax trees: every call that stores something must name its key so that it can be read here.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { BROWSER_STORAGE } from '../../../apps/shell/src/info/browserStorage';
import { inRepo } from '../src/repo';

const LIST = 'apps/shell/src/info/browserStorage.ts';

/** Where a name of each kind is listed; a kind without a group has no text yet. */
const GROUP_OF: Partial<Record<Kind, keyof typeof BROWSER_STORAGE>> = {
  sessionStorage: 'tab',
  localStorage: 'settings',
  IndexedDB: 'work',
  sendBeacon: 'measuring',
};

type Kind =
  'localStorage' | 'sessionStorage' | 'IndexedDB' | 'CacheStorage' | 'serviceWorker' | 'cookie' | 'sendBeacon';

interface Use {
  kind: Kind;
  name: string;
  at: string;
}

/**
 * Writes whose key is not readable where they are: a function that takes the key (its callers are read instead, see
 * `CALLS`), or a name that a library or a default gives.
 */
const INDIRECT: Record<string, string | null> = {
  'apps/shell/src/prefs/storage.ts setItem(key)': null, // writePref
  'packages/remote-kit/src/listing.ts setItem(key)': null, // scopeMemory
  'packages/rum/src/index.ts sendBeacon(url)': '/api/rum', // the collector's default endpoint
};

/** Functions of the repository that store under a key they are given: name → kind and the place of the key. */
const CALLS: Record<string, { kind: Kind; argument: number }> = {
  writePref: { kind: 'localStorage', argument: 0 },
  scopeMemory: { kind: 'localStorage', argument: 1 },
};

const parse = (file: string, text: string) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  node.forEachChild((child) => walk(child, visit));
}

/** What a name is declared as: `const NAME = …`, or the expression a function `name` returns (`name()`). */
function declarations(nodes: readonly ts.Node[]): Map<string, ts.Expression> {
  const found = new Map<string, ts.Expression>();
  for (const node of nodes) {
    if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || !node.initializer) continue;
    const value = node.initializer;
    if (ts.isArrowFunction(value) && !ts.isBlock(value.body)) found.set(`${node.name.text}()`, value.body);
    else found.set(node.name.text, value);
  }
  return found;
}

const everyNode = (source: ts.SourceFile): ts.Node[] => {
  const nodes: ts.Node[] = [];
  walk(source, (node) => nodes.push(node));
  return nodes;
};

/** The constants another file can import. */
const topLevel = (source: ts.SourceFile): ts.Node[] =>
  source.statements.flatMap((statement) =>
    ts.isVariableStatement(statement) ? [...statement.declarationList.declarations] : [],
  );

/** The key an expression stands for (`*` for a part known only at run time), or undefined where it cannot be read. */
function nameOf(
  node: ts.Expression,
  local: Map<string, ts.Expression>,
  shared: Map<string, ts.Expression>,
  depth = 0,
): string | undefined {
  if (depth > 5) return undefined;
  const next = (other: ts.Expression) => nameOf(other, local, shared, depth + 1);
  const declared = (name: string) => local.get(name) ?? shared.get(name);
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) return next(node.expression);
  if (ts.isTemplateExpression(node)) {
    let name = node.head.text;
    for (const span of node.templateSpans) name += (next(span.expression) ?? '*') + span.literal.text;
    return name.startsWith('*') ? undefined : name;
  }
  if (ts.isIdentifier(node)) {
    const value = declared(node.text);
    return value && next(value);
  }
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
    const value = declared(`${node.expression.text}()`);
    return value && next(value);
  }
  if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression)) {
    let list = declared(node.expression.text);
    while (list && ts.isAsExpression(list)) list = list.expression;
    const index = node.argumentExpression;
    if (list && ts.isArrayLiteralExpression(list) && ts.isNumericLiteral(index)) {
      const value = list.elements[Number(index.text)];
      return value && next(value);
    }
  }
  return undefined;
}

/** Everything the sources (path → text) store or send by themselves. */
function uses(sources: Record<string, string>): Use[] {
  const parsed = Object.entries(sources).map(([file, text]) => ({ file, source: parse(file, text) }));
  const shared = declarations(parsed.flatMap(({ source }) => topLevel(source)));
  const found: Use[] = [];
  for (const { file, source } of parsed) {
    const local = declarations(everyNode(source));
    const add = (node: ts.Node, kind: Kind, call: string, key: ts.Expression | undefined) => {
      const indirect = INDIRECT[`${file} ${call}(${key?.getText() ?? ''})`];
      if (indirect === null) return;
      const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      const name = indirect ?? (key && nameOf(key, local, shared)) ?? `unreadable: ${call}(${key?.getText() ?? ''})`;
      found.push({ kind, name, at: `${file}:${line}` });
    };
    /** `localStorage` or `sessionStorage`, by the receiver or what it was declared as. */
    const webStorage = (receiver: ts.Expression): Kind => {
      let text = receiver.getText();
      if (ts.isIdentifier(receiver)) text += local.get(receiver.text)?.getText() ?? '';
      return /session/i.test(text) ? 'sessionStorage' : 'localStorage';
    };
    walk(source, (node) => {
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const to = node.left.getText();
        if (/\bdocument\.cookie$/.test(to)) add(node, 'cookie', 'document.cookie', undefined);
        const into = /\b(local|session)Storage(\.|\[)/.exec(to);
        if (into) add(node, `${into[1] as 'local' | 'session'}Storage`, to, undefined);
      }
      if (ts.isNewExpression(node) && node.expression.getText() === 'WebStorageStateStore') {
        // oidc-client-ts names its entries `oidc.<state>`; the store it is given is this tab's (oidc.ts).
        found.push({ kind: 'sessionStorage', name: 'oidc.*', at: file });
      }
      if (!ts.isCallExpression(node)) return;
      const callee = node.expression;
      const [first] = node.arguments;
      if (ts.isIdentifier(callee)) {
        const known = CALLS[callee.text];
        if (known) add(node, known.kind, callee.text, node.arguments[known.argument]);
        if (callee.text === 'openDB') add(node, 'IndexedDB', 'openDB', first);
        return;
      }
      if (!ts.isPropertyAccessExpression(callee)) return;
      const method = callee.name.text;
      const on = callee.expression.getText();
      if (method === 'setItem') add(node, webStorage(callee.expression), 'setItem', first);
      if (method === 'open' && /(idb|indexeddb|factory)\)?$/i.test(on)) add(node, 'IndexedDB', 'open', first);
      if (method === 'open' && /\bcaches$/.test(on)) add(node, 'CacheStorage', 'caches.open', first);
      if (method === 'register' && /serviceWorker$/.test(on)) add(node, 'serviceWorker', 'register', first);
      if (method === 'set' && /\bcookieStore$/.test(on)) add(node, 'cookie', 'cookieStore.set', first);
      if (method === 'sendBeacon') add(node, 'sendBeacon', 'sendBeacon', first);
    });
  }
  return found;
}

/** What differs between the sources and the list, as sentences that say what to do. */
function differences(found: readonly Use[], list: Record<string, readonly string[]>): string[] {
  const missing = found.flatMap(({ kind, name, at }) => {
    const group = GROUP_OF[kind];
    if (group && list[group]?.includes(name)) return [];
    const where = group ? `the group "${group}" of ${LIST}` : `a new group of ${LIST}`;
    return [
      `${at} uses ${kind} "${name}", which the information page does not list: add it to ${where} and say in
 info:storage (cs, en) what it is for and how long it stays.`,
    ];
  });
  const stale = Object.entries(GROUP_OF).flatMap(([kind, group]) =>
    (list[group] ?? [])
      .filter((name) => !found.some((use) => use.kind === kind && use.name === name))
      .map((name) => `${LIST} lists "${name}" (${group}), which no source stores in ${kind} any more: remove it.`),
  );
  return [...missing, ...stale];
}

/** The sources of the apps and packages that run in a browser: no tests, no stories, not the server. */
function browserSources(): Record<string, string> {
  const files = ['apps', 'packages'].flatMap((root) =>
    readdirSync(inRepo(root), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && `${root}/${entry.name}` !== 'apps/api')
      .flatMap((entry) => {
        const src = path.posix.join(root, entry.name, 'src');
        return readdirSync(inRepo(src), { recursive: true, encoding: 'utf8' })
          .filter((file) => /\.[jt]sx?$/.test(file) && !/\.(test|spec|stories)\.|\.d\.ts$/.test(file))
          .map((file) => path.posix.join(src, file));
      }),
  );
  return Object.fromEntries(files.map((file) => [file, readFileSync(inRepo(file), 'utf8')]));
}

describe('#1003: the list of what the browser stores', () => {
  const real = browserSources();
  const withPlanted = (text: string) => differences(uses({ ...real, 'apps/x/src/planted.ts': text }), BROWSER_STORAGE);

  it('is complete and names nothing that is gone', () => {
    expect(differences(uses(real), BROWSER_STORAGE)).toEqual([]);
  });

  it.each([
    ['localStorage', "window.localStorage.setItem('mish.new', '1');", '"mish.new"'],
    ['sessionStorage', "const KEY = 'mish.new'; sessionStorage.setItem(KEY, '1');", 'sessionStorage "mish.new"'],
    ['a store held in a variable', "const s = browserStorage('sessionStorage'); s?.setItem('a.b', '1');", '"a.b"'],
    ['a property of the store', "window.localStorage['mish.new'] = '1';", 'localStorage'],
    ['a wrapper of the repository', "writePref('mish.new', '1');", '"mish.new"'],
    ['a remembered scope', "scopeMemory('x', 'mish.x.scope', []);", '"mish.x.scope"'],
    ['a key that cannot be read', 'localStorage.setItem(pick(), 1);', 'unreadable: setItem(pick())'],
    ['IndexedDB', "indexedDB.open('mish-new', 1);", 'IndexedDB "mish-new"'],
    ['Cache Storage', "void caches.open('v1');", 'CacheStorage "v1"'],
    ['a service worker', "void navigator.serviceWorker.register('/sw.js');", 'serviceWorker "/sw.js"'],
    ['a cookie', "document.cookie = 'a=1';", 'cookie'],
    ['a beacon', "navigator.sendBeacon('/api/other', body);", '"/api/other"'],
  ])('fails for a new use of %s', (_, text, said) => {
    expect(withPlanted(text)).toEqual([expect.stringContaining(said)]);
  });

  it('fails for a listed name that nothing stores', () => {
    const list = { ...BROWSER_STORAGE, settings: [...BROWSER_STORAGE.settings, 'mish.gone'] };
    expect(differences(uses(real), list)).toEqual([expect.stringContaining('"mish.gone"')]);
  });

  // The server of the application (apps/api) is not in the sources above: it must set no cookie of its own.
  it('the server sets no cookie', () => {
    const sets = /\.cookie\(|set-cookie|setHeader\(\s*['"]cookie/i;
    expect("res.cookie('a', 'b')").toMatch(sets);
    const root = 'apps/api/src';
    const files = readdirSync(inRepo(root), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(100);
    expect(files.filter((f) => sets.test(readFileSync(inRepo(`${root}/${f}`), 'utf8')))).toEqual([]);
  });

  it('does not take other things that are opened or read for storage', () => {
    expect(withPlanted("xhr.open('POST', url); window.open(url); localStorage.getItem('x');")).toEqual([]);
  });
});
