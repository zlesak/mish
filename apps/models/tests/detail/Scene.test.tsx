// @vitest-environment jsdom
// VUI: the detail's texture switch is the viewer's texture choice. The host names the textures and keeps which one is
// shown; the viewer draws the choice inside the scene (also in fullscreen).
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import type { ModelDetailInput } from '@mish/3d-viewer';
import { loadI18n } from '../render';
import Scene from '../../src/detail/Scene';

const viewer = vi.hoisted(() => ({ last: null as null | Record<string, unknown> }));
vi.mock('@mish/3d-viewer', async (original) => {
  const actual = await original<typeof import('@mish/3d-viewer')>();
  return {
    ...actual,
    ModelViewer: (props: Record<string, unknown>) => {
      viewer.last = props;
      return null;
    },
  };
});

// T2 (AN-7): a fake collector, so the hook runs without the shell's auth; it shows what the detail reports.
// One collector per page, as the real loader gives (a stable object).
const learning = vi.hoisted(() => {
  const pushed: unknown[] = [];
  const collector = {
    push: (e: unknown) => void pushed.push(e),
    beforeFlush: () => () => undefined,
    timer: () => ({ take: () => 2_000, stop: () => undefined }),
    stop: () => undefined,
  };
  return { pushed, collector };
});
vi.mock('@mish/learning', () => ({ useLearningCollector: () => learning.collector }));

let i18n: I18n;
beforeAll(async () => {
  i18n = await loadI18n();
});
afterEach(() => {
  cleanup();
  viewer.last = null;
  learning.pushed.length = 0;
});

const model = (otherTextures: ModelDetailInput['otherTextures']): ModelDetailInput => ({
  id: 'm1',
  name: 'Femur',
  model: { id: 'f1' },
  mainTexture: { textureFileId: 't0', name: 'Povrch' },
  otherTextures,
});

describe('VUI texture switch of the models detail', () => {
  it('hands the viewer the textures (main first, unnamed ones numbered) and follows its choice', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <Scene
          model={model([
            { id: 'x1', textureFileId: 't1', name: 'Části' },
            { id: 'x2', textureFileId: 't2' },
          ])}
        />
      </I18nextProvider>,
    );
    expect(viewer.last?.['textures']).toEqual([
      { id: null, label: 'Povrch' },
      { id: 'x1', label: 'Části' },
      { id: 'x2', label: 'Textura 2' },
    ]);
    expect(viewer.last?.['activeTextureId']).toBeNull();
    act(() => (viewer.last?.['onTextureChange'] as (id: string | null) => void)('x2'));
    expect(viewer.last?.['activeTextureId']).toBe('x2');
    act(() => (viewer.last?.['onTextureChange'] as (id: string | null) => void)(null));
    expect(viewer.last?.['activeTextureId']).toBeNull();
    // AN-7: each switch in the viewer's texture choice is one texture switch of the view; choosing the shown one again not.
    act(() => (viewer.last?.['onTextureChange'] as (id: string | null) => void)(null));
    cleanup();
    expect(learning.pushed).toEqual([
      { kind: 'model-view', modelId: 'm1', durationMs: 2_000, rot: 0, zoom: 0, tex: 2 },
    ]);
  });

  it("without a main texture the model's own look comes first", () => {
    render(
      <I18nextProvider i18n={i18n}>
        <Scene model={{ ...model([{ id: 'x1', textureFileId: 't1', name: 'Části' }]), mainTexture: null }} />
      </I18nextProvider>,
    );
    expect(viewer.last?.['textures']).toEqual([
      { id: null, label: 'Původní vzhled' },
      { id: 'x1', label: 'Části' },
    ]);
  });

  it('a model with only the main texture: one choice, so the viewer shows no texture choice', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <Scene model={model([])} />
      </I18nextProvider>,
    );
    expect(viewer.last?.['textures']).toEqual([{ id: null, label: 'Povrch' }]);
  });
});

describe('#286 area callouts (MOD-024)', () => {
  it('the models detail offers them to the viewer', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <Scene model={model([{ id: 'x1', textureFileId: 't1', name: 'Části' }])} />
      </I18nextProvider>,
    );
    expect(viewer.last?.['areaCallouts']).toBe(true);
  });

  it("the form's preview of local files (it passes its own file URLs) does not", () => {
    render(
      <I18nextProvider i18n={i18n}>
        <Scene
          model={model([{ id: 'x1', textureFileId: 't1', name: 'Části' }])}
          fileUrl={(_m, file) => `blob:${file}`}
        />
      </I18nextProvider>,
    );
    expect(viewer.last?.['areaCallouts']).toBe(false);
  });
});
