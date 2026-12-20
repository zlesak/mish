// @vitest-environment jsdom
// PV-14 (#296, MOD-034): the texture question's model in the quiz editor hands the viewer the model's orientation, so
// its view cube names the views anatomically; a model without one gives the viewer none.
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TextureScene from '../../src/editor/TextureScene';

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
vi.mock('@mish/auth', () => ({ getAccessToken: () => null }));

afterEach(() => {
  cleanup();
  viewer.last = null;
});

const model = { id: 'femur', name: 'Femur', model: { id: 'f1' }, otherTextures: [] };

describe('PV-14 the orientation of the quiz editor’s model', () => {
  it('a model with an orientation hands it to the viewer; one without gives none', () => {
    const scene = (orientation: { front: '+z'; up: '+y' } | null) => (
      <TextureScene model={{ ...model, orientation }} textureId="t1" areaColor="" onSelect={() => undefined} />
    );
    const { rerender } = render(scene({ front: '+z', up: '+y' }));
    expect(viewer.last?.['orientation']).toEqual({ front: '+z', up: '+y' });
    rerender(scene(null));
    expect(viewer.last).not.toBeNull();
    expect('orientation' in viewer.last!).toBe(false);
  });
});
