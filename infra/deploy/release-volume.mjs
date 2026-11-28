#!/usr/bin/env node
// Frontend releases in the volume nginx serves (W11, MF-04). Runs inside the mish-web image (its entrypoint), as an
// unprivileged user, against /srv/releases:
//
//   install                     copy this image's release (/release/<version>) into <volume>/<version>
//   switch <version> [--rollback]
//                               point <volume>/current at an installed release, in one rename
//   current | previous | list   what is served, what a rollback would return to, what is installed
//   plan-rollback <app version> what rollback.sh does next (finish an interrupted switch, or go one release back)
//
// Layout (same as `pnpm build:release`, tools/mf-config/src/release-layout.ts):
//   <volume>/<version>/          shell at the root, remotes/<name>/, release.json      ← served while current
//   <volume>/meta/<version>/     build metadata (chunk map, stats), never served
//   <volume>/current → <version> the symlink nginx resolves on every request
//   <volume>/deployments.log     one JSON line per switch; outside `current`, so never served
//
// A release directory appears at once (copied to a temporary name, then renamed) and is never changed afterwards;
// `current` is replaced by renaming a new symlink over it (rename(2) is atomic), so a request sees either the old or
// the new release, never a mix (MF-04). Old releases stay, which is what makes a rollback a symlink switch.
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, appendFileSync } from 'node:fs';
import path from 'node:path';

const volume = process.env.RELEASES_DIR ?? '/srv/releases';
const source = process.env.RELEASE_SRC ?? '/release';
const LOG = 'deployments.log';

function fail(message) {
  console.error(`release-volume: ${message}`);
  process.exit(1);
}

function checkVersion(version) {
  if (!version || !/^[\w][\w.-]*$/.test(version) || ['current', 'meta', LOG].includes(version)) {
    fail(`invalid release version "${version ?? ''}"`);
  }
  return version;
}

const unique = () => `${process.pid}-${Date.now()}`;
const releaseJson = (dir) => readFileSync(path.join(dir, 'release.json'), 'utf8');

function current() {
  try {
    return readlinkSync(path.join(volume, 'current'));
  } catch {
    return '';
  }
}

/** The deployed releases as a stack: a deploy pushes, a rollback pops (so two rollbacks go two releases back). */
function history() {
  const file = path.join(volume, LOG);
  if (!existsSync(file)) return [];
  const stack = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const entry = JSON.parse(line);
    if (entry.kind === 'rollback') stack.pop();
    else if (stack.at(-1) !== entry.to) stack.push(entry.to);
  }
  return stack;
}

function install() {
  const version = checkVersion(process.env.RELEASE_VERSION);
  const from = path.join(source, version);
  if (!existsSync(path.join(from, 'release.json'))) fail(`${from}/release.json missing: not a release image`);
  const target = path.join(volume, version);
  if (existsSync(target)) {
    if (releaseJson(target) !== releaseJson(from)) fail(`${target} exists and differs from this image's release`);
    console.log(`${version}: already installed`);
    return;
  }
  const tmp = path.join(volume, `.tmp-${version}-${unique()}`);
  const metaFrom = path.join(source, 'meta', version);
  const metaTarget = path.join(volume, 'meta', version);
  try {
    cpSync(from, tmp, { recursive: true });
    if (existsSync(metaFrom)) {
      mkdirSync(path.join(volume, 'meta'), { recursive: true });
      rmSync(metaTarget, { recursive: true, force: true });
      cpSync(metaFrom, metaTarget, { recursive: true });
    }
    renameSync(tmp, target);
  } catch (error) {
    rmSync(tmp, { recursive: true, force: true });
    throw error;
  }
  console.log(`${version}: installed`);
}

function switchTo(version, rollback) {
  checkVersion(version);
  if (!existsSync(path.join(volume, version, 'release.json'))) fail(`release ${version} is not installed`);
  const was = current();
  if (rollback) {
    const stack = history();
    const previous = stack.at(-2);
    if (previous !== version) fail(`rollback must return to the previous release (${previous ?? 'none'}), not ${version}`);
  }
  if (was === version && !rollback) {
    console.log(`current: ${version} (unchanged)`);
    return;
  }
  const link = path.join(volume, `.current-${unique()}`);
  symlinkSync(version, link);
  try {
    renameSync(link, path.join(volume, 'current'));
  } catch (error) {
    rmSync(link, { force: true });
    throw error;
  }
  const entry = { at: new Date().toISOString(), kind: rollback ? 'rollback' : 'deploy', from: was || null, to: version };
  appendFileSync(path.join(volume, LOG), `${JSON.stringify(entry)}\n`);
  console.log(`current: ${was || '(none)'} -> ${version}`);
}

/**
 * What rollback.sh should do, given the app version deploy.sh recorded as running (DEVCR-V4 m2):
 *   finish <current>   the app and the frontend differ (a rollback or deploy was interrupted after one half):
 *                      bring the app to the frontend's release, without touching the history;
 *   rollback <prev>    both are the same release: go back to the one deployed before it.
 */
function planRollback(appVersion) {
  const now = current();
  if (now && appVersion && appVersion !== now) {
    console.log(`finish ${now}`);
    return;
  }
  const previous = history().at(-2);
  if (!previous) fail(`no earlier release recorded (current: ${now || 'none'})`);
  console.log(`rollback ${previous}`);
}

function list() {
  const now = current();
  for (const name of readdirSync(volume).sort()) {
    if (name === 'current' || name === 'meta' || name === LOG || name.startsWith('.')) continue;
    if (!lstatSync(path.join(volume, name)).isDirectory()) continue;
    console.log(`${name === now ? '*' : ' '} ${name}`);
  }
}

const [command, ...args] = process.argv.slice(2);
switch (command) {
  case 'install':
    install();
    break;
  case 'switch':
    switchTo(args[0], args.includes('--rollback'));
    break;
  case 'current':
    console.log(current());
    break;
  case 'previous':
    console.log(history().at(-2) ?? '');
    break;
  case 'plan-rollback':
    planRollback(args[0]);
    break;
  case 'list':
    list();
    break;
  default:
    fail(`unknown command "${command ?? ''}" (install | switch <version> [--rollback] | current | previous | plan-rollback <app> | list)`);
}
