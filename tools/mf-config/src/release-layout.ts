// MF-04: one release = one directory with the shell at its root and every remote under remotes/<name>/, built
// together from one commit. nginx serves /srv/releases/current → release/<version> (infra/, docs/runbooks).
import {
  cpSync,
  existsSync,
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
import type { AppBuild, CheckConfig, ChunkMap, Manifest } from './checks.ts';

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
  const link = path.join(outDir, `.current-${unique}`);
  symlinkSync(version, link);
  renameSync(link, path.join(outDir, 'current'));
  return target;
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
