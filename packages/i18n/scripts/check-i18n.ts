// check:i18n (#109): missing and unused keys, cs/en key and argument diff, ICU syntax, one cs text per ProblemCode,
// generated ProblemCode list up to date. Runs as part of `lint` in CI. `--root <dir>` checks another checkout.
import { checkCatalog } from './catalog-check.ts';
import { defaultRepoRoot, readCheckInput } from './files.ts';

const rootFlag = process.argv.indexOf('--root');
const root = rootFlag > 0 ? (process.argv[rootFlag + 1] ?? defaultRepoRoot) : defaultRepoRoot;

const input = readCheckInput(root);
const errors = checkCatalog(input);
if (errors.length > 0) {
  console.error(`check:i18n failed (${errors.length}):\n${errors.map((e) => `  - ${e}`).join('\n')}`);
  process.exit(1);
}
console.log(
  `check:i18n ok: ${input.catalogs.length} catalog files, ${input.sources.length} source files, ProblemCode texts complete`,
);
