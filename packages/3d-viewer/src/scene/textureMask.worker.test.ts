import { describe, expect, it, vi } from 'vitest';
import type { MaskRequest } from './textureMask';

// #268: the worker answers the highlight first and then, when asked, the camera focus of the area – two messages, so
// the highlight is never held back by the focus. The worker module binds `self.onmessage`; in jsdom `self` is the
// window, so its `postMessage` is replaced for the test.

function request(focus: boolean): MaskRequest {
  const size = 2;
  const red = Uint8ClampedArray.from({ length: size * size * 4 }, (_v, i) => [255, 0, 0, 255][i % 4]!);
  return {
    mainData: new Uint8ClampedArray(size * size * 4).fill(100).buffer,
    maskData: red.buffer,
    maskColorRgb: { r: 255, g: 0, b: 0 },
    width: size,
    height: size,
    focus: focus
      ? {
          meshes: [
            {
              name: 'deska',
              positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
              index: null,
              uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
            },
          ],
          sampling: { flipY: true, wrapU: false, wrapV: false },
          view: { fovY: Math.PI / 4, aspect: 1, minDistance: 0.01, maxDistance: 100 },
        }
      : null,
  };
}

describe('#268 mask worker messages', () => {
  it('posts the highlight, then the focus; only the highlight when no focus is asked for', async () => {
    const posted: unknown[] = [];
    vi.spyOn(self, 'postMessage').mockImplementation(((message: unknown) => void posted.push(message)) as never);
    await import('./textureMask.worker');
    const handler = self.onmessage as (event: MessageEvent<MaskRequest>) => void;

    handler({ data: request(true) } as MessageEvent<MaskRequest>);
    expect(posted).toHaveLength(2);
    expect(posted[0]).toHaveProperty('mainData');
    expect(posted[1]).toMatchObject({ focus: { normal: [0, 0, 1], occluded: false } });

    posted.length = 0;
    handler({ data: request(false) } as MessageEvent<MaskRequest>);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toHaveProperty('mainData');
  });
});
