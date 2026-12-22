// MF-04: one release = one directory with the shell at its root and every remote under remotes/<name>/, built
// together from one commit. nginx serves /srv/releases/current → release/<version> (infra/, docs/runbooks).
import {
  cpSync,
  existsSync,
  readdirSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { hostOnly, remoteNames, remotePublicPath, singletons } from '../index.js';
import { CHUNK_MAP_FILE } from './chunk-map.ts';
import type { AppBuild, CheckConfig, ChunkMap, Manifest, WorkerFile } from './checks.ts';
import { WORKER_DIR } from './isolated-worker.ts';

export const repoRoot = path.resolve(import.meta.dirname, '../../..');
export const checkConfig: CheckConfig = { singletons, hostOnly };

/** `2026.12.01-abc1234`: date of the build and the commit, sortable and readable in the releases directory. */
export function releaseVersion(date: Date, commit: string): string {
  const day = date.toISOString().slice(0, 10).replaceAll('-', '.');
  return `${day}-${commit.slice(0, 7)}`;
}

export interface AssembleOptions {
  version: string;
  /** Directory with apps/<app>/dist (the monorepo root). */
  root?: string;
  /** Where release/<version> goes. */
  outDir?: string;
  remotes?: readonly string[];
  /** Full git SHA of the build; release.json carries it so a deploy can check what is served (infra/deploy, W11). */
  commit?: string;
}

/** Build metadata: read by the checks, not served (it would publish the package map of the release). */
const BUILD_METADATA = new Set([CHUNK_MAP_FILE, 'mf-stats.json']);

/** <releases>/meta/<version>: build metadata of the release a path (e.g. `current`) points to. */
export const metaDirOf = (releaseDir: string): string => {
  const real = realpathSync(releaseDir);
  return path.join(path.dirname(real), 'meta', path.basename(real));
};

/**
 * Removes apps/shell/dist and apps/<remote>/dist before `pnpm build:release` builds them (#514). A turbo cache hit
 * restores the cached files over whatever the directory holds and deletes nothing, so without this the files of an
 * earlier build of another commit stay next to the restored ones and the release copies them too. A fresh build cleans
 * its own dist (rsbuild), which is why only a cache hit showed the difference.
 * @returns the removed directories
 */
export function cleanAppDists({
  root = repoRoot,
  remotes = remoteNames,
}: { root?: string; remotes?: readonly string[] } = {}): string[] {
  const dists = ['shell', ...remotes].map((app) => path.join(root, 'apps', app, 'dist'));
  for (const dist of dists) rmSync(dist, { recursive: true, force: true });
  return dists;
}

/**
 * Copies apps/shell/dist and apps/<remote>/dist into <outDir>/<version> (build metadata into <outDir>/meta/<version>),
 * writes release.json and points `current` at it. Never touches the live release: an existing version is refused, the
 * new one is assembled in a temporary directory and renamed into place, and `current` is replaced by renaming a new
 * symlink over it (one atomic step; nginx resolves it per request).
 */
export function assembleRelease({
  version,
  root = repoRoot,
  outDir = path.join(root, 'release'),
  remotes = remoteNames,
  commit,
}: AssembleOptions): string {
  if (commit !== undefined && !/^[0-9a-f]{40}$/.test(commit)) {
    throw new Error(`invalid release commit "${commit}": a full 40-character git SHA is expected`);
  }
  if (!/^[\w.-]+$/.test(version) || version === 'current' || version === 'meta') {
    throw new Error(`invalid release version "${version}"`);
  }
  const target = path.join(outDir, version);
  const metaTarget = path.join(outDir, 'meta', version);
  if (existsSync(target)) {
    throw new Error(`release ${version} already exists in ${outDir}; refusing to overwrite it (set RELEASE_VERSION)`);
  }
  const dists = [['shell', '.'] as const, ...remotes.map((name) => [name, `remotes/${name}`] as const)];
  for (const [app] of dists) {
    const dist = path.join(root, 'apps', app, 'dist');
    if (!existsSync(dist)) throw new Error(`${dist} missing: build the apps first (pnpm build:release does)`);
  }
  mkdirSync(path.join(outDir, 'meta'), { recursive: true });
  const unique = `${process.pid}-${Date.now()}`;
  const tmp = path.join(outDir, `.tmp-${version}-${unique}`);
  const tmpMeta = path.join(outDir, 'meta', `.tmp-${version}-${unique}`);
  try {
    for (const [app, into] of dists) {
      const dist = path.join(root, 'apps', app, 'dist');
      cpSync(dist, path.join(tmp, into), {
        recursive: true,
        filter: (file) => !BUILD_METADATA.has(path.basename(file)),
      });
      for (const meta of BUILD_METADATA) {
        if (existsSync(path.join(dist, meta))) cpSync(path.join(dist, meta), path.join(tmpMeta, into, meta));
      }
    }
    writeFileSync(
      path.join(tmp, 'release.json'),
      `${JSON.stringify({ version, ...(commit ? { commit } : {}), remotes: [...remotes] }, null, 2)}\n`,
    );
    // The release directory decides whether a version exists; metadata without it is left over from a failed
    // assembly (nothing serves or reads it) and is replaced.
    rmSync(metaTarget, { recursive: true, force: true });
    renameSync(tmpMeta, metaTarget);
    renameSync(tmp, target);
  } catch (error) {
    rmSync(tmp, { recursive: true, force: true });
    rmSync(tmpMeta, { recursive: true, force: true });
    throw error;
  }
  pointCurrentAt(outDir, version);
  return target;
}

/**
 * Points <outDir>/current at an existing <outDir>/<version> in one atomic step: a new symlink is renamed over the old
 * one, so a reader (nginx, per request) always resolves either the old or the new release, never nothing.
 */
export function pointCurrentAt(outDir: string, version: string): void {
  const link = path.join(outDir, `.current-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  symlinkSync(version, link);
  renameSync(link, path.join(outDir, 'current'));
}

const readJson = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8')) as T;

/** The apps of an assembled release with their manifests and chunk maps (input of ./checks.ts). */
export function readRelease(
  releaseDir: string,
  remotes: readonly string[] = remoteNames,
  { withShell = true, metaDir = metaDirOf(releaseDir) }: { withShell?: boolean; metaDir?: string } = {},
): AppBuild[] {
  const apps: { name: string; base: string; role: AppBuild['role'] }[] = [
    ...(withShell ? [{ name: 'shell', base: '/', role: 'host' as const }] : []),
    ...remotes.map((name) => ({ name, base: remotePublicPath(name), role: 'remote' as const })),
  ];
  return apps.map(({ name, base, role }) => {
    const dir = path.join(releaseDir, base);
    return {
      name,
      base,
      role,
      manifest: readJson<Manifest>(path.join(dir, 'mf-manifest.json')),
      chunkMap: readJson<ChunkMap>(path.join(metaDir, base, CHUNK_MAP_FILE)),
    };
  });
}

/** Worker scripts of the apps of a release: worker chunks of each chunk map and the isolated worker assets. */
export function readWorkers(releaseDir: string, apps: readonly AppBuild[]): WorkerFile[] {
  const workers: WorkerFile[] = [];
  for (const app of apps) {
    const dir = path.join(releaseDir, app.base);
    const files = new Map<string, readonly string[]>();
    for (const [file, info] of Object.entries(app.chunkMap)) if (info.worker) files.set(file, info.packages);
    const workerDir = path.join(dir, WORKER_DIR);
    if (existsSync(workerDir)) {
      for (const name of readdirSync(workerDir)) {
        if (/\.m?js$/.test(name) && !files.has(`${WORKER_DIR}${name}`)) files.set(`${WORKER_DIR}${name}`, []);
      }
    }
    for (const [file, packages] of files) {
      workers.push({
        app: app.name,
        path: `${app.base}${file}`,
        packages,
        source: readFileSync(path.join(dir, file), 'utf8'),
      });
    }
  }
  return workers;
}

/** Every served file of a release, relative to its root (POSIX separators). */
export function listServedFiles(releaseDir: string): string[] {
  return readdirSync(releaseDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(releaseDir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort();
}
