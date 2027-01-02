// The route list the sweeps are driven by (W14, DEVCR-V5 M2): the shell's own paths (apps/shell/src/paths.ts) and
// every remote's routes (apps/<remote>/src/routes.ts) under the base path the shell mounts it at. The apps own the
// lists and render from them; a new remote must be added to `remoteRoutes` below or the suite refuses to load.
import { pathRoles, paths } from '../../apps/shell/src/paths';
import { remoteList, remotes } from '../../apps/shell/src/remotes';
import { routes as models } from '../../apps/models/src/routes';
import { routes as chapters } from '../../apps/chapters/src/routes';
import { routes as quizzes } from '../../apps/quizzes/src/routes';
import { routes as courses } from '../../apps/courses/src/routes';
import { listedRoutes, type ListedRemoteRoute } from './routes';
import { resolveExample } from './seed';

/** The written guide the sweep opens (apps/shell/public/docs). */
export const DOCS_GUIDE_EXAMPLE = '/help/chapter-find';

/** The person page the sweep opens (#1061): the route is the admin's, so the swept personas get the 403 page. */
const PERSON_EXAMPLE = '/people/nobody';

const remoteRoutes: Record<string, Record<string, ListedRemoteRoute>> = { models, chapters, quizzes, courses };
const missing = remoteList.filter((name) => !remoteRoutes[name]);
if (missing.length) throw new Error(`no route list for remote(s) ${missing.join(', ')} in e2e/lib/route-list.ts`);

/** Examples `seed:<kind>` (a server-made id) resolved to the content the warm-up seeded (lib/seed.ts). */
function withSeeds(routes: Record<string, ListedRemoteRoute>): Record<string, ListedRemoteRoute> {
  return Object.fromEntries(
    Object.entries(routes).map(([key, route]) => [
      key,
      route.example === undefined ? route : { ...route, example: resolveExample(route.example) },
    ]),
  );
}

export const routeList = listedRoutes(
  paths,
  Object.fromEntries(
    remoteList.map((name) => [name, { basePath: remotes[name].basePath, routes: withSeeds(remoteRoutes[name]!) }]),
  ),
).map((route) => {
  // Shell pages behind sign-in (W13: /profile) carry their role like remote routes do.
  const role = (pathRoles as Record<string, ListedRemoteRoute['role']>)[route.template];
  // A shell page with a parameter (M2-13: a documentation guide, #1061: a person) is visited through an example.
  const examples: Record<string, string> = { [paths.docsGuide]: DOCS_GUIDE_EXAMPLE, [paths.person]: PERSON_EXAMPLE };
  const example = examples[route.template];
  const visited = example === undefined ? route : { ...route, path: example };
  return role ? { ...visited, role } : visited;
});

/**
 * Listed routes the page sweep does not open, with the test that covers them instead. Kept short and explicit: the
 * coverage check fails on a listed route that is neither swept nor here, and on an entry here that is not listed.
 */
export const notSwept: Record<string, string> = {
  [paths.signIn]: 'starts the Keycloak sign-in (no page of its own on the stack): features/prihlaseni.feature',
  [`${remotes.chapters.basePath}/sample`]: 'the 404 page until the admin marks a sample: specs/public-sample.spec.ts',
};
