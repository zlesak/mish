import { describe, expect, it } from 'vitest';
import { packageOf, uiEntryOf } from '../src/package-of.ts';

describe('packageOf', () => {
  it('names the npm package of a module inside the pnpm store', () => {
    expect(packageOf('/r/node_modules/.pnpm/react-dom@19.3.1/node_modules/react-dom/cjs/react-dom.js')).toBe(
      'react-dom',
    );
    expect(packageOf('/r/node_modules/.pnpm/@tanstack+query-core@5/node_modules/@tanstack/query-core/build/x.js')).toBe(
      '@tanstack/query-core',
    );
    expect(packageOf('C:\\r\\node_modules\\scheduler\\index.js')).toBe('scheduler');
  });

  it('separates three core from its addons', () => {
    expect(packageOf('/r/node_modules/three/build/three.module.js')).toBe('three');
    expect(packageOf('/r/node_modules/three/src/math/Matrix4.js')).toBe('three');
    expect(packageOf('/r/node_modules/three/examples/jsm/loaders/GLTFLoader.js')).toBe('three/examples');
  });

  it('names a workspace package by its folder', () => {
    expect(packageOf('/r/packages/ui/src/primitives/Button/Button.tsx')).toBe('@mish/ui');
    expect(packageOf('/r/packages/3d-viewer/src/index.ts')).toBe('@mish/3d-viewer');
    expect(packageOf('/r/packages/i18n/src/i18n.ts')).toBe('@mish/i18n');
  });

  it('tells @mish/content/schema (not shared, editor route only) from the shared @mish/content core', () => {
    expect(packageOf('/r/packages/content/dist/schema/index.js')).toBe('@mish/content/schema');
    expect(packageOf('/r/packages/content/dist/sanitize/svg.js')).toBe('@mish/content/schema');
    expect(packageOf('/r/packages/content/dist/sanitize/svg-limits.js')).toBe('@mish/content');
    expect(packageOf('/r/packages/content/dist/index.js')).toBe('@mish/content');
    expect(packageOf('/r/packages/content/dist/links.js')).toBe('@mish/content/links');
    expect(packageOf('/r/packages/content/dist/credit.js')).toBe('@mish/content/credit');
    expect(packageOf('/r/packages/content/dist/compare/chapter.js')).toBe('@mish/content/compare');
    expect(packageOf('/r/packages/content/dist/react/ContentView.js')).toBe('@mish/content');
  });

  it('tells the text catalogs of @mish/i18n (data chunks loaded per namespace) from its code', () => {
    expect(packageOf('/r/packages/i18n/locales/cs/shell.json')).toBe('@mish/i18n/locales');
  });

  it('returns undefined for app code and loaders', () => {
    expect(packageOf('/r/apps/shell/src/App.tsx')).toBeUndefined();
    expect(packageOf(undefined)).toBeUndefined();
  });
});

describe('uiEntryOf', () => {
  it('names the @mish/ui entry point of a module', () => {
    expect(uiEntryOf('/r/packages/ui/src/entries/text-field.ts')).toBe('text-field');
    expect(uiEntryOf('./packages/ui/src/entries/menu.ts + 12 modules')).toBe('menu');
    expect(uiEntryOf('/r/packages/ui/src/primitives/Menu/Menu.tsx')).toBeUndefined();
  });
});
