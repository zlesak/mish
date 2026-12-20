// @vitest-environment jsdom
// PV-14 (#296, MOD-034): the chapter's scene hands the viewer the orientation of the model on screen, so its view cube
// names the views anatomically; a model without one gives the viewer none (the cube shows axes only).
import { cleanup, render } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SceneView from '../../src/reader/SceneView';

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

const models = [
  { id: 'femur', name: 'Femur', model: { id: 'f1' }, orientation: { front: '-x', up: '+z' } as const },
  { id: 'lebka', name: 'Lebka', model: { id: 'l1' }, orientation: null },
];

describe('PV-14 the orientation of the chapter scene', () => {
  it('the active model’s orientation goes to the viewer; a model without one gives none', () => {
    const scene = (activeModelId: string) => (
      <SceneView models={models} activeModelId={activeModelId} viewerRef={createRef()} onAreas={() => undefined} />
    );
    const { rerender } = render(scene('femur'));
    expect(viewer.last?.['orientation']).toEqual({ front: '-x', up: '+z' });
    rerender(scene('lebka'));
    expect(viewer.last).not.toBeNull();
    expect('orientation' in viewer.last!).toBe(false);
  });
});
