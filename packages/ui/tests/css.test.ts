// FE-02 / FE-09 / #19: component CSS uses only defined tokens, and the tokens + global CSS are loaded once by the
// shell (`@mish/ui/global.css`), never by a component entry (which would repeat them in every component chunk).
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { tokens } from '@mish/tokens';
import { describe, expect, it } from 'vitest';

const src = path.join(import.meta.dirname, '../src');
const files = (readdirSync(src, { recursive: true }) as string[]).map((f) => path.join(src, f));
const css = files.filter((f) => f.endsWith('.css'));
const code = files.filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts') && !f.endsWith('.test.tsx'));
const defined = new Set(Object.values(tokens).map((v) => v.slice('var('.length, -1)));
// Not tokens: set while the page runs. The shell's cookie bar, the save bar and a toolbar that stays at the top
// publish their height, a page with a scene the height of it.
const runtime = [
  '--mish-cookie-bar-height',
  '--mish-save-bar-height',
  '--mish-scene-height',
  '--mish-scene-height-narrow',
  '--mish-sticky-tools-height',
];
runtime.forEach((name) => defined.add(name));

describe('@mish/ui CSS', () => {
  it('references only custom properties defined by @mish/tokens', () => {
    const unknown = css.flatMap((file) =>
      [...readFileSync(file, 'utf8').matchAll(/var\((--mish-[a-z0-9-]+)/g)]
        .map((m) => m[1]!)
        .filter((name) => !defined.has(name))
        .map((name) => `${path.relative(src, file)}: ${name}`),
    );
    expect(unknown).toEqual([]);
  });

  it('loads tokens and global CSS only through global.css', () => {
    const offenders = [...css, ...code]
      .filter((f) => path.basename(f) !== 'global.css')
      .filter((f) => /global\.css|tokens\.css/.test(readFileSync(f, 'utf8').replace(/^\s*\/\/.*$/gm, '')))
      .map((f) => path.relative(src, f));
    expect(offenders).toEqual([]);
  });

  it('#657: a scroll region contains what is positioned in it, so a hidden header does not widen the page', () => {
    const region = readFileSync(path.join(src, 'patterns/ScrollRegion/ScrollRegion.module.css'), 'utf8');
    expect(/\.scroll\s*\{[^}]*position: relative;/.test(region)).toBe(true);
  });

  it('#917: a menu longer than the room of its popover scrolls inside it', () => {
    const menu = readFileSync(path.join(src, 'primitives/Menu/Menu.module.css'), 'utf8');
    expect(menu).toMatch(/\.popover \{[^}]*flex-direction: column;\s*overflow: hidden;/);
    expect(menu).toMatch(/\.menu \{[^}]*min-block-size: 0;\s*overflow-y: auto;/);
  });

  it('#253: programmatic focus targets (tabindex=-1 without a role) draw no ring; :focus-visible keeps it for controls', () => {
    const global = readFileSync(path.join(src, 'global.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(global).toMatch(/:focus-visible\s*\{\s*outline: var\(--mish-focus-width\)/);
    const rule =
      /:where\(([^)]*)\)\[tabindex='-1'\]:not\(\[role\]\):focus-visible\s*\{\s*outline-color: transparent;\s*\}/.exec(
        global,
      );
    expect(rule?.[1]?.split(',').map((s) => s.trim())).toEqual(expect.arrayContaining(['main', 'section', 'h2']));
    expect(rule?.[1]).not.toMatch(/\b(button|a|input|select|textarea)\b/);
  });
});
