// `pnpm lint:limits` (#533): writes the smaller sizes and removes the gone functions from the workspaces'
// function-limits.txt (mish/function-limits in eslint.config.js). It never raises a size, and adds an entry only in place
// of a vanished one that was at least as big: the same name in another file (moved), or another name in the same file
// (renamed). A function still in its file keeps its entry to itself, also once it is within the limit. Anything else over a limit, and a listed function that grew, is printed and the command fails.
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

/** A function of the tree; `under` its limit it takes no entry, but its name is still there. */
export type Found = Entry & { under?: boolean };

export const parseEntries = (workspace: string, text: string): Entry[] =>
  text.split(/\r?\n/).flatMap((line) => {
    const [, file, name, metric, value] = /^(.+?): (.+): (lines|complexity) (\d+)$/.exec(line) ?? [];
    return file && name && metric ? [{ workspace, file, name, metric, value: Number(value) }] : [];
  });

export const formatEntries = (entries: readonly Entry[]): string =>
  entries
    .map((e) => `${e.file}: ${e.name}: ${e.metric} ${e.value}`)
    .sort()
    .map((line) => `${line}\n`)
    .join('');

/** The new lists, what moved, and what they cannot hold: functions that grew and functions not to be added. */
export function shrink(listed: readonly Entry[], found: readonly Found[]) {
  const id = (e: Entry) => [e.workspace, e.file, e.name, e.metric].join('\n');
  const sameFile = (a: Entry, b: Entry) => a.workspace === b.workspace && a.file === b.file;
  const free = [...listed].sort((a, b) => b.value - a.value);
  const next: Entry[] = [];
  const grown: { from: Entry; to: Entry }[] = [];
  let unmatched: Entry[] = [];
  for (const entry of found.filter((f) => !f.under).sort((a, b) => b.value - a.value)) {
    const at = free.findIndex((old) => id(old) === id(entry));
    const [old] = at < 0 ? [] : free.splice(at, 1);
    if (!old) unmatched.push(entry);
    else {
      next.push({ ...entry, value: Math.min(old.value, entry.value) });
      if (entry.value > old.value) grown.push({ from: old, to: entry });
    }
  }
  // While a function of the name is still in the file, within the limit or not, a spare line of it is nobody's to take.
  const present = new Set(found.map(id));
  const vanished = free.filter((old) => !present.has(id(old)));
  const moved: { from: Entry; to: Entry }[] = [];
  const takeOver = (isSame: (old: Entry, entry: Entry) => boolean) => {
    unmatched = unmatched.filter((entry) => {
      // The smallest vanished entry that is big enough (`vanished` is sorted from the biggest).
      const at = vanished.findLastIndex(
        (old) => old.metric === entry.metric && old.value >= entry.value && isSame(old, entry),
      );
      const [from] = at < 0 ? [] : vanished.splice(at, 1);
      if (!from) return true;
      next.push(entry);
      moved.push({ from, to: entry });
      return false;
    });
  };
  takeOver((old, entry) => old.name === entry.name && !sameFile(old, entry));
  takeOver((old, entry) => old.name !== entry.name && sameFile(old, entry));
  return { next, moved, grown, refused: unmatched };
}

async function measure(): Promise<Found[]> {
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
      const [workspace, file, name, metric, value, under] = JSON.parse(message.message) as [
        string,
        string,
        string,
        string,
        number,
        boolean,
      ];
      return [{ workspace, file, name, metric, value, under }];
    }),
  );
}

async function main(): Promise<void> {
  const baselines = globSync(`{apps,packages,tools}/*/${LIMITS_FILE}`, { cwd: repoRoot });
  const listed = baselines.flatMap((file) =>
    parseEntries(file.slice(0, -LIMITS_FILE.length - 1), readFileSync(inRepo(file), 'utf8')),
  );
  const { next, moved, grown, refused } = shrink(listed, await measure());
  for (const workspace of new Set(listed.concat(next).map((e) => e.workspace))) {
    const path = inRepo(`${workspace}/${LIMITS_FILE}`);
    const text = formatEntries(next.filter((e) => e.workspace === workspace));
    if (text) writeFileSync(path, text);
    else if (existsSync(path)) rmSync(path);
  }
  const say = (e: Entry) => `${e.workspace}/${e.file}: ${e.name}: ${e.metric} ${e.value}`;
  for (const { from, to } of moved) console.log(`moved: ${say(from)} -> ${say(to)}`);
  console.log(`${listed.length} entries before, ${next.length} now.`);
  const fail = (title: string, lines: string[]) => {
    if (!lines.length) return;
    console.error(`${title}\n${lines.map((line) => `  ${line}`).join('\n')}`);
    process.exitCode = 1;
  };
  fail(
    'Grown past their listed size; move the new code out of them (AR-06):',
    grown.map(({ from, to }) => `${say(to)} (listed with ${from.value})`),
  );
  fail('Over a limit and not listed; split them (AR-06):', refused.map(say));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
