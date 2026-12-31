// `pnpm lint:limits` (#533): writes the smaller sizes and removes the gone functions from the workspaces'
// function-limits.txt (mish/function-limits in eslint.config.js). It never adds a function or raises a size. A function
// that was renamed or moved takes over the entry of a vanished one that was at least as big.
import { existsSync, globSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { inRepo, repoRoot } from './repo.ts';

const LIMITS_FILE = 'function-limits.txt';

export interface Entry {
  workspace: string;
  file: string;
  name: string;
  metric: string;
  value: number;
}

export const parseEntries = (workspace: string, text: string): Entry[] =>
  text.split('\n').flatMap((line) => {
    const [, file, name, metric, value] = /^(.+?): (.+): (lines|complexity) (\d+)$/.exec(line) ?? [];
    return file && name && metric ? [{ workspace, file, name, metric, value: Number(value) }] : [];
  });

export const formatEntries = (entries: readonly Entry[]): string =>
  entries
    .map((e) => `${e.file}: ${e.name}: ${e.metric} ${e.value}`)
    .sort()
    .map((line) => `${line}\n`)
    .join('');

/** The new baseline, and the functions over a limit that it cannot hold (`refused`). */
export function shrink(listed: readonly Entry[], found: readonly Entry[]) {
  const id = (e: Entry) => [e.workspace, e.file, e.name, e.metric].join('\n');
  const free = [...listed].sort((a, b) => b.value - a.value);
  const next: Entry[] = [];
  const unmatched: Entry[] = [];
  for (const entry of [...found].sort((a, b) => b.value - a.value)) {
    const at = free.findIndex((old) => id(old) === id(entry));
    const [old] = at < 0 ? [] : free.splice(at, 1);
    if (old) next.push({ ...entry, value: Math.min(old.value, entry.value) });
    else unmatched.push(entry);
  }
  const moved: { from: Entry; to: Entry }[] = [];
  const refused: Entry[] = [];
  for (const entry of unmatched) {
    // The smallest vanished entry that is big enough (`free` is sorted from the biggest).
    const at = free.findLastIndex((old) => old.metric === entry.metric && old.value >= entry.value);
    const [from] = at < 0 ? [] : free.splice(at, 1);
    if (!from) refused.push(entry);
    else {
      next.push(entry);
      moved.push({ from, to: entry });
    }
  }
  return { next, moved, refused };
}

async function measure(): Promise<Entry[]> {
  const files = '{apps,packages,tools}/*/src/**/*.{ts,tsx,mts}';
  const eslint = new ESLint({
    cwd: repoRoot,
    ruleFilter: ({ ruleId }) => ruleId === 'mish/function-limits',
    overrideConfig: {
      files: [files],
      languageOptions: { parserOptions: { projectService: false } },
      settings: { mishMeasureFunctions: true },
    },
  });
  const results = await eslint.lintFiles([files]);
  return results.flatMap((result) =>
    result.messages.flatMap((message) => {
      // A file that cannot be parsed would look like one without functions and lose its entries.
      if (message.fatal) throw new Error(`${result.filePath}: ${message.message}`);
      if (message.ruleId !== 'mish/function-limits') return [];
      const [workspace, file, name, metric, value] = JSON.parse(message.message) as [
        string,
        string,
        string,
        string,
        number,
      ];
      return [{ workspace, file, name, metric, value }];
    }),
  );
}

async function main(): Promise<void> {
  const baselines = globSync(`{apps,packages,tools}/*/${LIMITS_FILE}`, { cwd: repoRoot });
  const listed = baselines.flatMap((file) =>
    parseEntries(file.slice(0, -LIMITS_FILE.length - 1), readFileSync(inRepo(file), 'utf8')),
  );
  const { next, moved, refused } = shrink(listed, await measure());
  for (const workspace of new Set(listed.concat(next).map((e) => e.workspace))) {
    const path = inRepo(`${workspace}/${LIMITS_FILE}`);
    const text = formatEntries(next.filter((e) => e.workspace === workspace));
    if (text) writeFileSync(path, text);
    else if (existsSync(path)) rmSync(path);
  }
  const say = (e: Entry) => `${e.workspace}/${e.file}: ${e.name}: ${e.metric} ${e.value}`;
  for (const { from, to } of moved) console.log(`moved: ${say(from)} -> ${say(to)}`);
  console.log(`${listed.length} entries before, ${next.length} now.`);
  if (refused.length) {
    console.error(`Over a limit and not listed; split them (AR-06):\n${refused.map((e) => `  ${say(e)}`).join('\n')}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
