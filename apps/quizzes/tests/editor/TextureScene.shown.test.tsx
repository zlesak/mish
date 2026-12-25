// @vitest-environment jsdom
// The author sees the texture the student answers on: the question's, from the first frame, with the selection on it.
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

const model = {
  id: 'femur',
  model: { id: 'f1' },
  mainTexture: { id: 'main', textureFileId: 'tf-main' },
  otherTextures: [
    { id: 't1', textureFileId: 'tf1', csvContent: '#FF0000;Head\n#00ff00;Neck\n' },
    { id: 't2', textureFileId: 'tf2', csvContent: '#0000ff;Shaft\n' },
  ],
};
const url = (file: string) => `/api/models/femur/files/${file}`;

describe('the scene of a texture question in the editor', () => {
  it('shows only the question’s texture, with the highlight on it and no list of its own', () => {
    render(<TextureScene model={model} textureId="t1" areaColor="#ff0000" onSelect={() => undefined} />);
    expect(viewer.last).toMatchObject({
      activeTextureId: 't1',
      highlightOn: 'shown',
      areaList: 'hidden',
      highlightedArea: { textureId: 't1', label: 'Head' },
      models: [{ mainTextureUrl: url('tf1'), textures: [{ id: 't1', url: url('tf1') }] }],
      areas: [{ label: 'Head' }, { label: 'Neck' }],
    });
    expect(viewer.last).not.toHaveProperty('textures');
  });

  it('says only a clicked area: what the scene drops by itself clears nothing', () => {
    const onSelect = vi.fn();
    render(<TextureScene model={model} textureId="t1" areaColor="" onSelect={onSelect} />);
    const select = viewer.last!['onAreaSelect'] as (area: unknown) => void;
    select(null);
    expect(onSelect).not.toHaveBeenCalled();
    select({ textureId: 't1', color: '#00ff00' });
    expect(onSelect).toHaveBeenCalledWith('#00ff00');
  });
});
