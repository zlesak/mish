// The fixture shares React and @mish/ui exactly as the real apps do, through the same @mish/mf-config (host = shell
// role, remote = remote role). React pins come from this package (the same exact versions as the apps; one
// lockfile). Router, TanStack Query and i18n are not used by the fixture: they get placeholder pins only to satisfy
// sharedSingletons' checks and are then left out.
import { sharedSingletons, singletons } from '@mish/mf-config';
import ui from '../package.json' with { type: 'json' };

const pins: Record<string, string> = {};
for (const pkg of new Set(Object.values(singletons))) {
  pins[pkg] = pkg.startsWith('@mish/')
    ? 'workspace:*'
    : ((ui.devDependencies as Record<string, string>)[pkg] ?? '0.0.0');
}

// @mish/i18n: filter-bar uses its dayRangeToUtc; shared like in the apps (a singleton every route already loads), so
// it is not counted as @mish/ui code.
const relevant = (entry: string) =>
  entry === 'react' ||
  entry.startsWith('react/') ||
  entry.startsWith('react-dom') ||
  entry === '@mish/i18n' ||
  entry.startsWith('@mish/ui/');

/** `root`: the host's directory (its build context), which the entries it provides are relative to (#514). */
export function fixtureShared(role: 'host' | 'remote', root?: string) {
  const options = role === 'host' ? { role, root: root ?? '' } : { role };
  const all = sharedSingletons({ name: `mf-fixture-${role}`, dependencies: pins }, options);
  return Object.fromEntries(Object.entries(all).filter(([entry]) => relevant(entry)));
}
