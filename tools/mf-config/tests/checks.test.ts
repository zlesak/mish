import { describe, expect, it } from 'vitest';
import {
  listingFirstLoadUiEntries,
  unexpectedListingUiEntries,
  budgets,
  checkRouteBudget,
  checkNoBuildPathServed,
  checkNoTypeScriptServed,
  checkSingletonPlacement,
  checkSingletonVersions,
  checkWorkerIsolation,
  classifyFile,
  type AppBuild,
  type MeasuredFile,
} from '../src/checks.ts';

const singletons = {
  react: 'react',
  'react-dom/client': 'react-dom',
  '@mish/i18n': '@mish/i18n',
  '@mish/ui/button': '@mish/ui',
  '@mish/ui/menu': '@mish/ui',
  three: 'three',
  '@mish/3d-viewer': '@mish/3d-viewer',
};
const config = { singletons, hostOnly: ['@mish/ui'] };

const shared = (name: string, js: string[], version = '1.0.0') => ({
  name,
  version,
  assets: { js: { sync: js, async: [] as string[] } },
});

function shell(): AppBuild {
  return {
    name: 'shell',
    base: '/',
    role: 'host',
    manifest: {
      shared: [
        shared('react', ['static/js/react.js']),
        shared('react-dom/client', ['static/js/dom.js']),
        shared('@mish/i18n', ['static/js/i18n.js']),
        shared('@mish/ui/button', []),
      ],
    },
    chunkMap: {
      'static/js/index.js': { packages: ['@module-federation/runtime-core'], uiEntries: [] },
      'static/js/react.js': { packages: ['react'], uiEntries: [] },
      'static/js/dom.js': { packages: ['react-dom', 'scheduler'], uiEntries: [] },
      'static/js/i18n.js': { packages: ['@mish/i18n', 'i18next', 'react-i18next'], uiEntries: [] },
      'static/js/button.js': { packages: ['@mish/ui', 'react-aria-components'], uiEntries: ['button'] },
      'static/js/app.js': { packages: [], uiEntries: [] },
      'static/css/x.css': { packages: ['@mish/ui'], uiEntries: [] },
    },
  };
}

function remote(name: string, chunkMap: AppBuild['chunkMap'], extraShared: ReturnType<typeof shared>[] = []): AppBuild {
  return {
    name,
    base: `/remotes/${name}/`,
    role: 'remote',
    manifest: { shared: [shared('react', ['static/js/react.js']), ...extraShared] },
    chunkMap: {
      'remoteEntry.js': { packages: ['@module-federation/webpack-bundler-runtime'], uiEntries: [] },
      'static/js/react.js': { packages: ['react'], uiEntries: [] },
      ...chunkMap,
    },
  };
}

const goodModels = () =>
  remote(
    'models',
    {
      'static/js/expose.js': { packages: [], uiEntries: [] },
      'static/js/three.js': { packages: ['three'], uiEntries: [] },
      'static/js/viewer.js': { packages: ['@mish/3d-viewer', 'three/examples'], uiEntries: [] },
      // The chapter editor's lazy chunk: the editor library with the remote's code bundled into it (M2-10).
      'static/js/async/editor.js': { packages: ['@tiptap/core', 'prosemirror-view'], uiEntries: [] },
    },
    [shared('three', ['static/js/three.js'], '0.187.0'), shared('@mish/3d-viewer', ['static/js/viewer.js'])],
  );

describe('MF-01 singleton placement (build stats)', () => {
  it('accepts singleton code only in the shared chunks the manifest declares', () => {
    expect(checkSingletonPlacement([shell(), goodModels()], config)).toEqual([]);
  });

  it('mutant: a remote that does not share three (its own copy in the expose chunk)', () => {
    const models = remote('models', { 'static/js/expose.js': { packages: ['three'], uiEntries: [] } });
    expect(checkSingletonPlacement([shell(), models], config)).toEqual([
      'models: /remotes/models/static/js/expose.js contains three code outside a shared chunk of three',
    ]);
  });

  it('mutant: a deep import three/src/math/* lands in the expose chunk next to the shared three', () => {
    const models = goodModels();
    models.chunkMap['static/js/expose.js'] = { packages: ['three'], uiEntries: [] };
    expect(checkSingletonPlacement([shell(), models], config)).toHaveLength(1);
  });

  it('mutant: three addons bundled by a remote outside the viewer chunk', () => {
    const models = goodModels();
    models.chunkMap['static/js/expose.js'] = { packages: ['three/examples'], uiEntries: [] };
    expect(checkSingletonPlacement([shell(), models], config)).toEqual([
      'models: /remotes/models/static/js/expose.js contains three/examples code outside a shared chunk of @mish/3d-viewer or three',
    ]);
  });

  it("accepts a singleton's own on-demand chunk loaded only by its shared chunks (#453: the viewer's callouts)", () => {
    const models = goodModels();
    models.chunkMap['static/js/async/callouts.js'] = {
      packages: ['@mish/3d-viewer'],
      uiEntries: [],
      loadedFrom: ['static/js/viewer.js'],
    };
    // and one loaded by that on-demand chunk in turn
    models.chunkMap['static/js/async/more.js'] = {
      packages: ['@mish/3d-viewer'],
      uiEntries: [],
      loadedFrom: ['static/js/async/callouts.js'],
    };
    expect(checkSingletonPlacement([shell(), models], config)).toEqual([]);
  });

  it('mutant: an on-demand chunk with singleton code that app code loads (a second copy) is refused', () => {
    const models = goodModels();
    models.chunkMap['static/js/async/callouts.js'] = {
      packages: ['@mish/3d-viewer'],
      uiEntries: [],
      loadedFrom: ['static/js/viewer.js', 'static/js/expose.js'],
    };
    models.chunkMap['static/js/async/three-copy.js'] = {
      packages: ['three'],
      uiEntries: [],
      loadedFrom: ['static/js/viewer.js'],
    };
    expect(checkSingletonPlacement([shell(), models], config)).toEqual([
      'models: /remotes/models/static/js/async/callouts.js contains @mish/3d-viewer code outside a shared chunk of @mish/3d-viewer',
      'models: /remotes/models/static/js/async/three-copy.js contains three code outside a shared chunk of three',
    ]);
  });

  it('mutant: a remote bundles @mish/ui or React Aria (host-only)', () => {
    const models = remote('models', {
      'static/js/expose.js': { packages: ['@mish/ui', 'react-aria-components'], uiEntries: ['button'] },
    });
    expect(checkSingletonPlacement([shell(), models], config)).toEqual([
      'models: /remotes/models/static/js/expose.js contains @mish/ui code outside a shared chunk of @mish/ui',
      'models: /remotes/models/static/js/expose.js contains react-aria-components code outside a shared chunk of @mish/ui',
    ]);
  });

  it('mutant: the OIDC client bundled by a remote instead of using the shared @mish/auth', () => {
    const models = remote('models', { 'static/js/expose.js': { packages: ['oidc-client-ts'], uiEntries: [] } });
    expect(checkSingletonPlacement([shell(), models], config)).toEqual([
      'models: /remotes/models/static/js/expose.js contains oidc-client-ts code outside a shared chunk of @mish/auth',
    ]);
  });

  // W13: the OpenFeature web SDK keeps one API object per page (providers, hooks, the `mish` domain); a remote with its
  // own copy would read the defaults instead of the values the shell loaded.
  it('mutant: the OpenFeature web SDK bundled by a remote instead of using the shared @mish/flags/web', () => {
    const models = remote('models', {
      'static/js/expose.js': { packages: ['@openfeature/web-sdk', '@openfeature/core'], uiEntries: [] },
    });
    expect(checkSingletonPlacement([shell(), models], config)).toEqual([
      'models: /remotes/models/static/js/expose.js contains @openfeature/web-sdk code outside a shared chunk of @mish/flags',
      'models: /remotes/models/static/js/expose.js contains @openfeature/core code outside a shared chunk of @mish/flags',
    ]);
  });

  it('mutant: a private dependency of a singleton imported directly (react-i18next in a remote)', () => {
    const models = remote('models', { 'static/js/expose.js': { packages: ['react-i18next'], uiEntries: [] } });
    expect(checkSingletonPlacement([shell(), models], config)).toHaveLength(1);
  });

  it('mutant: the shell inlines React into its entry instead of the shared chunk', () => {
    const host = shell();
    host.chunkMap['static/js/index.js'] = { packages: ['react'], uiEntries: [] };
    expect(checkSingletonPlacement([host], config)).toEqual([
      'shell: /static/js/index.js contains react code outside a shared chunk of react',
    ]);
  });

  it('text catalogs are data chunks of @mish/i18n: allowed anywhere, counted as shared', () => {
    const models = remote('models', { 'static/js/cs-models.js': { packages: ['@mish/i18n/locales'], uiEntries: [] } });
    expect(checkSingletonPlacement([shell(), models], config)).toEqual([]);
    expect(classifyFile('/remotes/models/static/js/cs-models.js', [shell(), models], config)).toEqual({
      app: 'models',
      kind: 'shared',
    });
  });

  it('a Web Worker chunk of the viewer is its own realm: not a misplaced singleton, counted with the scene', () => {
    const models = goodModels();
    models.chunkMap['static/js/worker.js'] = {
      packages: ['@mish/3d-viewer', '@module-federation/runtime'],
      uiEntries: [],
      worker: true,
    };
    expect(checkSingletonPlacement([shell(), models], config)).toEqual([]);
    expect(classifyFile('/remotes/models/static/js/worker.js', [shell(), models], config)).toEqual({
      app: 'models',
      kind: 'scene',
    });
  });

  it('#615: the isolated mask worker (no chunk of the map) is requested by the reader and counts with the scene', () => {
    const file = 'static/js/worker/textureMask.worker.0123456789.js';
    expect(classifyFile(`/${file}`, [shell(), goodModels()], config)).toEqual({ app: 'shell', kind: 'scene' });
    expect(classifyFile(`/remotes/models/${file}`, [shell(), goodModels()], config)).toEqual({
      app: 'models',
      kind: 'scene',
    });
    // The other isolated worker (the model form's area colours) is its app's own code, not the viewer's.
    const other = 'static/js/worker/areaColors.worker.0123456789.js';
    expect(classifyFile(`/remotes/models/${other}`, [shell(), goodModels()], config)).toEqual({
      app: 'models',
      kind: 'remote',
    });
    expect(classifyFile(`/${other}`, [shell(), goodModels()], config)).toEqual({ app: 'shell', kind: 'shell' });
  });

  it('M2-6: the on-demand Meshopt decoder chunk (no three in it) is no misplaced singleton and counts with the scene', () => {
    const models = goodModels();
    models.chunkMap['static/js/async/decoder.js'] = { packages: ['meshoptimizer'], uiEntries: [] };
    const host = shell();
    host.chunkMap['static/js/async/decoder.js'] = { packages: ['meshoptimizer'], uiEntries: [] };
    expect(checkSingletonPlacement([host, models], config)).toEqual([]);
    expect(classifyFile('/remotes/models/static/js/async/decoder.js', [host, models], config)).toEqual({
      app: 'models',
      kind: 'scene',
    });
    // Not the shell's own code (80 kB row) either.
    expect(classifyFile('/static/js/async/decoder.js', [host, models], config)).toEqual({
      app: 'shell',
      kind: 'scene',
    });
  });

  it('mutant: the same chunk not marked as a worker is a misplaced copy of the viewer', () => {
    const models = goodModels();
    models.chunkMap['static/js/worker.js'] = { packages: ['@mish/3d-viewer'], uiEntries: [] };
    expect(checkSingletonPlacement([shell(), models], config)).toHaveLength(1);
  });

  it('ignores CSS and packages that are not singletons', () => {
    const models = remote('models', { 'static/js/expose.js': { packages: ['clsx', 'zod'], uiEntries: [] } });
    expect(checkSingletonPlacement([shell(), models], config)).toEqual([]);
  });
});

describe('MF-01 one version per singleton', () => {
  it('accepts one version across manifests', () => {
    expect(checkSingletonVersions([shell(), goodModels()])).toEqual([]);
  });
  it('a remote that only consumes a host-only entry declares no version (*)', () => {
    const models = goodModels();
    models.manifest.shared.push(shared('@mish/ui/button', [], '*'));
    expect(checkSingletonVersions([shell(), models])).toEqual([]);
  });

  it('mutant: two versions of react', () => {
    const models = goodModels();
    models.manifest.shared[0] = shared('react', ['static/js/react.js'], '1.0.1');
    expect(checkSingletonVersions([shell(), models])).toEqual(['react: versions 1.0.0, 1.0.1 across manifests']);
  });
});

describe('MF-05 route budgets', () => {
  const apps = [shell(), goodModels()];
  const cls = (path: string) => classifyFile(path, apps, config);

  it('classifies downloaded files by app and budget row', () => {
    expect(cls('/static/js/index.js')).toEqual({ app: 'shell', kind: 'shell' });
    expect(cls('/static/js/app.js')).toEqual({ app: 'shell', kind: 'shell' });
    expect(cls('/static/js/react.js')).toEqual({ app: 'shell', kind: 'shared' });
    expect(cls('/static/js/i18n.js')).toEqual({ app: 'shell', kind: 'shared' });
    // @mish/ui chunks are not in the shell manifest; the chunk map tells.
    expect(cls('/static/js/button.js')).toEqual({ app: 'shell', kind: 'shared' });
    expect(cls('/remotes/models/remoteEntry.js')).toEqual({ app: 'models', kind: 'remoteEntry' });
    expect(cls('/remotes/models/static/js/expose.js')).toEqual({ app: 'models', kind: 'remote' });
    expect(cls('/remotes/models/static/js/three.js')).toEqual({ app: 'models', kind: 'scene' });
    expect(cls('/remotes/models/static/js/viewer.js')).toEqual({ app: 'models', kind: 'scene' });
    expect(cls('/remotes/models/static/js/react.js')).toEqual({ app: 'models', kind: 'shared' });
    expect(cls('/remotes/models/static/js/async/editor.js')).toEqual({ app: 'models', kind: 'editor' });
    expect(cls('/static/js/missing.js')).toBeUndefined();
    expect(cls('/api/health')).toBeUndefined();
  });

  it("a hand-written script at the shell's root (public/auth-callback.js, W10) is the shell's own code", () => {
    expect(cls('/auth-callback.js')).toEqual({ app: 'shell', kind: 'shell' });
    // Only the shell's root: a remote's root script or a nested unknown file stays unknown.
    expect(cls('/remotes/models/stray.js')).toBeUndefined();
    expect(cls('/static/js/missing.js')).toBeUndefined();
  });

  const file = (path: string, gzip: number): MeasuredFile => ({ path, gzip, ...cls(path)! });
  const route = (extra: MeasuredFile[] = []) => [
    file('/static/js/index.js', 40_000),
    file('/static/js/react.js', 70_000),
    file('/static/js/i18n.js', 40_000),
    file('/static/js/button.js', 30_000),
    file('/remotes/models/remoteEntry.js', 14_000),
    file('/remotes/models/static/js/expose.js', 10_000),
    ...extra,
  ];

  it('passes a route within every budget and reports the totals', () => {
    const result = checkRouteBudget('/models', route());
    expect(result.violations).toEqual([]);
    expect(result.totals).toMatchObject({ shell: 40_000, shared: 140_000, scene: 0, total: 204_000 });
  });

  it('mutant: shell own code over 80 kB', () => {
    const result = checkRouteBudget('/', [...route(), file('/static/js/app.js', 41_000)]);
    expect(result.violations).toEqual(['/: shell own code 81.0 kB > 80 kB']);
  });

  it('mutant: remoteEntry over 16 kB', () => {
    const files = route().map((f) => (f.kind === 'remoteEntry' ? { ...f, gzip: 16_001 } : f));
    expect(checkRouteBudget('/models', files).violations).toEqual(['/models: remoteEntry of models 16.0 kB > 16 kB']);
  });

  it('mutant: shared JavaScript over 270 kB (e.g. the user menu loaded with the header)', () => {
    const files = route().map((f) => (f.path.endsWith('button.js') ? { ...f, gzip: 161_000 } : f));
    expect(checkRouteBudget('/models', files).violations).toEqual(['/models: shared JavaScript 271.0 kB > 270 kB']);
  });

  it('shared JavaScript of 269.9 kB is within the 270 kB row (@mish/auth, @mish/rum and @mish/flags/web included)', () => {
    const files = route().map((f) => (f.path.endsWith('button.js') ? { ...f, gzip: 159_900 } : f));
    expect(checkRouteBudget('/models', files).violations).toEqual([]);
  });

  it('mutant: a remote whose own code is over 100 kB', () => {
    const files = route().map((f) => (f.path.endsWith('expose.js') ? { ...f, gzip: 100_001 } : f));
    expect(checkRouteBudget('/models', files).violations).toEqual(['/models: own code of models 100.0 kB > 100 kB']);
  });

  it('mutant: a route without a scene over 350 kB', () => {
    const files = [
      ...route(),
      file('/remotes/models/static/js/expose.js', 90_000),
      file('/static/js/app.js', 39_000),
      file('/static/js/react.js', 20_000),
    ];
    expect(checkRouteBudget('/models', files).violations).toEqual(['/models: route without a scene 353.0 kB > 350 kB']);
  });

  it('a route with a scene gets 600 kB and the viewer its 250 kB', () => {
    const ok = [
      ...route(),
      file('/remotes/models/static/js/three.js', 180_000),
      file('/remotes/models/static/js/viewer.js', 30_000),
    ];
    expect(checkRouteBudget('/models/x', ok).violations).toEqual([]);
    const tooBig = [...ok, file('/remotes/models/static/js/viewer.js', 41_000)];
    expect(checkRouteBudget('/models/x', tooBig).violations).toEqual([
      '/models/x: 3D viewer and three 251.0 kB > 250 kB',
    ]);
  });

  it('mutant: a route with a scene over 600 kB', () => {
    const files = [
      ...route(),
      file('/remotes/models/static/js/three.js', 240_000),
      file('/remotes/models/static/js/expose.js', 90_000),
      file('/static/js/app.js', 39_000),
      file('/static/js/react.js', 30_000),
    ];
    expect(checkRouteBudget('/models/x', files).violations).toEqual([
      '/models/x: route with a scene 603.0 kB > 600 kB',
    ]);
  });

  it('a route with the editor: the library in its own 160 kB row, not the remote own code, and 600 kB in total', () => {
    const ok = [...route(), file('/remotes/models/static/js/async/editor.js', 150_000)];
    const result = checkRouteBudget('/chapters/new', ok);
    expect(result.violations).toEqual([]);
    expect(result.totals).toMatchObject({ editor: 150_000, remote: 10_000, total: 354_000 });
    // Without its own row the same file would break "own code ≤ 100 kB" (the reason for the row); 354 kB is also over
    // the 350 kB of a route without a scene, so the editor route is measured against 600 kB.
    const heavy = [...route(), file('/remotes/models/static/js/async/editor.js', 260_000)];
    expect(checkRouteBudget('/chapters/new', heavy).violations).toEqual([
      '/chapters/new: rich-text editor 260.0 kB > 160 kB',
    ]);
  });

  it('mutant: the editor library over 160 kB', () => {
    const files = [...route(), file('/remotes/models/static/js/async/editor.js', 160_001)];
    expect(checkRouteBudget('/chapters/new', files).violations).toEqual([
      '/chapters/new: rich-text editor 160.0 kB > 160 kB',
    ]);
  });

  it('mutant: a route with the editor over 600 kB', () => {
    const files = [
      ...route(),
      file('/remotes/models/static/js/async/editor.js', 125_000),
      file('/static/js/react.js', 160_000),
      file('/remotes/models/static/js/expose.js', 90_000),
      file('/static/js/app.js', 30_000),
    ];
    expect(checkRouteBudget('/chapters/new', files).violations).toEqual([
      '/chapters/new: shared JavaScript 300.0 kB > 270 kB',
      '/chapters/new: route with the editor 609.0 kB > 600 kB',
    ]);
  });

  it('budgets mirror docs/nfr.md', () => {
    expect(budgets).toEqual({
      shell: 80_000,
      remoteEntry: 16_000,
      remote: 100_000,
      shared: 270_000,
      scene: 250_000,
      editor: 160_000,
      routeWithoutScene: 350_000,
      routeWithScene: 600_000,
    });
  });
});

describe('listing first load (M2-3, nfr.md 270 kB)', () => {
  it('allows the measured listing entries and flags anything loaded eagerly besides them', () => {
    expect(unexpectedListingUiEntries(['page', 'filter-bar', 'pagination', 'toast'])).toEqual([]);
    // #491: the shell's Root renders React Aria's locale provider on every route, a listing included.
    expect(unexpectedListingUiEntries(['page', 'locale', 'app-header', 'app-footer'])).toEqual([]);
    // Mutant: the filter panel's date field imported statically on a listing.
    expect(unexpectedListingUiEntries(['page', 'filter-bar', 'date-field', 'menu', 'date-field'])).toEqual([
      'date-field',
      'menu',
    ]);
  });

  it('lists only existing @mish/ui entries', async () => {
    const { singletons } = await import('../index.js');
    const entries = Object.keys(singletons)
      .filter((key) => key.startsWith('@mish/ui/'))
      .map((key) => key.slice('@mish/ui/'.length));
    expect(listingFirstLoadUiEntries.filter((entry) => !entries.includes(entry))).toEqual([]);
  });
});

describe('Web Workers without the federation runtime', () => {
  const worker = (packages: string[], source: string) => ({
    app: 'models',
    path: '/remotes/models/static/js/worker/textureMask.worker.abc.js',
    packages,
    source,
  });

  it('accepts a plain worker script', () => {
    expect(checkWorkerIsolation([worker([], 'self.onmessage=e=>self.postMessage(e.data)')])).toEqual([]);
  });

  it('mutant: a worker chunk with the federation runtime packages (BUG 1)', () => {
    expect(checkWorkerIsolation([worker(['@mish/3d-viewer', '@module-federation/runtime'], '')])).toEqual([
      expect.stringMatching(/^models: worker .+ contains @module-federation\/runtime;/),
    ]);
  });

  it('mutant: a worker script with federation runtime code but no chunk-map entry', () => {
    const source = 'var e=globalThis._FEDERATION_RUNTIME_CORE;e.setGlobalFederationConstructor(t)';
    expect(checkWorkerIsolation([worker([], source)])).toEqual([
      expect.stringMatching(/contains Module Federation runtime code;/),
    ]);
  });
});

describe('no TypeScript served as is', () => {
  it('accepts built scripts', () => {
    expect(
      checkNoTypeScriptServed(['index.html', 'remotes/models/static/js/worker/textureMask.worker.abc.js']),
    ).toEqual([]);
  });

  it('mutant: an app without pluginIsolatedWorkers copies the worker source verbatim', () => {
    expect(checkNoTypeScriptServed(['remotes/models/static/assets/textureMask.worker.c40e8117a8.ts'])).toEqual([
      expect.stringMatching(/^\/remotes\/models\/static\/assets\/textureMask\.worker\.c40e8117a8\.ts is TypeScript/),
    ]);
  });
});

// #514: the shell bundle carried the absolute path of every @mish/ui entry it provides, so two checkouts of one commit
// built different bundles and a turbo cache hit from another git worktree served the other one's. Any checkout's path
// is caught, not only the one running the check (another worktree, a CI runner, the web image's /repo).
describe('no served file names a build directory', () => {
  const leaks: [string, string][] = [
    ['another worktree', 'import:"/Users/me/repos/mish/wt/i-1/packages/ui/src/entries/app-header.ts"'],
    ['a CI runner', "fallback:'/home/runner/work/mish/mish/apps/shell/src/shared/react-router.ts'"],
    ['the web image', 'e.exports=require("/repo/packages/flags/dist/web.js")'],
    ['installed packages', '[/repo/node_modules/.pnpm/three@0.187.0/node_modules/three/build/three.module.js]'],
    ['a line start', '/srv/build/tools/mf-config/src/serve.ts'],
  ];

  it.each(leaks)('reports a path of %s', (_where, text) => {
    expect(checkNoBuildPathServed(new Map([['static/js/index.abc.js', text]]))).toEqual([
      expect.stringMatching(/^\/static\/js\/index\.abc\.js contains the build path \/\S+\/: a served file/),
    ]);
  });

  it('accepts relative module paths, routes, URLs and prose', () => {
    const files = new Map([
      [
        'static/js/index.abc.js',
        'import:"../../packages/ui/src/entries/app-header.ts",url:"/apps/models/",r:"/remotes/models/static/js/a.js"',
      ],
      ['index.html', '<a href="https://github.com/zlesak/mish/tree/main/packages/ui/src/entries/">ui</a>'],
      ['docs/index.json', '{"text":"The shell lives in apps/shell/src/ and the packages in packages/*/src/."}'],
      ['static/js/b.js', 'fetch("http://localhost:3000/node_modules/x.js");s="//cdn.example/a/node_modules/b"'],
    ]);
    expect(checkNoBuildPathServed(files)).toEqual([]);
  });
});
