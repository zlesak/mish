// MF-01 and MF-05 checks over a built release: which file holds code of which package (chunk map from Rspack stats,
// ./chunk-map.ts) against what each app's mf-manifest.json declares as a shared chunk. The manifest alone is not
// enough (prototype finding #8, DEVCR W6): it lists no files for the @mish/ui entries the shell provides by path, and
// it cannot see a singleton's code that leaked into an expose chunk.

import { WORKER_DIR } from './isolated-worker.ts';

export interface ChunkInfo {
  /** npm and workspace packages whose modules the file contains (./package-of.ts). */
  packages: string[];
  /** `@mish/ui` entry points (`button`, `menu`) the file contains. */
  uiEntries: string[];
  /**
   * Entry of a Web Worker (an async entry chunk: `new Worker(new URL(…))`, e.g. the viewer's texture-mask worker). A
   * worker is its own JavaScript realm: it cannot use shared modules, so the code it bundles is not a second copy of a
   * singleton on the page. It is emitted by whichever copy of its package is built and loaded by the one in use.
   */
  worker?: boolean;
  /**
   * An on-demand chunk (a dynamic `import()`, neither initial nor a worker): the files of the chunks that load it. A
   * singleton's own on-demand chunk (#453: the viewer's area callouts) is loaded by the singleton's runtime from the app
   * that provides it, so it is no second copy – MF-01 accepts it when only that singleton's shared chunks load it.
   */
  loadedFrom?: string[];
}
/** File (relative to the app's dist) → its contents. */
export type ChunkMap = Record<string, ChunkInfo>;

export interface ManifestShared {
  name: string;
  version: string;
  assets: { js: { sync: string[]; async: string[] } };
}
export interface Manifest {
  shared: ManifestShared[];
}

export interface AppBuild {
  name: string;
  /** URL path of the app inside the release: `/` for the shell, `/remotes/<name>/` for a remote. */
  base: string;
  role: 'host' | 'remote';
  manifest: Manifest;
  chunkMap: ChunkMap;
}

export interface CheckConfig {
  /** Shared entry → package (`@mish/mf-config` `singletons`). */
  singletons: Readonly<Record<string, string>>;
  /** Packages only the host provides (`@mish/mf-config` `hostOnly`). */
  hostOnly: readonly string[];
}

/**
 * Packages a singleton brings along: their code is allowed only where the singleton's is (a remote importing
 * react-i18next or React Aria directly would get its own copy). Generic helpers used by app code too
 * (`@swc/helpers`, `use-sync-external-store`) are left out.
 */
const PRIVATE_DEPENDENCIES: readonly [RegExp, readonly string[]][] = [
  [/^scheduler$/, ['react-dom']],
  [/^@tanstack\/query-core$/, ['@tanstack/react-query']],
  [/^(i18next|react-i18next|i18next-icu|intl-messageformat|@formatjs\/.+)$/, ['@mish/i18n']],
  [
    /^(react-aria|react-aria-components|react-stately|@react-aria\/.+|@react-stately\/.+|@react-types\/.+|@internationalized\/.+)$/,
    ['@mish/ui'],
  ],
  [/^@mish\/tokens$/, ['@mish/ui']],
  // The OIDC client: one session per page, so only inside the shell-provided @mish/auth.
  [/^(oidc-client-ts|jwt-decode)$/, ['@mish/auth']],
  // Feature flags (D4, W13): one OpenFeature API per page (providers, hooks, the `mish` domain), so only inside the
  // shell-provided @mish/flags/web; a remote with its own copy would read the defaults, not the loaded values.
  [/^@openfeature\/(web-sdk|core)$/, ['@mish/flags']],
  // three addons (loaders, OrbitControls) belong inside the viewer chunk, or a shared three that bundled them.
  [/^three\/examples$/, ['@mish/3d-viewer', 'three']],
];

/**
 * Data chunks of a shared package (text catalogs of @mish/i18n, one per language and namespace). They are emitted as
 * async chunks of whichever copy of the package imports them and contain no code, so MF-01 does not place them; on a
 * route they count as shared.
 */
const SHARED_DATA = new Set(['@mish/i18n/locales']);

/** Packages counted against the 3D budget row (viewer + three), not the shared row. */
const SCENE_PACKAGES = new Set(['three', '@mish/3d-viewer']);
/**
 * Private dependencies of the viewer loaded only with a scene, counted in its row too: the Meshopt decoder
 * (`meshoptimizer/decoder`, an on-demand chunk of @mish/3d-viewer, M2-6). It uses no three, so it is no singleton.
 */
const SCENE_ONLY_DEPENDENCIES = new Set(['meshoptimizer']);

/**
 * The rich-text editor library (chapter editor, M2-10, R33): Tiptap's MIT packages with ProseMirror and their few
 * private dependencies, loaded lazily only on the editor routes and counted in their own row (`editor`), not in the
 * remote's own code: the library alone is ~150 kB gzip (SPIKE-editor.md), which no "own code ≤ 100 kB" row can hold
 * (decisions of 29. 11. 2026, PLAN-M2 §8).
 */
const EDITOR_PACKAGE = /^(@tiptap\/.+|prosemirror-.+|orderedmap|rope-sequence|w3c-keyname|linkifyjs)$/;
export const isEditorPackage = (pkg: string): boolean => EDITOR_PACKAGE.test(pkg);

function ownersOf(pkg: string, singletonPackages: ReadonlySet<string>): readonly string[] | undefined {
  if (singletonPackages.has(pkg)) return [pkg];
  return PRIVATE_DEPENDENCIES.find(([pattern]) => pattern.test(pkg))?.[1];
}

/**
 * `file` is an on-demand chunk that only `owner`'s shared chunks (or its other such chunks) load: the singleton's own
 * code split off, loaded by the copy of the singleton in use (see {@link ChunkInfo.loadedFrom}).
 */
function loadedOnlyBy(
  app: AppBuild,
  declared: ReadonlyMap<string, ReadonlySet<string>>,
  file: string,
  owner: string,
  seen: Set<string> = new Set(),
): boolean {
  const from = app.chunkMap[file]?.loadedFrom;
  if (!from?.length || seen.has(file)) return false;
  seen.add(file);
  return from.every((parent) => declared.get(parent)?.has(owner) || loadedOnlyBy(app, declared, parent, owner, seen));
}

/** File → packages it is declared a shared chunk of, from the manifest. */
function declaredShared(app: AppBuild, singletons: CheckConfig['singletons']): Map<string, Set<string>> {
  const declared = new Map<string, Set<string>>();
  for (const shared of app.manifest.shared) {
    const pkg = singletons[shared.name] ?? shared.name;
    for (const file of [...shared.assets.js.sync, ...shared.assets.js.async]) {
      const set = declared.get(file) ?? new Set<string>();
      set.add(pkg);
      declared.set(file, set);
    }
  }
  return declared;
}

const isJs = (file: string) => file.endsWith('.js') || file.endsWith('.mjs');

/**
 * MF-01: code of a singleton (and of its private dependencies) may sit only in files the app's manifest declares as
 * that singleton's shared chunk. Host-only packages (@mish/ui) are provided by path and appear in no manifest: the
 * host may hold them anywhere, a remote nowhere. Catches a remote that does not share a singleton, a deep import
 * (`three/src/math/*`) and a host-only package bundled into a remote.
 */
export function checkSingletonPlacement(apps: readonly AppBuild[], config: CheckConfig): string[] {
  const singletonPackages = new Set(Object.values(config.singletons));
  const violations: string[] = [];
  for (const app of apps) {
    const declared = declaredShared(app, config.singletons);
    for (const [file, info] of Object.entries(app.chunkMap)) {
      if (!isJs(file) || info.worker) continue;
      for (const pkg of info.packages) {
        const owners = ownersOf(pkg, singletonPackages);
        if (!owners) continue;
        if (owners.some((owner) => declared.get(file)?.has(owner))) continue;
        if (owners.some((owner) => loadedOnlyBy(app, declared, file, owner))) continue;
        if (app.role === 'host' && owners.some((owner) => config.hostOnly.includes(owner))) continue;
        violations.push(
          `${app.name}: ${app.base}${file} contains ${pkg} code outside a shared chunk of ${owners.join(' or ')}`,
        );
      }
    }
  }
  return violations;
}

/** MF-01: every shared module has one version in all manifests (one lockfile). */
export function checkSingletonVersions(apps: readonly AppBuild[]): string[] {
  const versions = new Map<string, Set<string>>();
  for (const app of apps) {
    for (const shared of app.manifest.shared) {
      const set = versions.get(shared.name) ?? new Set<string>();
      // `*`: a remote that only consumes a host-only entry (import: false) declares no version of its own.
      if (shared.version !== '*') set.add(shared.version);
      versions.set(shared.name, set);
    }
  }
  return [...versions]
    .filter(([, set]) => set.size > 1)
    .map(([name, set]) => `${name}: versions ${[...set].sort().join(', ')} across manifests`);
}

/** A Web Worker script of an app: a worker chunk of the chunk map, or an isolated worker asset (./isolated-worker.ts). */
export interface WorkerFile {
  app: string;
  /** URL path inside the release. */
  path: string;
  /** Packages the chunk map lists for it (none for an isolated worker asset, which is not a chunk). */
  packages: readonly string[];
  source: string;
}

/** Federation runtime code: the runtime packages in the chunk map, or their globals and names in the script. */
const FEDERATION_PACKAGE = /^@module-federation\//;
const FEDERATION_CODE = /federation/i;

/**
 * A worker is its own realm without the shell's federation runtime core (`_FEDERATION_RUNTIME_CORE` on the page), so a
 * worker script that carries the Module Federation runtime throws on start (BUG 1 of the real-model validation: no
 * area highlight in the release build). Every worker must be built without it (pluginIsolatedWorkers).
 */
export function checkWorkerIsolation(workers: readonly WorkerFile[]): string[] {
  const violations: string[] = [];
  for (const worker of workers) {
    const packages = worker.packages.filter((pkg) => FEDERATION_PACKAGE.test(pkg));
    if (packages.length > 0 || FEDERATION_CODE.test(worker.source)) {
      const what = packages.length > 0 ? packages.join(', ') : 'Module Federation runtime code';
      violations.push(
        `${worker.app}: worker ${worker.path} contains ${what}; build it with pluginIsolatedWorkers ` +
          `(new URL('./x.worker.ts', import.meta.url) apart from new Worker(…))`,
      );
    }
  }
  return violations;
}

/**
 * A TypeScript file served as is: a `new URL('./x.worker.ts', import.meta.url)` in an app built without
 * pluginIsolatedWorkers becomes an asset copied verbatim, so the worker would get TypeScript (and no JS MIME type).
 * `paths` are the served files of a release relative to its root.
 */
export function checkNoTypeScriptServed(paths: readonly string[]): string[] {
  return paths
    .filter((file) => /\.[cm]?tsx?$/.test(file))
    .map((file) => `/${file} is TypeScript served as is; a worker file needs pluginIsolatedWorkers in that app`);
}

/**
 * An absolute filesystem path into a workspace (`/<dirs>/packages/ui/src/…`, `/<dirs>/apps/shell/dist/…`) or into
 * installed packages (`/<dirs>/node_modules/…`), whichever checkout, CI runner (`/home/runner/work/mish/mish`) or image
 * (`/repo`) built it. It starts at a delimiter (quote, bracket, space, `=`, `,`, line start), so the path part of a URL
 * (`https://github.com/…/packages/ui/`) never matches, and it needs a directory above the workspace folder and a
 * `src`, `dist` or `node_modules` below the package, so a route like `/apps/models/` does not either.
 */
const BUILD_PATH =
  /(?<![^\s"'`([{=,:;])\/(?:[\w.@+-]+\/)+?(?:(?:apps|packages|tools)\/[\w.@+-]+\/(?:src|dist|node_modules)\/|node_modules\/)/;

/**
 * #514: no served file names a directory it was built in. A bundle that does differs between checkouts of the same
 * commit (and publishes the build machine's paths); turbo, whose cache key has no checkout path, could serve one git
 * worktree the build of another. `files`: served path → text.
 */
export function checkNoBuildPathServed(files: ReadonlyMap<string, string>): string[] {
  const violations: string[] = [];
  for (const [file, text] of files) {
    const found = BUILD_PATH.exec(text)?.[0];
    if (found) violations.push(`/${file} contains the build path ${found}: a served file must not depend on it`);
  }
  return violations;
}

/** Budget rows of docs/nfr.md (gzip JavaScript, 1 kB = 1000 B). */
export const budgets = Object.freeze({
  /** Shell own code, without shared singletons (incl. the MF runtime it provides). */
  shell: 80_000,
  /**
   * remoteEntry.js of one remote (ADR 0004 R15). 15 → 16 kB (29. 11. 2026, the user's mandate for V3 limits, PLAN-M2
   * §8): ~12 kB is the MF runtime in every remote and each shared module a remote consumes adds ~45 B gzip to its
   * consume table (M2-8 measurement), so a real slice reaches 15 kB without any remote code in it.
   */
  remoteEntry: 16_000,
  /** Own code of one remote on a route (its entry chunk, without shared code). */
  remote: 100_000,
  /**
   * Shared JavaScript of one route without three: base singletons (incl. @mish/auth) + the @mish/ui entries it renders.
   * 245 → 270 kB (user decision 29. 11. 2026, PLAN-M2 §8): the typical listing measured 244.6 kB (M2-3), leaving no room
   * for the real listings of V3; 270 kB keeps ~25 kB of headroom. The lazy rules stay (listingFirstLoadUiEntries).
   */
  shared: 270_000,
  /** @mish/3d-viewer with three (routes with a scene). */
  scene: 250_000,
  /**
   * The rich-text editor library of the chapter editor (Tiptap) with the code bundled into its chunk (M2-10, 29. 11.
   * 2026; 130 → 160 kB with the switch to Tiptap, measured ~150 kB): a route with it counts against `routeWithScene`
   * (the editor route also previews models).
   */
  editor: 160_000,
  routeWithoutScene: 350_000,
  routeWithScene: 600_000,
});
export type Budgets = typeof budgets;

/**
 * @mish/ui entries a listing route (models, chapters, later quizzes; #91) may download on its first load. A typical
 * listing with exactly these measured 244.6 kB of shared JavaScript against the then 245 kB row (M2-3; 270 kB since
 * 29. 11. 2026, but the headroom is not for eager extras), so anything else
 * must load on demand: the filter panel's `date-field` (React.lazy; FilterBar renders panel fields only while open),
 * the account `menu`, dialogs, upload components. Listing e2e tests assert it with `unexpectedListingUiEntries`,
 * e.g. `expect(unexpectedListingUiEntries(uiEntriesIn(requested))).toEqual([])`.
 */
export const listingFirstLoadUiEntries: readonly string[] = Object.freeze([
  'page',
  'app-header',
  'app-footer',
  // The landing page's pictures (#281); the shell imports them eagerly (the page is pre-rendered), ~2 kB, so every
  // route downloads the entry although only `/` renders it.
  'landing-art',
  // The stage's callouts (#302); HeroStage imports it eagerly like the pictures, so every route downloads the entry.
  'stage-callout',
  // React Aria's locale (#491): the shell's Root wraps every route in AppLocaleProvider, so every route downloads the
  // entry (~1.4 kB gzip: React Aria's I18nProvider and the language mapping).
  'locale',
  'button',
  'toast',
  'notification',
  'skeleton',
  'status-badge',
  // The rows of the three listings (#659).
  'entity-row',
  'empty-state',
  'pagination',
  'filter-bar',
  'chip',
]);

/** @mish/ui entries among `entries` that a listing must not download on first load (sorted). */
export function unexpectedListingUiEntries(entries: Iterable<string>): string[] {
  return [...new Set(entries)].filter((entry) => !listingFirstLoadUiEntries.includes(entry)).sort();
}

export type FileKind = 'shell' | 'remoteEntry' | 'remote' | 'shared' | 'scene' | 'editor';

/** Which app a downloaded URL path belongs to and which budget row it counts against; undefined if not a built JS file. */
export function classifyFile(
  urlPath: string,
  apps: readonly AppBuild[],
  config: CheckConfig,
): { app: string; kind: FileKind } | undefined {
  const app = [...apps]
    .sort((a, b) => b.base.length - a.base.length)
    .find((candidate) => urlPath.startsWith(candidate.base));
  if (!app) return undefined;
  const file = urlPath.slice(app.base.length);
  const info = app.chunkMap[file];
  // An isolated worker is an asset of its own, in no chunk map (./isolated-worker.ts). The viewer's mask worker
  // counts with the scene: a highlight starts it, on the reader's first load too when a subchapter opens on an area
  // (#615). Any other (the model form's area colours) is its app's own code.
  if (!info && isJs(file) && file.startsWith(WORKER_DIR)) {
    const own = app.role === 'host' ? 'shell' : 'remote';
    return { app: app.name, kind: file.startsWith(`${WORKER_DIR}textureMask.worker.`) ? 'scene' : own };
  }
  // A hand-written script copied from the shell's public/ to the release root (the sign-in callback page's script,
  // W10) is not in the build stats; it is the shell's own code.
  if (!info && app.role === 'host' && isJs(file) && !file.includes('/')) return { app: app.name, kind: 'shell' };
  if (!info || !isJs(file)) return undefined;
  if (app.role === 'remote' && file === 'remoteEntry.js') return { app: app.name, kind: 'remoteEntry' };
  const singletonPackages = new Set(Object.values(config.singletons));
  const owners = info.packages.flatMap((pkg) => ownersOf(pkg, singletonPackages) ?? []);
  if (
    owners.some((owner) => SCENE_PACKAGES.has(owner)) ||
    info.packages.some((pkg) => SCENE_ONLY_DEPENDENCIES.has(pkg))
  ) {
    return { app: app.name, kind: 'scene' };
  }
  if (info.packages.some(isEditorPackage)) return { app: app.name, kind: 'editor' };
  const declared = declaredShared(app, config.singletons).has(file);
  if (declared || owners.length > 0 || info.packages.some((pkg) => SHARED_DATA.has(pkg))) {
    return { app: app.name, kind: 'shared' };
  }
  return { app: app.name, kind: app.role === 'host' ? 'shell' : 'remote' };
}

export interface MeasuredFile {
  path: string;
  /** gzip size in bytes. */
  gzip: number;
  app: string;
  kind: FileKind;
}

export interface RouteResult {
  route: string;
  totals: Record<FileKind | 'total', number>;
  violations: string[];
}

const kb = (bytes: number) => `${(Math.floor(bytes / 100) / 10).toFixed(1)} kB`;

/** MF-05: one route's first load against every budget row of docs/nfr.md. */
export function checkRouteBudget(
  route: string,
  files: readonly MeasuredFile[],
  limits: Budgets = budgets,
): RouteResult {
  const totals: RouteResult['totals'] = {
    shell: 0,
    remoteEntry: 0,
    remote: 0,
    shared: 0,
    scene: 0,
    editor: 0,
    total: 0,
  };
  const perRemote = new Map<string, number>();
  const violations: string[] = [];
  for (const file of files) {
    totals[file.kind] += file.gzip;
    totals.total += file.gzip;
    if (file.kind === 'remote') perRemote.set(file.app, (perRemote.get(file.app) ?? 0) + file.gzip);
    if (file.kind === 'remoteEntry' && file.gzip > limits.remoteEntry) {
      violations.push(`${route}: remoteEntry of ${file.app} ${kb(file.gzip)} > ${limits.remoteEntry / 1000} kB`);
    }
  }
  const over = (label: string, value: number, limit: number) => {
    if (value > limit) violations.push(`${route}: ${label} ${kb(value)} > ${limit / 1000} kB`);
  };
  over('shell own code', totals.shell, limits.shell);
  for (const [app, bytes] of perRemote) over(`own code of ${app}`, bytes, limits.remote);
  over('shared JavaScript', totals.shared, limits.shared);
  over('3D viewer and three', totals.scene, limits.scene);
  over('rich-text editor', totals.editor, limits.editor);
  if (totals.scene > 0) over('route with a scene', totals.total, limits.routeWithScene);
  else if (totals.editor > 0) over('route with the editor', totals.total, limits.routeWithScene);
  else over('route without a scene', totals.total, limits.routeWithoutScene);
  return { route, totals, violations };
}
