// Which package a bundled module belongs to, from its path (Rspack stats `name` / `nameForCondition` / identifier).
// Taken from the Module Federation prototype's module map (zlesak/mish#5, removed in #498) and extended to pnpm's store layout.

const NODE_MODULES = /node_modules[\\/]/g;

/**
 * npm package (`react-dom`, `@tanstack/query-core`) or workspace package (`@mish/ui` for packages/ui/…) of a module
 * path; `three` core and its addons (`three/examples`) are told apart, because the addons belong to the viewer.
 * Undefined for app code and bundler runtime.
 */
export function packageOf(modulePath: string | undefined): string | undefined {
  if (!modulePath) return undefined;
  const path = modulePath.replace(/\\/g, '/');
  const matches = [...path.matchAll(NODE_MODULES)];
  const last = matches.at(-1);
  if (last?.index !== undefined) {
    const rest = path.slice(last.index + last[0].length).split('/');
    const scoped = rest[0]?.startsWith('@') ?? false;
    const name = scoped ? `${rest[0]}/${rest[1]}` : rest[0];
    if (!name || name.startsWith('.')) return undefined;
    if (name === 'three') return rest[1] === 'examples' ? 'three/examples' : 'three';
    return name;
  }
  // Text catalogs of @mish/i18n: one data chunk per language and namespace, loaded by whichever i18n copy runs.
  if (/(?:^|\/)packages\/i18n\/locales\//.test(path)) return '@mish/i18n/locales';
  // @mish/content/schema (zod/mini, the SVG whitelist) is not shared on purpose (MF-01 singletons: only the editor's route needs it), so
  // its modules are their own package, not the shared @mish/content core (M2-10).
  // The SVG whitelist belongs to the schema entry only (not the reader's core).
  if (/(?:^|\/)packages\/content\/(?:dist|src)\/(?:schema\/|sanitize\/svg\.)/.test(path)) return '@mish/content/schema';
  // @mish/content/links is not shared either: the few lines of the safe-link rule go with whoever asks, so that a page
  // showing one link doesn't load the whole content chunk.
  if (/(?:^|\/)packages\/content\/(?:dist|src)\/links\./.test(path)) return '@mish/content/links';
  // The same for @mish/content/credit: the licences and lengths of a work's origin, used by the forms too.
  if (/(?:^|\/)packages\/content\/(?:dist|src)\/credit\./.test(path)) return '@mish/content/credit';
  // @mish/content/compare too: only the editor's page with the versions compares chapters, in its own chunk.
  if (/(?:^|\/)packages\/content\/(?:dist|src)\/compare\//.test(path)) return '@mish/content/compare';
  const workspace = /(?:^|\/)packages\/([a-z0-9-]+)\//.exec(path);
  return workspace ? `@mish/${workspace[1]}` : undefined;
}

/** `@mish/ui` entry point (`button`, `text-field`) of a module path, from packages/ui/src/entries/<entry>.ts. */
export function uiEntryOf(modulePath: string | undefined): string | undefined {
  return /packages[\\/]ui[\\/]src[\\/]entries[\\/]([a-z0-9-]+)\.ts/.exec(modulePath ?? '')?.[1];
}
