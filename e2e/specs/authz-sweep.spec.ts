// Authorization regression on the deployed stack (#365): every operation of the contracts × identity × class of
// object, with the expected answer generated at run time from docs/security/permissions.yaml and docs/api/*.yaml
// (lib/authz-sweep). It adds to the in-process cell cases of @mish/service-kit what only a deployed release shows:
// the real routes, loaders, module rules and gateway. Writes are probed so that a correct authorization writes
// nothing (permissions.yaml checkOrder: an invalid body must be refused only after the condition).
// Besides the status: identical 404s for hidden and nonexistent objects (D7), the operation mode as a dimension
// (`mode`, `context`, `target` × own, foreign, nonexistent target), result filters by a foreign and a nonexistent
// group, chapter ids of derived views (search, listings, courses, "Moje kurzy", access grants) against getChapter,
// and the k ≥ 5 thresholds of the aggregates against the fixture. Project `authz` (selected explicitly, its own CI
// job): needs the synthetic students of perf/k6/create-users.sh and the stack's Docker (seed:pv1).
import { expect, test } from '@playwright/test';
import { loadContracts } from '../lib/authz-sweep/contracts';
import { missingRows } from '../lib/authz-sweep/matrix';
import { RATE, runSweep, type SweepRun } from '../lib/authz-sweep/run';

test('every operation of the contracts has a row of the authorization sweep', { tag: ['@authz'] }, () => {
  const { withoutRow, stale } = missingRows(loadContracts());
  expect(withoutRow, 'operations without a row in lib/authz-sweep/matrix.ts').toEqual([]);
  expect(stale, 'rows of operations the contracts no longer have').toEqual([]);
});

test(
  'authorization sweep: every operation × identity × object class against the matrix and the contracts',
  { tag: ['@authz', '@stack'] },
  async () => {
    test.setTimeout(25 * 60_000);
    const run: SweepRun = await runSweep(test.info().project.outputDir);
    const summary = Object.fromEntries(
      VERDICTS.map(([key]) => [key, { checked: run[key].checked, problems: run[key].problems.length }]),
    );
    console.info(
      `[e2e][authz] ${JSON.stringify({ cells: run.cells, skipped: run.skipped, requests: run.requests, retried429: run.retried429, seconds: run.seconds, ...summary })}`,
    );
    // One run, every verdict reported (soft): the sweep is too long to repeat per assertion.
    for (const [key, title, minimum] of VERDICTS)
      await test.step(title, () => {
        expect.soft(run[key].checked, `${key}: cells checked`).toBeGreaterThanOrEqual(minimum);
        expect.soft(run[key].problems, run[key].problems.slice(0, 60).join('\n')).toEqual([]);
      });
    await test.step(`the sweep stays within ${RATE} requests a second`, () => {
      // The fixture's own requests (seed helpers) are not counted.
      expect.soft(run.requests / Math.max(1, run.seconds.cells + run.seconds.bodies)).toBeLessThanOrEqual(RATE);
    });
  },
);

const VERDICTS: readonly [
  Exclude<keyof SweepRun, 'cells' | 'skipped' | 'requests' | 'retried429' | 'seconds'>,
  string,
  number,
][] = [
  ['status', 'status of every operation × identity × object class matches the matrix', 1000],
  ['checkOrder', 'checkOrder: an invalid body is refused only after authorization', 500],
  ['d7', 'D7: the 404 of a hidden object equals the 404 of a nonexistent one in body and headers', 100],
  ['modes', 'operation mode: mode, context and target × own, foreign and nonexistent target', 100],
  ['filters', 'result filters by a foreign and a nonexistent group or course answer as the contract says', 50],
  ['same', 'a foreign and a nonexistent group give the same answer', 1],
  ['derived', 'derived views return only chapters the identity reads through getChapter', 30],
  ['thresholds', 'k ≥ 5: no count of 1–4 learners, exactly the visible cells of the fixture', 10],
];
