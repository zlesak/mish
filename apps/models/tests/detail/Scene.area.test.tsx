// @vitest-environment jsdom
import { useImperativeHandle, type Ref } from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ModelViewerHandle } from '@mish/3d-viewer';
import Scene from '../../src/detail/Scene';

// #1001: a link to an area of a model opens the model on that area's texture, with the area chosen.
const seen = vi.hoisted(() => ({ texture: undefined as string | null | undefined, highlight: [] as unknown[][] }));
vi.mock('@mish/3d-viewer', async (original) => ({
  ...(await original<object>()),
  ModelViewer: ({ ref, activeTextureId }: { ref: Ref<ModelViewerHandle>; activeTextureId: string | null }) => {
    seen.texture = activeTextureId;
    useImperativeHandle(
      ref,
      () => ({ highlightArea: (...args: unknown[]) => seen.highlight.push(args) > 0 }) as unknown as ModelViewerHandle,
      [],
    );
    return null;
  },
}));
vi.mock('@mish/i18n', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../src/detail/useLearning', () => ({
  useModelLearning: () => ({ surface: {}, onTexture: () => undefined, onAreaSelect: () => undefined }),
}));

const model = {
  id: 'm1',
  model: { id: 'file' },
  otherTextures: [
    { id: 't1', textureFileId: 'f1', csvContent: '#ff0000;Caput' },
    { id: 't2', textureFileId: 'f2', csvContent: '#00ff00;Collum' },
  ],
};

describe('#1001 the model opened by a link to an area', () => {
  it('shows the texture of the area with the area chosen', () => {
    seen.highlight = [];
    render(<Scene model={model} areaName="Collum" />);
    expect(seen.texture).toBe('t2');
    expect(seen.highlight).toEqual([['m1', 't2', '#00ff00']]);
  });

  it('a name no area has: the model as without a link', () => {
    seen.highlight = [];
    render(<Scene model={model} areaName="Condylus" />);
    expect(seen.texture).toBeNull();
    expect(seen.highlight).toEqual([]);
  });
});
