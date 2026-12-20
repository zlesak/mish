import type { Rspack } from '@rsbuild/core';
import { describe, expect, it } from 'vitest';
import { chunkInfo } from '../src/chunk-map.ts';

type M = Rspack.StatsModule;
const m = (name: string, extra: Partial<M> = {}): M => ({ name, nameForCondition: name, ...extra }) as M;

describe('chunkInfo', () => {
  it('reads packages from nested (concatenated) modules', () => {
    const app = m('./src/App.tsx + 2 modules', {
      modules: [m('./src/App.tsx'), m('../../node_modules/.pnpm/three@0.187.0/node_modules/three/build/three.core.js')],
    });
    expect(chunkInfo([app])).toEqual({ packages: ['three'], uiEntries: [] });
  });

  it('names @mish/ui entry points', () => {
    expect(chunkInfo([m('/r/packages/ui/src/entries/menu.ts')])).toEqual({
      packages: ['@mish/ui'],
      uiEntries: ['menu'],
    });
  });

  it('skips MF placeholders and CSS modules (their JS stub holds no package code)', () => {
    const modules = [
      m('provide shared module (default) react@19.3.1 = /r/node_modules/react/index.js'),
      m('consume shared module (default) react@19.3.1 (singleton)'),
      m('/r/packages/ui/src/global.css', { moduleType: 'css/mini-extract' }),
      m('/r/node_modules/.pnpm/css-loader/dist/cjs.js!/r/packages/ui/src/global.css'),
      m('./src/App.tsx'),
    ];
    expect(chunkInfo(modules)).toEqual({ packages: [], uiEntries: [] });
  });

  it('skips asset modules (a model file only adds a URL to the chunk)', () => {
    const asset = m('/r/packages/3d-viewer/fixtures/sample_model.glb', { moduleType: 'asset/resource' });
    expect(chunkInfo([asset, m('./src/sample.ts')])).toEqual({ packages: [], uiEntries: [] });
  });
});
