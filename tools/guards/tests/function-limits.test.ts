// #533: mish/function-limits (eslint.config.js) on virtual files, the shrinking of its lists (`pnpm lint:limits`), and
// the lists of the tree themselves.
import { existsSync, globSync, readFileSync } from 'node:fs';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { formatEntries, parseEntries, shrink, type Entry } from '../src/function-limits';
import { inRepo, repoRoot } from '../src/repo';

const RULE = 'mish/function-limits';

async function lint(code: string, baseline: string[] = [], file = 'src/Mutant.tsx', eol = '\n'): Promise<string[]> {
  const eslint = new ESLint({
    cwd: repoRoot,
    ruleFilter: ({ ruleId }) => ruleId === RULE,
    overrideConfig: {
      files: [`apps/models/**/*.{ts,tsx}`],
      languageOptions: { parserOptions: { projectService: false } },
      rules: { [RULE]: ['error', { baseline: baseline.join(eol) }] },
    },
  });
  const [result] = await eslint.lintText(code, { filePath: inRepo(`apps/models/${file}`) });
  const messages = result?.messages ?? [];
  expect(messages.filter((m) => m.fatal)).toEqual([]);
  return messages.filter((m) => m.ruleId === RULE).map((m) => `${m.messageId}: ${m.message}`);
}

const statements = (count: number): string => 'a += 1;\n'.repeat(count);
/** A function of exactly `lines` lines. */
const fn = (name: string, lines: number): string => `function ${name}(a: number) {\n${statements(lines - 2)}}\n`;
const branches = (complexity: number): string => 'if (a) a += 1;\n'.repeat(complexity - 1);
const listed = (name: string, value: number, metric = 'lines'): string => `src/Mutant.tsx: ${name}: ${metric} ${value}`;
const ids = (messages: string[]): string[] => messages.map((m) => m.slice(0, m.indexOf(':')));

describe('a function that is not listed', () => {
  it('may have 100 lines and no more', async () => {
    expect(await lint(fn('load', 100))).toEqual([]);
    expect(await lint(fn('load', 101))).toEqual([
      'over: load: 101 lines, the limit is 100. Split it into smaller functions (AR-06).',
    ]);
  });

  it.each(['Panel', 'usePanel'])('%s may have 150 lines, being a component or a hook', async (name) => {
    expect(await lint(fn(name, 150))).toEqual([]);
    expect(ids(await lint(fn(name, 151)))).toEqual(['over']);
  });

  it('is a component only in a .tsx, and a constant in capitals is not one', async () => {
    expect(ids(await lint(fn('Panel', 101), [], 'src/mutant.ts'))).toEqual(['over']);
    expect(ids(await lint(fn('usePanel', 101), [], 'src/mutant.ts'))).toEqual([]);
    expect(ids(await lint(fn('LOAD', 101)))).toEqual(['over']);
  });

  it('is a component also inside memo and forwardRef', async () => {
    const wrapped = `const Panel = memo(forwardRef((a: number) => {\n${statements(120)}}));\n`;
    expect(await lint(wrapped)).toEqual([]);
  });

  it('that is the callback of a hook is not itself a hook', async () => {
    expect(ids(await lint(`useEffect(() => {\n${statements(101)}}, []);\n`))).toEqual(['over']);
  });

  it('may have a complexity of 20 and no more', async () => {
    expect(await lint(`function load(a: number) {\n${branches(20)}}\n`)).toEqual([]);
    expect(await lint(`function Panel(a: number) {\n${branches(21)}}\n`)).toEqual([
      'over: Panel: 21 complexity, the limit is 20. Split it into smaller functions (AR-06).',
    ]);
  });

  it('is not charged for blank lines and comments', async () => {
    const code = `function load(a: number) {\n${'// why\n\n/* and\nhow */\n'.repeat(20)}${statements(98)}}\n`;
    expect(await lint(code)).toEqual([]);
  });

  it('is not limited in a test', async () => {
    const eslint = new ESLint({ cwd: repoRoot });
    const on = async (file: string) => {
      const config = (await eslint.calculateConfigForFile(inRepo(file))) as { rules: Record<string, unknown> };
      return RULE in config.rules;
    };
    expect(await on('apps/models/src/mutant.tsx')).toBe(true);
    expect(await on('tools/mf-config/src/mutant.ts')).toBe(true);
    for (const file of ['apps/models/tests/mutant.test.ts', 'apps/models/src/mutant.test.tsx']) {
      expect(await on(file), file).toBe(false);
    }
  });
});

describe('a listed function', () => {
  const baseline = [listed('load', 120)];

  it('passes at its size', async () => {
    expect(await lint(fn('load', 120), baseline)).toEqual([]);
  });

  it('may not grow', async () => {
    expect(await lint(fn('load', 121), baseline)).toEqual([
      'grown: load has grown to 121 lines (listed with 120). Move the new code out of it (AR-06).',
    ]);
  });

  it('that shrinks must be written down', async () => {
    expect(await lint(fn('load', 119), baseline)).toEqual([
      'shrunk: load is down to 119 lines (listed with 120). Run `pnpm lint:limits` in the root of the repository.',
    ]);
  });

  it('that is within the limit or gone must leave the list', async () => {
    const gone = [
      'gone: load is listed with 120 lines and is no longer over the limit. Run `pnpm lint:limits` in the root of the repository.',
    ];
    expect(await lint(fn('load', 80), baseline)).toEqual(gone);
    expect(await lint('export const a = 1;\n', baseline)).toEqual(gone);
  });

  it('that is renamed is a new one', async () => {
    expect(ids(await lint(fn('fetchAll', 120), baseline))).toEqual(['over', 'gone']);
  });

  it('may move within its file', async () => {
    expect(await lint(`${fn('other', 5)}${fn('load', 120)}`, baseline)).toEqual([]);
    expect(await lint(`export const x = 1;\n\n\n${fn('load', 120)}`, baseline)).toEqual([]);
  });

  it('is read from a list with CRLF line ends', async () => {
    const list = [listed('other', 101), ...baseline, ''];
    expect(ids(await lint(fn('load', 120), list, 'src/Mutant.tsx', '\r\n'))).toEqual(['gone']);
  });

  it('is listed for its file only', async () => {
    expect(ids(await lint(fn('load', 120), baseline, 'src/Other.tsx'))).toEqual(['over']);
  });
});

describe('names', () => {
  const body = (count: number) => `{\n${statements(count)}}`;

  it('follow the enclosing classes and functions', async () => {
    const code = `class Models {\n  #read = 0;\n  async load(a: number) ${body(100)}\n}\n`;
    expect(await lint(code, [listed('Models > load', 102)])).toEqual([]);
    const hook = `function usePanel(a: number) {\n  useEffect(() => ${body(100)}, []);\n}\n`;
    expect(await lint(hook, [listed('usePanel > useEffect()', 102)])).toEqual([]);
  });

  it('take the variable, the property or the attribute', async () => {
    const code = [
      `const save = useCallback((a: number) => ${body(100)}, []);`,
      `export const api = { remove: (a: number) => ${body(100)} };`,
      `export const View = () => <button onClick={(a: number) => ${body(100)}} />;`,
    ].join('\n');
    const names = [listed('save', 102), listed('remove', 102), listed('View > onClick', 102)];
    expect(await lint(code, names)).toEqual([]);
  });

  it('of anonymous functions are shared, and matched by size whatever their order', async () => {
    const run = (count: number) => `items.forEach((a: number) => ${body(count)});\n`;
    const both = [listed('.forEach()', 122), listed('.forEach()', 112)];
    expect(await lint(run(120) + run(110), both)).toEqual([]);
    expect(await lint(run(110) + run(120), both)).toEqual([]);
    expect(ids(await lint(run(110) + run(121), both))).toEqual(['grown']);
    expect(ids(await lint(run(110) + run(120) + run(101), both))).toEqual(['over']);
    expect(ids(await lint(run(120), both))).toEqual(['gone']);
  });

  it('count an overloaded function once, without its signatures', async () => {
    const code = `function load(a: number): void;\nfunction load(a: string): void;\n${fn('load', 120)}`;
    expect(await lint(code, [listed('load', 120)])).toEqual([]);
  });
});

describe('pnpm lint:limits', () => {
  const entry = (name: string, value: number, file = 'src/a.ts', workspace = 'apps/models'): Entry => ({
    workspace,
    file,
    name,
    metric: 'lines',
    value,
  });
  const complexity = (e: Entry): Entry => ({ ...e, metric: 'complexity' });

  it('lowers what shrank and removes what is gone', () => {
    const result = shrink([entry('a', 150), entry('b', 130)], [entry('a', 140)]);
    expect(result).toEqual({ next: [entry('a', 140)], moved: [], grown: [], refused: [] });
  });

  it('never raises a size, and reports the function that grew', () => {
    const { next, grown, refused } = shrink([entry('a', 150)], [entry('a', 160)]);
    expect(next).toEqual([entry('a', 150)]);
    expect(grown).toEqual([{ from: entry('a', 150), to: entry('a', 160) }]);
    expect(refused).toEqual([]);
  });

  it.each([
    ['moved to another file', entry('a', 140, 'src/b.ts')],
    ['moved to another workspace', entry('a', 150, 'src/a.ts', 'packages/ui')],
    ['renamed in its file', entry('b', 140)],
  ])('carries the entry of a function %s', (_, to) => {
    const result = shrink([entry('a', 150)], [to]);
    expect(result).toEqual({ next: [to], moved: [{ from: entry('a', 150), to }], grown: [], refused: [] });
  });

  it.each([
    ['another name in another file', entry('b', 140, 'src/b.ts')],
    ['another name in another workspace', entry('brandNew', 140, 'src/a.ts', 'apps/api')],
    ['bigger than the vanished one', entry('b', 151)],
    ['of the other metric', complexity(entry('b', 25))],
  ])('does not add a function that is %s', (_, found) => {
    const result = shrink([entry('a', 150)], [found]);
    expect(result).toEqual({ next: [], moved: [], grown: [], refused: [found] });
  });

  it('gives one vanished entry to one function only', () => {
    const { next, refused } = shrink(
      [entry('a', 150)],
      [entry('b', 140), entry('c', 130), entry('a', 120, 'src/b.ts')],
    );
    expect(next).toEqual([entry('a', 120, 'src/b.ts')]);
    expect(refused).toEqual([entry('b', 140), entry('c', 130)]);
  });

  it('gives nothing away from a duplicate whose name is still there', () => {
    const listedTwice = [entry('a', 550), entry('a', 500)];
    const found = [entry('a', 456), entry('brandNew', 480), entry('a', 470, 'src/b.ts')];
    const result = shrink(listedTwice, found);
    expect(result.next).toEqual([entry('a', 456)]);
    expect(result.refused).toEqual([entry('brandNew', 480), entry('a', 470, 'src/b.ts')]);
  });

  const under = (e: Entry) => ({ ...e, under: true });

  it.each([
    ['a new name in the same file', [under(entry('keep', 3))], entry('brandNew', 113)],
    ['the same name in another file', [under(entry('keep', 3))], entry('keep', 113, 'src/b.ts')],
    [
      'a new name, only one metric being under its limit',
      [under(entry('keep', 90)), complexity(entry('keep', 25))],
      entry('brandNew', 113),
    ],
  ])('keeps the entry of a function still in its file from %s', (_, stayed, added) => {
    const listed = [entry('keep', 123), complexity(entry('keep', 25))];
    const { moved, refused } = shrink(listed, [...stayed, added]);
    expect(moved).toEqual([]);
    expect(refused).toEqual([added]);
  });

  it('lists nothing for the functions under their limits', () => {
    const result = shrink([entry('a', 150)], [under(entry('a', 40)), under(entry('b', 3))]);
    expect(result).toEqual({ next: [], moved: [], grown: [], refused: [] });
  });

  it('is told of the functions within their limits too', async () => {
    const eslint = new ESLint({
      cwd: repoRoot,
      ruleFilter: ({ ruleId }) => ruleId === RULE,
      overrideConfig: {
        languageOptions: { parserOptions: { projectService: false } },
        settings: { mishMeasureFunctions: true },
      },
    });
    const [result] = await eslint.lintText(fn('keep', 3), { filePath: inRepo('apps/models/src/Mutant.tsx') });
    expect(result?.messages.map((m) => JSON.parse(m.message) as unknown)).toEqual([
      ['apps/models', 'src/Mutant.tsx', 'keep', 'lines', 3, true],
      ['apps/models', 'src/Mutant.tsx', 'keep', 'complexity', 1, true],
    ]);
  });

  it('keeps one line per entry, sorted, and reads it back, also with CRLF', () => {
    const entries = [entry('z', 101), complexity(entry('A > .map()', 25))];
    const text = formatEntries(entries);
    expect(text).toBe('src/a.ts: A > .map(): complexity 25\nsrc/a.ts: z: lines 101\n');
    expect(parseEntries('apps/models', text)).toEqual([...entries].reverse());
    expect(parseEntries('apps/models', text.replaceAll('\n', '\r\n'))).toEqual([...entries].reverse());
  });
});

describe('the lists of the tree', () => {
  const lists = globSync('{apps,packages,tools}/*/function-limits.txt', { cwd: repoRoot });

  it('hold sorted entries of files that exist (lint does not visit a deleted file)', () => {
    expect(lists.length).toBeGreaterThan(0);
    for (const list of lists) {
      const workspace = list.slice(0, list.lastIndexOf('/'));
      const text = readFileSync(inRepo(list), 'utf8');
      const entries = parseEntries(workspace, text);
      expect(formatEntries(entries), list).toBe(text);
      expect(
        entries.filter((e) => !existsSync(inRepo(`${workspace}/${e.file}`))),
        list,
      ).toEqual([]);
    }
  });
});
