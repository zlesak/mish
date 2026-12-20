// #500: regenerates the allow-list of the test layout guard from the tree (pnpm --filter @mish/guards
// test-layout:allowlist). After a workspace moves its tests to tests/, this drops their entries. It never adds one: a
// test under src/ that is not listed fails the run and is named (move it to tests/); `-- --allow-add` lets the list grow.
import { writeFileSync } from 'node:fs';
import { inRepo } from './repo.ts';
import { ALLOW_LIST, ALLOW_LIST_HEADER, nextAllowList, readAllowList, testsInSrc } from './test-layout.ts';

const { list, refused } = nextAllowList(readAllowList(), testsInSrc(), process.argv.includes('--allow-add'));
if (refused.length > 0) {
  console.error(`Not added to ${ALLOW_LIST} (move these tests to tests/, mirroring src/; or pass --allow-add):`);
  for (const file of refused) console.error(`  ${file}`);
  process.exit(1);
}
writeFileSync(inRepo(ALLOW_LIST), [...ALLOW_LIST_HEADER, ...list, ''].join('\n'));
console.log(`${ALLOW_LIST}: ${list.length} entries`);
