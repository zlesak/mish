// @vitest-environment jsdom
// #617: a GLB that carries its texture inside has no main texture; its areas are still offered and highlighted.
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ViewerArea } from '../../src/react/areas';
import { ModelViewer, type ExploreViewerProps } from '../../src/react/ModelViewer';
import { EventManager } from '../../src/scene/EventManager';
import type * as SceneSetupModule from '../../src/scene/SceneSetup';
import { TextureManager } from '../../src/scene/TextureManager';
import { chooseArea, offeredAreaNames, rowText } from '../areas';
import { fixture } from '../glb';
import { renderWithI18n } from '../i18n';

vi.mock('../../src/scene/SceneSetup', async (importOriginal) => {
  const actual = await importOriginal<typeof SceneSetupModule>();
  return {
    SceneSetup: {
      ...actual.SceneSetup,
      createRenderer: (canvas: HTMLCanvasElement) => ({
        domElement: canvas,
        render: vi.fn(),
        setSize: vi.fn(),
        setPixelRatio: vi.fn(),
        setAnimationLoop: vi.fn(),
        getSize: vi.fn(),
        dispose: vi.fn(),
        forceContextLoss: vi.fn(),
      }),
    },
  };
});

const areas: ViewerArea[] = [
  { textureId: 'parts', color: '#ff0000', label: 'Hlavice' },
  { textureId: 'more', color: '#00ff00', label: 'Krček' },
];
const model = {
  id: 'own',
  url: '/api/models/own/files/glb',
  textures: [
    { id: 'parts', url: '/parts.png' },
    { id: 'more', url: '/more.png' },
  ],
};
const choices = [
  { id: null, label: 'Původní vzhled' },
  { id: 'parts', label: 'Části' },
];

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  const glb = fixture('sample_model.glb');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(glb.slice(0))),
  );
  // jsdom decodes no images: the texture inside the GLB arrives as an empty one.
  vi.spyOn(THREE.ImageLoader.prototype, 'load').mockImplementation((_url, onLoad) => {
    const image = document.createElement('img');
    setTimeout(() => onLoad?.(image), 0);
    return image;
  });
  vi.spyOn(TextureManager.prototype, 'loadTextureWithAuth').mockImplementation(async () => new THREE.Texture());
});
afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const viewer = (props: Partial<ExploreViewerProps> = {}) => (
  <ModelViewer
    models={[model]}
    activeModelId="own"
    activeTextureId={null}
    textures={choices}
    onTextureChange={() => undefined}
    areas={areas}
    detectWebGL2={() => true}
    {...props}
  />
);
const show = (props: Partial<ExploreViewerProps> = {}) => renderWithI18n(viewer(props));
const drawn = () => waitFor(() => expect(document.querySelector('[data-rendered-model="own"]')).not.toBeNull());

describe('a model with its texture inside the file', () => {
  it('in its original look every area is offered and highlighted on its areas texture', async () => {
    const applied = vi
      .spyOn(TextureManager.prototype, 'applyMaskToMainTexture')
      .mockImplementation(() => Promise.resolve(null));
    const user = userEvent.setup();
    await show();
    await drawn();
    expect(await offeredAreaNames(user)).toEqual(['Hlavice', 'Krček']);
    await chooseArea(user, 'Krček');
    await waitFor(() => expect(applied).toHaveBeenCalled());
    const [, textureId, color, , options] = applied.mock.calls.at(-1)!;
    expect([textureId, color, options?.base]).toEqual(['more', '#00ff00', 'shown']);
  });

  it('in its original look a click on the model may pick an area of any areas texture', async () => {
    const registered = vi.spyOn(EventManager.prototype, 'registerClickHandler');
    await show();
    await drawn();
    const getPickAreas = registered.mock.calls.at(-1)![2]!;
    expect(getPickAreas()).toEqual([
      { textureId: 'parts', color: '#ff0000' },
      { textureId: 'more', color: '#00ff00' },
    ]);
  });

  it('keeps the chosen area over a switch to its areas texture and back', async () => {
    const user = userEvent.setup();
    const onAreaSelect = vi.fn();
    const view = await show({ onAreaSelect });
    await drawn();
    await chooseArea(user, 'Krček');
    onAreaSelect.mockClear();
    for (const activeTextureId of ['more', null]) {
      view.update(viewer({ activeTextureId, onAreaSelect }));
      expect(screen.getByText('Vybraná oblast: Krček')).toBeTruthy();
    }
    expect(onAreaSelect).not.toHaveBeenCalled();
    view.update(viewer({ activeTextureId: 'parts', onAreaSelect }));
    expect(onAreaSelect).toHaveBeenLastCalledWith(null);
    expect(screen.queryByText('Vybraná oblast: Krček')).toBeNull();
  });

  it('announces an area with its texture only where two offered ones share the name (#677)', async () => {
    const same = areas.map((area, i) => ({ ...area, label: 'Hlavice', textureName: ['Kosti', 'Úpony'][i] }));
    const view = await show({ areas: same, highlightedArea: same[0] });
    await drawn();
    // #668: where every texture's areas are offered the row names the texture beside the area.
    expect(rowText()).toBe('Vybraná oblast: Hlavice Kosti');
    view.update(viewer({ areas: same, highlightedArea: same[0], activeTextureId: 'parts' }));
    expect(screen.getByText('Vybraná oblast: Hlavice')).toBeTruthy();
  });

  it('with an areas texture chosen only its areas are offered', async () => {
    const user = userEvent.setup();
    await show({ activeTextureId: 'parts' });
    await drawn();
    expect(await offeredAreaNames(user)).toEqual(['Hlavice']);
  });

  it('the areas texture cannot be shown over a main texture there is none of', async () => {
    await show();
    await drawn();
    expect(screen.queryByLabelText('Textura oblastí')).toBeNull();
    expect(document.querySelectorAll('select')).toHaveLength(1);
  });
});
