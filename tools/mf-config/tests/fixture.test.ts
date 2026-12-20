// MF-01 on real builds: two remotes that use three, checked from build stats (chunk-map.json) against their
// manifests. The prototype's two mutants (zlesak/mish#5, README finding 8) must fail the check: a remote that does
// not share three, and a deep import three/src/math/*. A third: a three addon imported outside the viewer (W9).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildFixture, buildRemote, threeShared, type Variant } from '../fixture/build.ts';
import { checkSingletonPlacement, checkSingletonVersions, checkWorkerIsolation } from '../src/checks.ts';
import { readRelease, readWorkers } from '../src/release-layout.ts';

const root = mkdtempSync(path.join(tmpdir(), 'mf-fixture-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

import { hostOnly, singletons } from '../index.js';

// The real MF-01 configuration of the apps (three and @mish/3d-viewer are singletons since #20).
const config = { singletons, hostOnly };

async function violations(variant: Variant): Promise<string[]> {
  const dir = path.join(root, variant);
  await buildFixture(variant, dir);
  const apps = readRelease(dir, ['remote_a', 'remote_b'], { withShell: false, metaDir: dir });
  return [...checkSingletonPlacement(apps, config), ...checkSingletonVersions(apps)];
}

describe('MF-01 three once (fixture builds)', () => {
  it('shares three as an exact singleton, as the apps do', () => {
    expect(threeShared.three).toEqual({
      singleton: true,
      requiredVersion: '0.187.0',
      strictVersion: true,
      version: '0.187.0',
    });
    expect(singletons).toMatchObject({ three: 'three', '@mish/3d-viewer': '@mish/3d-viewer' });
  });

  it('baseline: three code only in the declared shared chunk of each remote', async () => {
    expect(await violations('baseline')).toEqual([]);
  });

  it('mutant 1: a remote that does not share three fails', async () => {
    const found = await violations('unshared-three');
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((v) => v.startsWith('remote_b: ') && v.includes('contains three code'))).toBe(true);
  });

  it('mutant 2: a deep import three/src/math/* fails', async () => {
    const found = await violations('deep-import');
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((v) => v.startsWith('remote_b: ') && v.includes('contains three code'))).toBe(true);
  });

  it('mutant 3: a three addon imported by a remote outside the viewer fails', async () => {
    const found = await violations('addon-import');
    expect(found.some((v) => v.startsWith('remote_b: ') && v.includes('three/examples'))).toBe(true);
  });
});

// BUG 1 of the real-model validation: the area-highlight worker of a remote carried the federation runtime and threw
// on start in the release build. The worker built the way the viewer builds it passes; the old form fails the check.
describe('Web Workers without the federation runtime (fixture builds)', () => {
  async function workers(entry: string, isolatedWorkers: boolean) {
    const dir = path.join(root, `worker-${path.basename(entry, '.ts')}`);
    await buildRemote('remote_w', entry, path.join(dir, 'remotes/remote_w'), false, { isolatedWorkers });
    const apps = readRelease(dir, ['remote_w'], { withShell: false, metaDir: dir });
    return readWorkers(dir, apps);
  }

  it('an isolated worker is a plain script without the federation runtime', async () => {
    const found = await workers('./worker-isolated.ts', true);
    expect(found.map((w) => w.path)).toEqual([
      expect.stringMatching(/^\/remotes\/remote_w\/static\/js\/worker\/echo\.worker\.\w+\.js$/),
    ]);
    expect(found[0]?.source).toContain('postMessage');
    expect(checkWorkerIsolation(found)).toEqual([]);
  });

  it('mutant: new Worker(new URL(…)) in a federated build carries the federation runtime and fails', async () => {
    const found = await workers('./worker-chunk.ts', true);
    expect(found).toHaveLength(1);
    const violations = checkWorkerIsolation(found);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatch(
      /^remote_w: worker \/remotes\/remote_w\/static\/js\/.+ contains @module-federation\/.*\bruntime\b/,
    );
  });
});
