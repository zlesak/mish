import { describe, expect, it } from 'vitest';
import { handleAnchorsMessage, isAnchorsRequest, type AnchorsRequest } from '../../src/scene/areaMessages';
import type { FocusMesh } from '../../src/scene/worldMesh';
import { SAMPLING } from '../meshFixtures';

// The anchors request of the mask worker (#286).
describe('#286 area anchors', () => {
  const RED = { r: 255, g: 0, b: 0 };

  it('the worker handler answers with the anchors, or with the error text', () => {
    const size = 2;
    const data = new Uint8ClampedArray(size * size * 4);
    for (let i = 0; i < size * size; i++) data.set([255, 0, 0, 255], i * 4);
    const request: AnchorsRequest = {
      kind: 'anchors',
      meshes: [
        {
          name: 'deska',
          positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
          index: null,
          uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
        },
      ],
      sampling: SAMPLING,
      areas: [{ key: 'k', color: RED }],
      maskData: data.buffer,
      width: size,
      height: size,
    };
    expect(isAnchorsRequest(request)).toBe(true);
    expect(isAnchorsRequest({ mainData: 1 })).toBe(false);
    const answer = handleAnchorsMessage(request);
    expect(answer).toMatchObject({ anchors: [{ key: 'k', normal: [0, 0, 1] }] });
    const broken = handleAnchorsMessage({ ...request, meshes: [{ name: 'x' } as unknown as FocusMesh] });
    expect(broken).toHaveProperty('anchorsError');
  });
});
