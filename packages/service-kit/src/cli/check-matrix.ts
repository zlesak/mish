import path from 'node:path';
import { checkConsistency, loadContractOperations } from '../authz/contracts';
import { loadMatrix, MatrixError } from '../authz/matrix';

/**
 * CI check (scripts/security/check-matrix.sh, .github/workflows/security-matrix.yml): permission matrix vs. contracts.
 * Usage: node dist/cli/check-matrix.js <repo-or-fixture-root>   (reads docs/security/permissions.yaml and docs/api/)
 * Exit 0 = consistent, 1 = inconsistent, 2 = usage / unreadable input.
 */
function main(argv: readonly string[]): number {
  const root = path.resolve(argv[0] ?? '.');
  let matrix;
  try {
    matrix = loadMatrix(path.join(root, 'docs', 'security', 'permissions.yaml'));
  } catch (e) {
    if (e instanceof MatrixError) {
      for (const p of e.problems) console.error(`matrix: ${p}`);
      return 1;
    }
    console.error(e instanceof Error ? e.message : String(e));
    return 2;
  }
  const report = checkConsistency(matrix, loadContractOperations(path.join(root, 'docs', 'api')));
  console.log(
    `operations=${report.operations} actions=${report.actions} cells=${report.cells} undecided=${report.undecided}`,
  );
  if (report.errors.length > 0) {
    for (const e of report.errors) console.error(`INCONSISTENT: ${e}`);
    return 1;
  }
  console.log('CONSISTENT: every operation maps to matrix actions and x-mish-roles equals the matrix role gate');
  return 0;
}

process.exitCode = main(process.argv.slice(2));
