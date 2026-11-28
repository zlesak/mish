// MF-04: assemble ONE release directory from the shell and all remotes (what nginx would serve).
import { cpSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'release');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(root, 'apps/shell/dist'), out, { recursive: true });
for (const remote of ['models', 'chapters']) {
  cpSync(join(root, 'apps', remote, 'dist'), join(out, 'remotes', remote), { recursive: true });
}
cpSync(join(root, 'mock-api'), join(out, 'mock-api'), { recursive: true });
cpSync(join(root, 'fixtures'), join(out, 'fixtures'), { recursive: true });
writeFileSync(join(out, 'release.json'), JSON.stringify({ builtAt: new Date().toISOString() }, null, 2));
console.log('release assembled in', out);
