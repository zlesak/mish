// Copies the sample models from the legacy repo (zlesak/mishappfrontend test resources) into fixtures/.
// They are not committed here (17 MB of binaries in a throwaway prototype). Override with MISH_LEGACY_REPO.
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const candidates = [
  process.env.MISH_LEGACY_REPO,
  resolve(root, '../../../mishappfrontend'), // mish checked out next to mishappfrontend
  resolve(root, '../../../../mishappfrontend'), // mish worktree in <parent>/wt/<name>
].filter(Boolean);
const legacy = candidates.find((p) => existsSync(join(p, 'src/test/resources/simple_model.glb')));
if (!legacy) {
  console.error('Sample models not found. Set MISH_LEGACY_REPO to a checkout of zlesak/mishappfrontend. Tried:', candidates);
  process.exit(1);
}
const res = join(legacy, 'src/test/resources');
const out = join(root, 'fixtures');
mkdirSync(join(out, 'femur'), { recursive: true });
cpSync(join(res, 'simple_model.glb'), join(out, 'simple_model.glb'));
cpSync(join(res, 'advanced_model/femur.obj'), join(out, 'femur/femur.obj'));
cpSync(join(res, 'advanced_model/femur.1001.jpg'), join(out, 'femur/femur.1001.jpg'));
console.log('fixtures copied from', res);
