// W14 (DEVCR-V5 r2-1): every route this app renders comes from its route list (src/routes.ts), which the e2e
// sweep visits; a literal path that nothing links to would otherwise never be swept.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { routeTableProblems } from '@mish/mf-config/route-table';

const src = import.meta.dirname;
const sources = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(
  // Test helpers (src/test/) mount the remote the way the shell does; they are not the app's route table.
  (file) => file.endsWith('.tsx') && !/\.(test|stories)\.tsx$/.test(file) && !file.startsWith(`test${path.sep}`),
);

describe('route table', () => {
  it('renders only routes from its route list (and the catch-all)', () => {
    expect(sources.length).toBeGreaterThan(0);
    const problems = sources.flatMap((file) =>
      routeTableProblems(readFileSync(path.join(src, file), 'utf8'), [/^routes\.\w+\.path$/]).map(
        (p) => `${file}: ${p}`,
      ),
    );
    expect(problems).toEqual([]);
  });
});
