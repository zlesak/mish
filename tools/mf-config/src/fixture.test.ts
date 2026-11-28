// MF-01 on real builds: two remotes that use three, checked from build stats (chunk-map.json) against their
// manifests. The prototype's two mutants (zlesak/mish#5, README finding 8) must fail the check: a remote that does
// not share three, and a deep import three/src/math/*. A third: a three addon imported outside the viewer (W9).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildFixture, threeShared, type Variant } from '../fixture/build.ts';
import { checkSingletonPlacement, checkSingletonVersions } from './checks.ts';
import { readRelease } from './release-layout.ts';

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
