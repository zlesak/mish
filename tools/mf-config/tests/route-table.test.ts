import { describe, expect, it } from 'vitest';
import { routeTableProblems } from '../src/route-table';

const allowed = [/^paths\.\w+$/];

describe('routeTableProblems (W14 r2-1: every rendered route comes from the app’s route list)', () => {
  it('accepts routes from the list, index routes, layout routes and the catch-all', () => {
    const source = `
      <Routes>
        <Route index element={<Home />} />
        <Route path={paths.info} element={<Info />} />
        <Route element={<Layout />}>
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>`;
    expect(routeTableProblems(source, allowed)).toEqual([]);
  });

  it('reports a literal path, a template literal and any other expression', () => {
    const source = `
      <Route path="/profile" element={<Profile />} />
      <Route
        path={\`/admin/\${x}\`}
        element={<Admin />}
      />
      <Route path={somewhere.else} element={<X />} />`;
    expect(routeTableProblems(source, allowed)).toEqual([
      'path="/profile"',
      'path={`/admin/${x}`}',
      'path={somewhere.else}',
    ]);
  });
});
