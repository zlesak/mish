// @ts-check
// Module Federation settings for the shell and every remote, taken from the Module Federation prototype (zlesak/mish#5, removed in #498).
// One object for all apps, so a singleton cannot be shared in one app and bundled in another (MF-01).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * Shared singletons (MF-01). The value is the package whose installed version the entry uses.
 * @type {Readonly<Record<string, string>>}
 */
export const singletons = Object.freeze({
  react: 'react',
  'react/jsx-runtime': 'react',
  'react-dom': 'react-dom',
  'react-dom/client': 'react-dom',
  'react-router': 'react-router',
  '@tanstack/react-query': '@tanstack/react-query',
  '@mish/i18n': '@mish/i18n',
  // Sign-in (#21, R16): one session, one token and one refresh timer for the shell and every remote.
  '@mish/auth': '@mish/auth',
  // Feature flags (D4, R22): one OpenFeature web API and one useFlag store per page, loaded once by the shell
  // (initWebFlags), so a remote's useFlag sees the values the shell fetched. The web SDK lives inside this entry.
  '@mish/flags/web': '@mish/flags',
  // The 3D scene (#20): one three and one viewer for every remote with a scene (two copies would be megabytes and two
  // scenes without a shared cache). Not host-only: the shell renders no scene, so the first remote that shows one
  // provides both (loaded-first); three's addons (loaders, OrbitControls) live inside the viewer chunk.
  three: 'three',
  '@mish/3d-viewer': '@mish/3d-viewer',
  // Chapter content (M2-2, R34): the core (whitelist, outline, check) and the reader, shared so a route downloads them
  // once and only when it shows content (not eager, loaded-first like the viewer). The reader imports the core by
  // name, so both share one copy. @mish/content/schema (zod/mini) is not shared: only the editor's route needs it.
  '@mish/content': '@mish/content',
  '@mish/content/react': '@mish/content',
  // Design system (#19): one entry per component, so a route downloads only the components it renders. Every
  // subpath of @mish/ui `exports` is listed here (checked by tools/guards); the shell provides them all (`hostOnly`).
  '@mish/ui/button': '@mish/ui',
  '@mish/ui/view-switch': '@mish/ui',
  '@mish/ui/text-field': '@mish/ui',
  '@mish/ui/select': '@mish/ui',
  '@mish/ui/dialog': '@mish/ui',
  '@mish/ui/menu': '@mish/ui',
  '@mish/ui/tabs': '@mish/ui',
  '@mish/ui/notification': '@mish/ui',
  '@mish/ui/pagination': '@mish/ui',
  '@mish/ui/status-badge': '@mish/ui',
  '@mish/ui/skeleton': '@mish/ui',
  '@mish/ui/empty-state': '@mish/ui',
  '@mish/ui/toast': '@mish/ui',
  '@mish/ui/app-header': '@mish/ui',
  '@mish/ui/app-footer': '@mish/ui',
  '@mish/ui/page': '@mish/ui',
  '@mish/ui/entity-row': '@mish/ui',
  '@mish/ui/landing-art': '@mish/ui',
  // The callout of a point on a model (#302): the landing page's stage and the viewer's area callouts, one look.
  '@mish/ui/stage-callout': '@mish/ui',
  // Content slices (M2: listings #91, model upload #44/#86, chapter editor).
  '@mish/ui/filter-bar': '@mish/ui',
  '@mish/ui/filter-combo-box': '@mish/ui',
  '@mish/ui/date-field': '@mish/ui',
  '@mish/ui/checkbox': '@mish/ui',
  '@mish/ui/chip': '@mish/ui',
  '@mish/ui/file-list': '@mish/ui',
  '@mish/ui/drop-zone': '@mish/ui',
  '@mish/ui/progress': '@mish/ui',
  '@mish/ui/check-panel': '@mish/ui',
  '@mish/ui/select-dialog': '@mish/ui',
  // A table wider than the screen that the keyboard can scroll (#320): the teachers' overviews, the student's quiz
  // result and the profile; all lazy routes or panels, loaded with them.
  '@mish/ui/scroll-region': '@mish/ui',
  // The viewer's control help behind a "?" button (#452): only on routes with a scene, loaded with the viewer.
  '@mish/ui/toggletip': '@mish/ui',
  // Editors only (V11-2, #67): the leave dialog and the local draft; not on any listing or detail route.
  '@mish/ui/leave-guard': '@mish/ui',
  '@mish/ui/local-draft': '@mish/ui',
  // The bar with "Uložit" of the four editors (#660); its menu's code comes with the first press.
  '@mish/ui/save-bar': '@mish/ui',
  // The outline of an editor: a column beside the text, a panel in a narrow window (CH-060).
  '@mish/ui/outline-panel': '@mish/ui',
  // The guided tour (#456): the shell only, loaded on the overview (the offer) or when the tour starts.
  '@mish/ui/tour': '@mish/ui',
  // React Aria's locale (#491): the shell's root wraps the page in it, so it loads with the shell's first render.
  '@mish/ui/locale': '@mish/ui',
});

/**
 * Packages only the shell provides. Remotes consume them (`import: false`) and never build a fallback, so every
 * component and the React Aria internals behind it (focus scopes, overlay stack, toast queue) exist once, from the
 * shell build, whichever remote renders them; and the sign-in session (@mish/auth: tokens, refresh) exists once, the
 * one the shell configured at start-up; and the feature flags (@mish/flags/web: the values the shell loaded). Also
 * @mish/i18n: the shell has its instance before any remote, and a remote's copy, never used, would list every text
 * catalogue in its remoteEntry (#818; nfr.md: 16 kB).
 * @type {readonly string[]}
 */
export const hostOnly = Object.freeze(['@mish/ui', '@mish/auth', '@mish/flags', '@mish/i18n']);

/**
 * `shared` for @module-federation/rsbuild-plugin. Versions are the exact pins from the app's package.json; every
 * frontend app pins the same ones (one lockfile, checked by tools/guards), so `strictVersion` never trips at runtime.
 * Our own packages (`@mish/*`) are `workspace:*` dependencies built in the same release (MF-04), so they are shared
 * without a version check (`requiredVersion: false`); every frontend app still declares them like any singleton.
 * @param {{ name: string, dependencies?: Record<string, string> }} appPackage the app's package.json
 * @param {{ role: 'host' | 'remote', root?: string }} options required: the shell is the host and provides the
 *   `hostOnly` packages; a remote consumes them. No default, so a remote cannot silently become a second provider. The
 *   host also gives `root`, its app directory (the build context), which its provided entries are relative to.
 */
export function sharedSingletons(appPackage, options) {
  const role = options?.role;
  if (role !== 'host' && role !== 'remote') {
    throw new Error(`${appPackage.name}: sharedSingletons needs { role: 'host' | 'remote' } (got ${String(role)})`);
  }
  const root = options.root;
  if (role === 'host' && (typeof root !== 'string' || !path.isAbsolute(root))) {
    throw new Error(`${appPackage.name}: the host needs { root } = its app directory (got ${String(root)})`);
  }
  /** @type {Record<string, import('./index.d.ts').SharedSingleton>} */
  const shared = {};
  for (const [entry, pkg] of Object.entries(singletons)) {
    const version = appPackage.dependencies?.[pkg];
    if (pkg.startsWith('@mish/') && version === 'workspace:*') {
      if (!hostOnly.includes(pkg)) shared[entry] = { singleton: true, requiredVersion: false };
      // Remote: consume only. Host: provide by path, because MF provides a module given by a bare name only when the
      // host's own code imports it, and the shell does not render every component that a remote may need.
      // Version from the workspace package (one release, MF-04); consumers accept any version.
      else if (role === 'remote') shared[entry] = { singleton: true, requiredVersion: false, import: false };
      else shared[entry] = { singleton: true, requiredVersion: false, ...resolveWorkspaceEntry(entry, String(root)) };
      continue;
    }
    if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
      const expected = pkg.startsWith('@mish/') ? 'workspace:*' : 'an exact version';
      throw new Error(
        `${appPackage.name}: shared singleton ${pkg} must be an exact dependency, ${expected} (got ${version ?? 'none'})`,
      );
    }
    shared[entry] = { singleton: true, requiredVersion: version, strictVersion: true, version };
  }
  return shared;
}

/**
 * Options common to the host and remotes.
 * - shareStrategy 'loaded-first': a remoteEntry is fetched only when its route is used; the default 'version-first'
 *   fetches every remoteEntry at start-up to compare versions, which one lockfile makes pointless (MF-01, MF-05).
 * - dts off: the remote contract is typed in the monorepo (MF-03), not downloaded.
 */
export const federationDefaults = Object.freeze({
  shareStrategy: /** @type {const} */ ('loaded-first'),
  dts: false,
});

/**
 * Path and version of a workspace entry point (`@mish/ui/button` → ../../packages/ui/src/entries/button.ts and the
 * version in packages/ui/package.json), resolved through the package's own `exports` (self-reference).
 * The path is relative to the app directory `root` (Rspack resolves a relative shared `import` against the build
 * context): the bundle carries the `import` string as written, so an absolute one would put the checkout's directory
 * into the served code, and a turbo cache hit from another git worktree would return a bundle that a build here does
 * not produce (#514).
 * @param {string} entry
 * @param {string} root
 * @returns {{ import: string, version: string }}
 */
function resolveWorkspaceEntry(entry, root) {
  const name = entry.split('/')[1] ?? '';
  const packageJson = path.resolve(import.meta.dirname, '../../packages', name, 'package.json');
  const { version } = JSON.parse(readFileSync(packageJson, 'utf8'));
  const relative = path.relative(root, createRequire(packageJson).resolve(entry)).split(path.sep).join('/');
  return { import: relative.startsWith('.') ? relative : `./${relative}`, version };
}

/**
 * Chunk splitting of the shell. Like `splitChunks: false` (every shared fallback is one self-contained chunk, prototype
 * finding #5), except the React Aria internals and @mish/ui's own shared code: those are split by usage across the
 * @mish/ui entries, so a route that renders Button and Dialog downloads the common React Aria code once and a route
 * that renders only Button never downloads Dialog's overlay code.
 */
export const hostSplitChunks = Object.freeze({
  // None of Rsbuild's own groups.
  preset: /** @type {const} */ ('none'),
  chunks: /** @type {const} */ ('async'),
  minSize: 10_000,
  cacheGroups: {
    default: /** @type {const} */ (false),
    defaultVendors: /** @type {const} */ (false),
    mishUi: {
      test: /[\\/](react-aria|react-aria-components|react-stately|@react-aria|@react-stately|@react-types|@internationalized|@swc[\\/]helpers|client-only|use-sync-external-store)[\\/]|[\\/]packages[\\/]ui[\\/]src[\\/]/,
      chunks: /** @type {const} */ ('async'),
      minChunks: 2,
      reuseExistingChunk: true,
      priority: 10,
    },
  },
});

/** The shell provides the MF runtime core once (smaller remoteEntry). */
export const hostExperiments = Object.freeze({
  provideExternalRuntime: true,
  optimization: { disableSnapshot: true, target: /** @type {const} */ ('web') },
});

/** Remotes use the runtime core provided by the shell instead of bundling their own. */
export const remoteExperiments = Object.freeze({
  externalRuntime: true,
  optimization: { disableSnapshot: true, target: /** @type {const} */ ('web') },
});

/**
 * Every remote of the release (glossary: modules and remotes). The shell's `remotes`, the release layout and the
 * route checks come from this list; tools/guards checks it equals the apps/* with a Module Federation config.
 * @type {readonly string[]}
 */
export const remoteNames = Object.freeze(['models', 'chapters', 'quizzes', 'courses']);

/**
 * Path of a remote inside the one release (MF-04): shell at /, each remote at /remotes/<name>/.
 * @param {string} name
 */
export const remotePublicPath = (name) => `/remotes/${name}/`;
