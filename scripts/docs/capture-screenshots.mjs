// Screenshots of the new UI for the guides, from a running stack (M2-13). Declarative: scripts/docs/screenshots.config.mjs.
//
//   node scripts/docs/capture-screenshots.mjs --base https://localhost:9443 [--guide chapter-find] [--out <dir>]
//
// Pictures of a public guide go to apps/shell/public/docs/img, of a role guide to the app's store apps/api/guides/img
// (served by the API after the role check, M2-14a).
//
// Signs in as the guide's persona through the Keycloak form of the local test realm (passwords are read from the realm
// export, as in e2e/lib/keycloak.ts), replays the shots in light and dark mode and writes WebP files. Needs Playwright
// (the e2e package's) with Chromium, and `cwebp` (brew install webp) for the conversion. Never run it against a real
// environment: it signs in with the test users.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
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

/** Which guide ids to capture; throws on an id the config does not know. */
export function selectGuides(only) {
  if (!only) return Object.keys(guides);
  if (!(only in guides)) throw new Error(`unknown guide "${only}" (known: ${Object.keys(guides).join(', ')})`);
  return [only];
}

/** The file a shot is written to. */
export const shotFile = (guide, shot, theme) => `${guide}-${shot}${theme === 'dark' ? '-dark' : ''}.webp`;

function passwordOf(username) {
  const realm = JSON.parse(readFileSync(path.join(root, 'infra/keycloak/realm-mish.json'), 'utf8'));
  const value = realm.users.find((u) => u.username === username)?.credentials?.[0]?.value;
  if (!value) throw new Error(`${username} is not a user of the local test realm`);
  return value;
}

const nameOf = (text) => new RegExp(text, 'i');

async function runStep(page, step) {
  if ('goto' in step) await page.goto(step.goto);
  else if ('click' in step) await page.getByRole(step.click.role, { name: nameOf(step.click.name) }).first().click();
  else if ('fill' in step) await page.getByLabel(nameOf(step.fill.label)).fill(step.fill.text);
  else if ('press' in step) await page.keyboard.press(step.press);
  else if ('waitForText' in step) await page.getByText(nameOf(step.waitForText)).first().waitFor();
  else if ('wait' in step) await page.waitForTimeout(step.wait);
  else throw new Error(`unknown step ${JSON.stringify(step)}`);
}

async function signIn(page, user) {
  await page.goto('/prihlaseni?navrat=%2F');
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
          viewport: { width: 1280, height: 800 },
        });
        const page = await context.newPage();
        await signIn(page, guide.user);
        for (const shot of guide.shots) {
          for (const step of shot.steps) await runStep(page, step);
          await page.waitForLoadState('networkidle');
          // The shell moves the focus to the page after a navigation; its outline is not part of the picture.
          await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
          const png = path.join(tmp, 'shot.png');
          const target = shot.region ? page.locator(shot.region.selector) : page;
          await target.screenshot({ path: png });
          const file = path.join(out, shotFile(id, shot.name, theme));
          execFileSync('cwebp', ['-quiet', '-q', '80', '-m', '6', png, '-o', file]);
          console.log(`${path.relative(root, file)} ${(statSync(file).size / 1024).toFixed(1)} kB`);
        }
        await context.close();
      }
    }
  } finally {
    await browser.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
