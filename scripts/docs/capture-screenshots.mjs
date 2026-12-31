// Screenshots of the new UI for the guides, from a running stack (M2-13). Declarative: scripts/docs/screenshots.config.mjs.
//
//   node scripts/docs/capture-screenshots.mjs --base https://localhost:9443 [--guide chapter-find] [--out <dir>]
//   pnpm docs:screenshots --base https://localhost:9443 --out <dir>
//
// Pictures of a public guide go to apps/shell/public/docs/img, of a role guide to the app's store apps/api/guides/img
// (served by the API after the role check, M2-14a); `--out` puts every picture into one directory instead.
//
// The shots run over the docs dataset (#488, scripts/seed/docs-data.ts) on a dedicated stack: runbook
// docs/runbooks/guide-screenshots.md. Signs in as the guide's persona through the Keycloak form of the stack's test
// realm: a docs persona with the password in DOCS_PASSWORD, a user of the realm export with its password from there
// (as e2e/lib/keycloak.ts). Files to upload come from the repository or, for the femur model, from the folder in
// MISH_DOCS_ASSETS (never from the repository). Replays the shots in the guide's themes and writes WebP files; a shot
// that fails is reported and the rest of that guide skipped, the run goes on and exits 1 at the end. Needs Playwright
// (the e2e package's) with Chromium, and `cwebp` (brew install webp) for the conversion. Never run it against a real
// environment: it signs in with test users.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DOCS_ASSETS_ENV, DOCS_PASSWORD_ENV, DOCS_PERSONAS } from '../seed/docs-data.ts';
import { guides } from './screenshots.config.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const args = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};

/** Public guides (no roles) are static files of the shell; role guides live in the app's store (M2-14a). */
export const PUBLIC_IMG = 'apps/shell/public/docs/img';
export const ROLE_IMG = 'apps/api/guides/img';

/**
 * Where a guide's pictures go: the store of its manifest entry. A role guide's images must never land in the
 * shell's public folder (anyone could download them); an id in neither manifest is an error.
 */
export function imageDir(id, manifests = readManifests()) {
  if (manifests.public.some((e) => e.id === id)) return PUBLIC_IMG;
  if (manifests.role.some((e) => e.id === id)) return ROLE_IMG;
  throw new Error(`guide "${id}" is in neither apps/shell/public/docs/index.json nor apps/api/guides/index.json`);
}

function readManifests() {
  const read = (file) => JSON.parse(readFileSync(path.join(root, file), 'utf8'));
  return { public: read('apps/shell/public/docs/index.json'), role: read('apps/api/guides/index.json') };
}

/** Which guide ids to capture (`--guide a,b`, in that order); throws on an id the config does not know. */
export function selectGuides(only) {
  if (!only) return Object.keys(guides);
  const ids = only.split(',');
  const unknown = ids.filter((id) => !(id in guides));
  if (unknown.length > 0) throw new Error(`unknown guide "${unknown.join(', ')}" (known: ${Object.keys(guides).join(', ')})`);
  return ids;
}

/** The file a shot is written to. */
export const shotFile = (guide, shot, theme) => `${guide}-${shot}${theme === 'dark' ? '-dark' : ''}.webp`;

function passwordOf(username) {
  if (DOCS_PERSONAS.some((p) => p.login === username)) {
    const password = process.env[DOCS_PASSWORD_ENV];
    if (!password) throw new Error(`${username} is a docs persona: set ${DOCS_PASSWORD_ENV}`);
    return password;
  }
  const realm = JSON.parse(readFileSync(path.join(root, 'infra/keycloak/realm-mish.json'), 'utf8'));
  const value = realm.users.find((u) => u.username === username)?.credentials?.[0]?.value;
  if (!value) throw new Error(`${username} is not a user of the local test realm`);
  return value;
}

const nameOf = (text) => new RegExp(text, 'i');

/** The kinds of step a shot may use (screenshots.config.mjs documents each). */
export const STEP_KINDS = [
  'goto',
  'click',
  'fill',
  'select',
  'press',
  'waitForText',
  'waitForSelector',
  'waitForCount',
  'upload',
  'selectText',
  'scrollTo',
  'wait',
  'signInAs',
  'offline',
  'type',
  'chooseLetter',
];

/** Everything wrong with one step of the config (empty = the script can replay it). */
export function stepProblems(step) {
  const kinds = Object.keys(step ?? {});
  if (kinds.length !== 1 || !STEP_KINDS.includes(kinds[0])) return [`unknown step ${JSON.stringify(step)}`];
  const [kind] = kinds;
  const value = step[kind];
  if (kind === 'click' && !(value?.role && value?.name)) return ['click needs { role, name }'];
  if (kind === 'fill' && !(value?.label && typeof value?.text === 'string')) return ['fill needs { label, text }'];
  if (kind === 'select' && !(value?.label && value?.option)) return ['select needs { label, option }'];
  if (kind === 'upload') {
    const files = value?.files ?? [];
    const inline = value?.inline ?? [];
    const assets = value?.assets ?? [];
    if (files.length + inline.length + assets.length === 0) return ['upload needs files, assets or inline files'];
    const missing = files.filter((file) => !existsSync(path.join(root, file)));
    if (missing.length > 0) return [`upload: no such file ${missing.join(', ')}`];
    if (inline.some((file) => !file?.name || typeof file?.text !== 'string')) return ['inline file needs { name, text }'];
    // Assets are file names in the MISH_DOCS_ASSETS folder (checked when the shot runs: the folder is not in the repo).
    const badAsset = (a) => {
      const name = typeof a === 'string' ? a : a?.name;
      if (typeof name !== 'string' || !/^[\w.-]+$/.test(name)) return true;
      if (typeof a === 'string') return false;
      const keys = Object.keys(a).filter((k) => k !== 'name');
      return (
        !keys.every((k) => k === 'as' || k === 'append' || k === 'dropArea') ||
        (a.as !== undefined && typeof a.as !== 'string') ||
        (a.append !== undefined && typeof a.append !== 'string') ||
        (a.dropArea !== undefined && typeof a.dropArea !== 'string')
      );
    };
    if (assets.some(badAsset)) return ['asset is a file name of the asset folder, or { name, as?, append?, dropArea? }'];
  }
  if (kind === 'waitForCount' && !(value?.text && Number.isInteger(value?.count) && value.count > 0))
    return ['waitForCount needs { text, count }'];
  if (kind === 'wait' && !(Number.isInteger(value) && value > 0 && value <= 5000)) return ['wait is 1–5000 ms'];
  if (kind === 'signInAs' && !(typeof value === 'string' && /^[a-z]+$/.test(value))) return ['signInAs needs a user'];
  if (kind === 'offline' && typeof value !== 'boolean') return ['offline is true or false'];
  if (kind === 'chooseLetter' && !(typeof value?.area === 'string' && /^[\w.-]+\.csv$/.test(value?.csv ?? '')))
    return ['chooseLetter needs { area, csv } (an areas CSV of the asset folder)'];
  if (kind === 'type' && !(typeof value?.selector === 'string' && typeof value?.text === 'string'))
    return ['type needs { selector, text }'];
  if (
    kind === 'scrollTo' &&
    typeof value !== 'string' &&
    !(typeof value?.selector === 'string' && Number.isInteger(value?.top) && value.top >= 0)
  )
    return ['scrollTo is a selector, or { selector, top } (the element that many pixels below the top)'];
  return [];
}

/**
 * The files an upload step puts into the page's file input: repository files, files of the docs asset folder
 * (MISH_DOCS_ASSETS; an areas CSV may lose the line of one area, `dropArea`, or get a line appended, `append`, e.g. an
 * area the texture does not have; `as` uploads it under another name) and small inline text files.
 */
export function uploadFiles(upload, assetsDir = process.env[DOCS_ASSETS_ENV]) {
  const type = (name) => (/\.jpe?g$/i.test(name) ? 'image/jpeg' : /\.png$/i.test(name) ? 'image/png' : 'text/plain');
  const asset = (a) => {
    const spec = typeof a === 'string' ? { name: a } : a;
    if (!assetsDir) throw new Error(`the shot uploads ${spec.name} of the docs assets: set ${DOCS_ASSETS_ENV}`);
    let buffer = readFileSync(path.join(assetsDir, spec.name));
    if (spec.dropArea || spec.append) {
      const lines = buffer.toString('utf8').split(/\r?\n/).filter((l) => l.trim() !== '');
      const kept = spec.dropArea ? lines.filter((l) => l.split(';')[1]?.trim() !== spec.dropArea) : lines;
      if (kept.length === lines.length && spec.dropArea) throw new Error(`${spec.name} has no area ${spec.dropArea}`);
      buffer = Buffer.from([...kept, ...(spec.append ? [spec.append] : [])].map((l) => `${l}\n`).join(''));
    }
    return { name: spec.as ?? spec.name, mimeType: type(spec.name), buffer };
  };
  return [
    ...(upload.files ?? []).map((file) => ({
      name: path.basename(file),
      mimeType: type(file),
      buffer: readFileSync(path.join(root, file)),
    })),
    ...(upload.assets ?? []).map(asset),
    ...(upload.inline ?? []).map((file) => ({ name: file.name, mimeType: 'text/plain', buffer: Buffer.from(file.text) })),
  ];
}

/** The colour of `area` in an areas CSV (`#rrggbb;name` lines). */
export function areaColor(csv, area) {
  const line = csv
    .split(/\r?\n/)
    .map((l) => l.split(';'))
    .find(([, name]) => name?.trim() === area);
  if (!line) throw new Error(`the areas CSV has no area ${area}`);
  return line[0].trim().toLowerCase();
}

/**
 * The letter of the open texture question that stands for `color`: the player shows letters only (ASM-051), the
 * attempt the page loaded pairs each with its colour.
 */
export function letterFor(attempt, color) {
  const questions = (attempt?.questions ?? []).filter((q) => q?.type === 'TEXTURE_CLICK');
  const hits = questions.flatMap((q) => (q.letters ?? []).filter((l) => l.color?.toLowerCase() === color));
  if (hits.length !== 1) throw new Error(`${hits.length} letters of the attempt have the colour ${color}`);
  return hits[0].letter;
}

/** The newest attempt (with its questions) each page loaded from the API, for chooseLetter. */
const attempts = new WeakMap();
function recordAttempts(page) {
  page.on('response', async (response) => {
    if (!/\/api\/attempts(\/[^/?]+)?(\?|$)/.test(new URL(response.url()).pathname + '?')) return;
    // eslint-disable-next-line mish/no-dropped-rejection -- the picture of a failure is extra; the failure is already reported
    const body = await response.json().catch(() => null);
    if (Array.isArray(body?.questions)) attempts.set(page, body);
  });
}

async function runStep(page, step) {
  const problems = stepProblems(step);
  if (problems.length > 0) throw new Error(problems.join('; '));
  if ('goto' in step) await page.goto(step.goto);
  else if ('click' in step) await page.getByRole(step.click.role, { name: nameOf(step.click.name) }).first().click();
  else if ('fill' in step) await page.getByLabel(nameOf(step.fill.label)).first().fill(step.fill.text);
  else if ('select' in step)
    await page.getByLabel(nameOf(step.select.label)).first().selectOption({ label: step.select.option });
  else if ('press' in step) await page.keyboard.press(step.press);
  else if ('waitForText' in step) await page.getByText(nameOf(step.waitForText)).first().waitFor({ timeout: 60_000 });
  else if ('waitForSelector' in step) await page.locator(step.waitForSelector).first().waitFor({ timeout: 60_000 });
  else if ('waitForCount' in step) await waitForCount(page, step.waitForCount);
  else if ('upload' in step) await page.locator('input[type="file"]').first().setInputFiles(uploadFiles(step.upload));
  else if ('selectText' in step) await selectText(page, step.selectText);
  else if ('scrollTo' in step && typeof step.scrollTo === 'string')
    await page.locator(step.scrollTo).first().evaluate((el) => el.scrollIntoView({ block: 'center' }));
  else if ('scrollTo' in step)
    // Below a sticky bar: the element's top `top` pixels under the top of the window.
    await page
      .locator(step.scrollTo.selector)
      .first()
      .evaluate((el, top) => window.scrollBy(0, el.getBoundingClientRect().top - top), step.scrollTo.top);
  else if ('type' in step) {
    // Typing into the chapter editor (contenteditable), where a label lookup does not reach.
    await page.locator(step.type.selector).first().click();
    await page.keyboard.type(step.type.text, { delay: 5 });
  }
  else if ('signInAs' in step) {
    // Another persona in the same guide (the overview of a student and of a teacher): Keycloak's SSO cookie goes first.
    await page.context().clearCookies();
    await signIn(page, step.signInAs);
  } else if ('offline' in step) await page.context().setOffline(step.offline);
  else if ('chooseLetter' in step) {
    const dir = process.env[DOCS_ASSETS_ENV];
    if (!dir) throw new Error(`chooseLetter reads ${step.chooseLetter.csv} of the docs assets: set ${DOCS_ASSETS_ENV}`);
    const color = areaColor(readFileSync(path.join(dir, step.chooseLetter.csv), 'utf8'), step.chooseLetter.area);
    const letter = letterFor(attempts.get(page), color);
    await page.getByRole('radio', { name: new RegExp(`^Oblast ${letter}$`) }).click();
  }
  else await page.waitForTimeout(step.wait);
}

/** The region's element with `padding` pixels of the page around it, in page coordinates for a full-page shot (a
 * part taller than the window stays whole); a part that starts at the page's edge keeps a margin. */
export async function paddedClip(page, { selector, padding = 0, until }) {
  const rect = await page
    .locator(selector)
    .first()
    .evaluate((el, until) => {
      const r = el.getBoundingClientRect();
      // A part that stretches to the window ends where `until` (inside it) ends.
      const end = until ? document.querySelector(until)?.getBoundingClientRect().bottom : undefined;
      const doc = document.documentElement;
      return {
        x: r.left + scrollX,
        y: r.top + scrollY,
        w: r.width,
        h: (end ?? r.bottom) - r.top,
        pw: doc.scrollWidth,
        ph: doc.scrollHeight,
      };
    }, until ?? null);
  return clipAround(rect, padding);
}

/** The rectangle `padding` pixels around an element's page rectangle, within the page. */
export function clipAround({ x, y, w, h, pw, ph }, padding) {
  const left = Math.max(0, Math.floor(x - padding));
  const top = Math.max(0, Math.floor(y - padding));
  return {
    x: left,
    y: top,
    width: Math.min(pw, Math.ceil(x + w + padding)) - left,
    height: Math.min(ph, Math.ceil(y + h + padding)) - top,
  };
}

/** Waits until at least `count` elements show `text` (e.g. every uploaded file says "bez virů"). */
async function waitForCount(page, { text, count }) {
  const deadline = Date.now() + 90_000;
  while ((await page.getByText(nameOf(text)).count()) < count) {
    if (Date.now() > deadline) throw new Error(`fewer than ${count} × "${text}" after 90 s`);
    await page.waitForTimeout(250);
  }
}

/** Selects the first occurrence of `text` in the chapter editor, as a user would by dragging over it. */
async function selectText(page, text) {
  await page.locator('[contenteditable="true"]').first().evaluate((root, wanted) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(wanted) ?? -1;
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + wanted.length);
      root.focus();
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    throw new Error(`"${wanted}" is not in the editor`);
  }, text);
}

async function signIn(page, user) {
  await page.goto('/sign-in?return=%2F');
  await page.waitForURL(/\/auth\/realms\/mish\//);
  // The first sign-in after Keycloak starts can be discarded (the form comes back): once more, as e2e/lib/keycloak.ts.
  for (let attempt = 1; ; attempt++) {
    await page.locator('#username').fill(user);
    await page.locator('#password').fill(passwordOf(user));
    await page.locator('#kc-login').click();
    try {
      await page.waitForURL((url) => !url.pathname.startsWith('/auth/'), { timeout: 15_000 });
      break;
    } catch (error) {
      if (attempt === 2) throw error;
    }
  }
  await page.waitForLoadState('networkidle');
  // The cookie notice covers the bottom of every picture; a reader of the guide has dismissed it long ago.
  const notice = page.getByRole('button', { name: 'Rozumím' });
  if (await notice.isVisible()) await notice.click();
}

async function main() {
  const base = args('base');
  if (!base) throw new Error('--base <url of the running stack> is required');
  const outArg = args('out');
  const ids = selectGuides(args('guide'));
  try {
    execFileSync('cwebp', ['-version'], { stdio: 'ignore' });
  } catch {
    throw new Error('cwebp not found (brew install webp)');
  }
  const playwright = createRequire(path.join(root, 'e2e/package.json')).resolve('@playwright/test');
  const { chromium } = await import(pathToFileURL(playwright).href).then((m) => m.default ?? m);
  const tmp = mkdtempSync(path.join(tmpdir(), 'mish-docs-'));
  const browser = await chromium.launch({ channel: 'chromium' });
  const done = [];
  const failed = [];
  const skipped = [];
  try {
    for (const id of ids) {
      const guide = guides[id];
      const out = path.resolve(outArg ?? path.join(root, imageDir(id)));
      mkdirSync(out, { recursive: true });
      for (const theme of guide.themes ?? ['light', 'dark']) {
        const context = await browser.newContext({
          baseURL: base,
          ignoreHTTPSErrors: true,
          locale: 'cs-CZ',
          timezoneId: 'Europe/Prague',
          colorScheme: theme,
          viewport: guide.viewport ?? { width: 1280, height: 800 },
        });
        const page = await context.newPage();
        recordAttempts(page);
        // A shot may leave unsaved changes (a typed chapter, a chosen file); the next shot's navigation leaves them.
        page.on('dialog', (dialog) => dialog.accept());
        // The shots of a guide build on each other: after a failure the rest of the guide is skipped, the run goes on.
        let broken = false;
        for (const shot of guide.shots) {
          const name = `${id}/${shot.name}${theme === 'dark' ? ' (dark)' : ''}`;
          if (broken) {
            skipped.push(name);
            continue;
          }
          try {
            if (shot === guide.shots[0]) await signIn(page, guide.user);
            for (const step of shot.steps) await runStep(page, step);
            await page.waitForLoadState('networkidle');
            // The shell moves the focus to the page after a navigation; its outline is not part of the picture.
            await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
            const png = path.join(tmp, 'shot.png');
            if (shot.region?.padding || shot.region?.until)
              await page.screenshot({ path: png, fullPage: true, clip: await paddedClip(page, shot.region) });
            else await (shot.region ? page.locator(shot.region.selector).first() : page).screenshot({ path: png });
            const file = path.join(out, shotFile(id, shot.name, theme));
            execFileSync('cwebp', ['-quiet', '-q', '80', '-m', '6', png, '-o', file]);
            console.log(`ok   ${name}: ${path.relative(root, file)} ${(statSync(file).size / 1024).toFixed(1)} kB`);
            done.push(name);
          } catch (error) {
            broken = true;
            failed.push(name);
            console.log(`FAIL ${name}: ${String(error?.message ?? error).split('\n')[0]}`);
            // eslint-disable-next-line mish/no-dropped-rejection -- a body that is not JSON holds no questions
            await page.screenshot({ path: path.join(out, `FAILED-${id}-${shot.name}.png`) }).catch(() => {});
          }
        }
        await context.close();
      }
    }
  } finally {
    await browser.close();
    rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`${done.length} shots taken, ${failed.length} failed, ${skipped.length} skipped`);
  if (failed.length > 0) console.log(`failed: ${failed.join(', ')}${skipped.length ? `; skipped: ${skipped.join(', ')}` : ''}`);
  return failed.length + skipped.length === 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  main().then(
    (ok) => process.exit(ok ? 0 : 1),
    (error) => {
      console.error(error.message);
      process.exit(1);
    },
  );
