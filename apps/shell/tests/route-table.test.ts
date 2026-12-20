// W14 (DEVCR-V5 r2-1): every route this app renders comes from its route list (src/paths.ts (and each remote under its base path from remotes.ts)), which the e2e
// sweep visits; a literal path that nothing links to would otherwise never be swept.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { routeTableProblems } from '@mish/mf-config/route-table';

const src = path.resolve(import.meta.dirname, '../src');
const sources = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(
  (file) => file.endsWith('.tsx') && !/\.(test|stories)\.tsx$/.test(file),
);

describe('route table', () => {
  it('renders only routes from its route list (and the catch-all)', () => {
    expect(sources.length).toBeGreaterThan(0);
    const problems = sources.flatMap((file) =>
      routeTableProblems(readFileSync(path.join(src, file), 'utf8'), [
        /^paths\.\w+$/,
        /^legacyPaths\.\w+$/,
        /^`\$\{remotes\[name\]\.basePath\}\/\*`$/,
      ]).map((p) => `${file}: ${p}`),
    );
    expect(problems).toEqual([]);
  });
});
