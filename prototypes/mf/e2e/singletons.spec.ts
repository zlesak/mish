import { expect, test } from '@playwright/test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { classify, fileMap, manifests, moduleMap, recordDownloads, RELEASE, SINGLETON_PACKAGES, writeResult } from './lib';

// three core logs this through its own warn helper; the string exists only in three's WebGLRenderer
const THREE_MARKER = 'WebGLRenderer: Context Lost.';

function jsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? jsFiles(p) : p.endsWith('.js') ? [p] : [];
  });
}

const renderedCount = (n: number) => performance.getEntriesByName('mish:model-rendered').length >= n;

test('three, React and the QueryClient exist once across shell -> models -> chapters', async ({ page }) => {
  const downloads = recordDownloads(page);
  const map = fileMap();

  // shell -> models list -> model detail -> chapters list -> chapter detail -> models -> other model detail
  await page.goto('/');
  await page.getByRole('navigation').getByRole('link', { name: 'Modely' }).click();
  await page.getByRole('heading', { level: 1, name: 'Modely' }).waitFor();
  await page.getByRole('link', { name: /Otevřít model Ukázkový/ }).click();
  await page.waitForFunction(renderedCount, 1, { timeout: 60_000 });
  await page.getByRole('navigation').getByRole('link', { name: 'Kapitoly' }).click();
  await page.getByRole('link', { name: /Číst kapitolu Kosti/ }).click();
  await page.waitForFunction(renderedCount, 2, { timeout: 60_000 });
  await page.getByRole('navigation').getByRole('link', { name: 'Modely' }).click();
  await page.getByRole('link', { name: /Otevřít model Stehenní/ }).click();
  await page.waitForFunction(renderedCount, 3, { timeout: 60_000 });
  await page.waitForLoadState('networkidle');

  const js = downloads.filter((d) => d.path.endsWith('.js'));
  const modules = moduleMap();
  const enriched = js.map((d) => ({ ...d, ...classify(d.path, map), packages: modules.get(d.path) }));

  // 0) module level (Rspack stats): which downloaded files contain code of which package. This sees a
  //    copy of three wherever it is (unshared copy in a remote, deep import into an expose chunk), not
  //    only in files the MF manifest declares as shared.
  const unmapped = enriched.filter((d) => !d.packages).map((d) => d.path);
  const filesWith = (pkg: string) => enriched.filter((d) => d.packages?.includes(pkg));
  const threeCoreFiles = filesWith('three').map((d) => ({ path: d.path, app: d.app, shared: d.shared ?? null, encodedBytes: d.encodedBytes }));
  const packageSources: Record<string, { apps: string[]; undeclared: string[] }> = {};
  for (const pkg of SINGLETON_PACKAGES) {
    const files = filesWith(pkg);
    if (!files.length) continue;
    packageSources[pkg] = {
      apps: [...new Set(files.map((d) => d.app))],
      // a singleton's code is allowed only in files the manifest declares as shared modules
      undeclared: files.filter((d) => !d.shared).map((d) => d.path),
    };
  }

  // 1) network: every shared singleton came from exactly one app (one provider), each file once
  const providers: Record<string, string[]> = {};
  for (const d of enriched) if (d.shared) (providers[d.shared] ??= []).includes(d.app) || providers[d.shared].push(d.app);
  const duplicateFiles = js.map((d) => d.path).filter((p, i, a) => a.indexOf(p) !== i);
  const threeDownloads = enriched.filter((d) => d.shared === 'three');

  // 2) build: three core is only inside the files the manifests declare as the shared `three` chunk
  const declaredThree = manifests().flatMap(({ base, manifest }) =>
    manifest.shared.filter((s: any) => s.name === 'three').flatMap((s: any) => s.assets.js.sync.map((f: string) => base + f)),
  );
  const buildThreeCore = [...modules].filter(([, pkgs]) => pkgs.includes('three')).map(([f]) => f);
  const filesWithThree = jsFiles(RELEASE)
    .filter((f) => readFileSync(f, 'utf8').includes(THREE_MARKER))
    .map((f) => '/' + relative(RELEASE, f));
  const versions: Record<string, string[]> = {};
  for (const { manifest } of manifests())
    for (const s of manifest.shared) (versions[s.name] ??= []).includes(s.version) || versions[s.name].push(s.version);

  // 3) runtime identities from the probe each app pushes on mount
  const identity = await page.evaluate(() => {
    const p = window.__mishProbe as any[];
    const same = (f: (x: any) => unknown) => p.every((x) => f(x) === f(p[0]));
    const remotes = p.filter((x) => x.app !== 'shell');
    return {
      apps: [...new Set(p.map((x) => x.app))],
      react: same((x) => x.React.createElement),
      reactDom: same((x) => x.ReactDOM.createPortal),
      router: same((x) => x.Router.useNavigate),
      ui: same((x) => x.Ui.useUi),
      queryClient: same((x) => x.queryClient),
      uiContextFromShell: remotes.every((x) => x.ui?.locale === 'cs') && remotes.every((x) => x.ui === remotes[0].ui),
      reactVersion: p[0].React.version,
    };
  });
  const dataRequests = downloads.filter((d) => d.path.startsWith('/mock-api/')).map((d) => d.path);

  const result = {
    flow: 'shell / -> models list -> models/ukazka (GLB) -> chapters list -> chapters/kosti-dolni-koncetiny (OBJ) -> models list -> models/femur',
    threeDownloads: threeDownloads.map((d) => ({ path: d.path, encodedBytes: d.encodedBytes })),
    threeCoreFiles,
    packageSources,
    unmapped,
    providers,
    duplicateFiles,
    build: { declaredThree, filesWithThree, buildThreeCore, sharedVersions: versions },
    identity,
    dataRequests,
    jsDownloads: enriched.map(({ path, app, bucket, shared, encodedBytes }) => ({ path, app, bucket, shared, encodedBytes })),
  };
  writeResult('singletons', result);
  console.log(JSON.stringify({ threeCoreFiles, packageSources, unmapped, threeDownloads: result.threeDownloads, providers, duplicateFiles, identity, dataRequests }, null, 1));

  expect(unmapped, 'every downloaded JS file is in the module map').toEqual([]);
  expect(threeCoreFiles, 'three core code downloaded in exactly one file, the shared chunk').toHaveLength(1);
  expect(threeCoreFiles[0].shared).toBe('three');
  for (const [pkg, src] of Object.entries(packageSources)) {
    expect(src.apps, `${pkg}: code downloaded from one app only`).toHaveLength(1);
    expect(src.undeclared, `${pkg}: code only in manifest-declared shared files`).toEqual([]);
  }
  expect(buildThreeCore.sort(), 'build: three core only in the declared shared chunks').toEqual(declaredThree.sort());
  expect(threeDownloads).toHaveLength(1);
  expect(duplicateFiles).toEqual([]);
  for (const [name, apps] of Object.entries(providers)) expect(apps, `${name} provided by one app`).toHaveLength(1);
  expect(filesWithThree.sort()).toEqual(declaredThree.sort());
  for (const [name, v] of Object.entries(versions)) expect(v, `${name} has one version in all manifests`).toHaveLength(1);
  expect(identity).toMatchObject({ react: true, reactDom: true, router: true, ui: true, queryClient: true, uiContextFromShell: true });
  expect(identity.apps).toEqual(['shell', 'models', 'chapters']);
  // one QueryClient = one cache: the models list is fetched once although both remotes use it
  expect(dataRequests.filter((p) => p.endsWith('models.json'))).toHaveLength(1);
});
