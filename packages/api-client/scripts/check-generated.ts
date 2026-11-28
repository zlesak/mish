// DS-03: the committed client must be exactly what orval writes from today's docs/api. Regenerates into a scratch
// directory next to src/generated (same depth, so the mutator import is identical) and compares file by file.
// Exit 1 with the differing files; fix with `pnpm --filter @mish/api-client generate`.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const committed = path.join(root, 'src/generated');
const scratch = path.join(root, 'src/.generated-check');

/** Differences between what orval writes now (`generated`) and the committed files. */
export function compareDirs(generated: string, committed: string): string[] {
  const list = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort() : []);
  const names = new Set([...list(generated), ...list(committed)]);
  const problems: string[] = [];
  for (const name of [...names].sort()) {
    const a = path.join(generated, name);
    const b = path.join(committed, name);
    if (!existsSync(b)) problems.push(`${name}: generated but not committed`);
    else if (!existsSync(a)) problems.push(`${name}: committed but no longer generated`);
    else if (readFileSync(a, 'utf8') !== readFileSync(b, 'utf8')) problems.push(`${name}: differs from the contract`);
  }
  return problems;
}

if (import.meta.main) {
  rmSync(scratch, { recursive: true, force: true });
  try {
    execFileSync('pnpm', ['exec', 'orval', '--config', 'orval.config.ts'], {
      cwd: root,
      env: { ...process.env, MISH_API_CLIENT_OUT: 'src/.generated-check' },
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    const problems = compareDirs(scratch, committed);
    if (problems.length > 0) {
      console.error(`check:generated failed (${problems.length}):\n  - ${problems.join('\n  - ')}`);
      console.error('Run `pnpm --filter @mish/api-client generate` and commit src/generated.');
      process.exitCode = 1;
    } else console.log(`check:generated ok: ${readdirSync(committed).length} files match docs/api`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
