// The <style> elements React Aria injects at runtime, read from the installed package (not copied), and their CSP
// hashes. The page CSP (infra/nginx/snippets/headers-page.conf) allows exactly these texts in style-src.
import { createHash } from 'node:crypto';
import { existsSync, globSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { inRepo } from '../src/repo';

/** Directory of the react-aria package that @mish/ui (react-aria-components) resolves at build time. */
export function reactAriaDir(): { dir: string; version: string } {
  const fromUi = createRequire(inRepo('packages/ui/package.json'));
  const rac = fromUi.resolve('react-aria-components/package.json');
  const pkgJson = createRequire(rac).resolve('react-aria/package.json');
  return {
    dir: path.dirname(pkgJson),
    version: (JSON.parse(readFileSync(pkgJson, 'utf8')) as { version: string }).version,
  };
}

/**
 * Text of every `style.textContent = `…`.trim()` in a module source, with `${identifier}` replaced by the string
 * constant of that name in the same file (the bundled module inlines e.g. the pressable attribute that way).
 */
export function injectedStyleTexts(source: string): string[] {
  const constants = new Map(
    [...source.matchAll(/const ([\w$]+) = '([^']*)';/g)].map((m) => [m[1] ?? '', m[2] ?? ''] as const),
  );
  return [...source.matchAll(/\.textContent = `([^`]*)`\.trim\(\)/g)].map((m) =>
    (m[1] ?? '')
      .replace(/\$\{([\w$]+)\}/g, (_all, name: string) => {
        const value = constants.get(name);
        if (value === undefined) throw new Error(`unresolved \${${name}} in a React Aria style`);
        return value;
      })
      .trim(),
  );
}

/** CSP source expression of a style text ('sha256-…'): the browser hashes the element's text as UTF-8. */
export const cspHash = (text: string) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;

/** The modules that inject styles: usePress (every pressable element) and usePreventScroll (iOS, open modal). */
export const STYLE_MODULES = ['dist/private/interactions/usePress.mjs', 'dist/private/overlays/usePreventScroll.mjs'];

/**
 * Modules that add styles at runtime but need no CSP allowance here, with the reason. TokenField uses a constructed
 * stylesheet (adoptedStyleSheets) and @mish/ui does not use TokenField (checked by the test).
 */
export const STYLE_MODULES_NOT_HASHED: Readonly<Record<string, string>> = {
  'react-aria-components/dist/private/TokenField.mjs': 'not used by @mish/ui; constructed stylesheet, not a <style>',
};

/** Ways a module can add CSS at runtime: a <style> element, its text, or a constructed / modified stylesheet. */
export const STYLE_INJECTION =
  /createElement\(\s*['"]style['"]\s*\)|\.textContent\s*=\s*`|insertRule\(|adoptedStyleSheets|new CSSStyleSheet|replaceSync\(/;

/**
 * Every ES module of React Aria (react-aria, react-aria-components, react-stately and any @react-aria/* or
 * @react-stately/* package next to them) that injects CSS at runtime, as `<package>/<path>`. Scanning all of them
 * instead of a fixed list catches a new injection after an upgrade, also one on a code path no e2e runs (iOS).
 */
export function styleInjectingModules(
  source: (file: string) => string = (file) => readFileSync(file, 'utf8'),
): string[] {
  const { dir: ariaDir } = reactAriaDir();
  const fromUi = createRequire(inRepo('packages/ui/package.json'));
  const racDir = path.dirname(fromUi.resolve('react-aria-components/package.json'));
  const scopes = new Set([path.dirname(ariaDir), path.dirname(racDir)]);
  const packages = new Map<string, string>([
    ['react-aria', ariaDir],
    ['react-aria-components', racDir],
  ]);
  for (const nodeModules of scopes) {
    if (existsSync(path.join(nodeModules, 'react-stately')))
      packages.set('react-stately', path.join(nodeModules, 'react-stately'));
    for (const scope of ['@react-aria', '@react-stately']) {
      const scopeDir = path.join(nodeModules, scope);
      if (!existsSync(scopeDir)) continue;
      for (const name of readdirSync(scopeDir)) packages.set(`${scope}/${name}`, path.join(scopeDir, name));
    }
  }
  const found: string[] = [];
  for (const [name, dir] of packages) {
    for (const file of globSync('dist/**/*.mjs', { cwd: dir })) {
      if (STYLE_INJECTION.test(source(path.join(dir, file)))) found.push(`${name}/${file.split(path.sep).join('/')}`);
    }
  }
  return found.sort();
}

export function reactAriaStyleHashes(): { module: string; text: string; hash: string }[] {
  const { dir } = reactAriaDir();
  return STYLE_MODULES.flatMap((module) =>
    injectedStyleTexts(readFileSync(path.join(dir, module), 'utf8')).map((text) => ({
      module,
      text,
      hash: cspHash(text),
    })),
  );
}

/** style-src of the page CSP in the nginx snippet. */
export function styleSrc(snippet = readFileSync(inRepo('infra/nginx/snippets/headers-page.conf'), 'utf8')): string[] {
  const csp = /add_header Content-Security-Policy "([^"]+)"/.exec(snippet)?.[1] ?? '';
  const directive = csp
    .split(';')
    .map((d) => d.trim())
    .find((d) => d.startsWith('style-src '));
  return directive?.split(/\s+/).slice(1) ?? [];
}
