// tools/guards/gitleaks-canary.sh with a stub `gitleaks` on PATH: it must pass only when the scanner reports the
// planted key as generic-api-key, fail when it never fires, and not print a `cat` error when there is no report.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { inRepo } from '../src/repo.js';

const bin = mkdtempSync(path.join(tmpdir(), 'canary-stub-'));
afterAll(() => rmSync(bin, { recursive: true, force: true }));

/** A gitleaks stand-in: parses `--report-path`, writes `report` there (if any) and exits with `status`. */
function runCanary(status: number, report?: string) {
  const body = [
    '#!/usr/bin/env bash',
    'while [ $# -gt 0 ]; do [ "$1" = --report-path ] && path="$2"; shift; done',
    report === undefined ? '' : `printf '%s' '${report}' > "$path"`,
    `exit ${status}`,
  ].join('\n');
  const stub = path.join(bin, 'gitleaks');
  writeFileSync(stub, body);
  chmodSync(stub, 0o755);
  return spawnSync('bash', [inRepo('tools/guards/gitleaks-canary.sh')], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: tmpdir() },
  });
}

describe('gitleaks canary', () => {
  it('passes when the scanner reports the planted key as generic-api-key', () => {
    const result = runCanary(1, '[{"RuleID": "generic-api-key"}]');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('planted secret detected');
  });

  it('fails without noise when the scanner never fires (exit 0, no report)', () => {
    const result = runCanary(0);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('none of 8 freshly generated keys');
    expect(result.stderr).not.toMatch(/cat:|No such file/);
  });

  it('fails when the finding is another rule, and shows that report', () => {
    const result = runCanary(1, '[{"RuleID": "aws-access-token"}]');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('aws-access-token');
  });
});
