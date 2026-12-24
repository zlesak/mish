import { describe, expect, it, vi } from 'vitest';
import type { AnchorsRequest } from '../../src/scene/areaMessages';
import type { MaskRequest } from '../../src/scene/textureMask';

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
    await import('../../src/scene/textureMask.worker');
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

  it('#286 an anchors request is answered by one message with the anchors – no highlight', async () => {
    const posted: unknown[] = [];
    const transfers: unknown[][] = [];
    vi.spyOn(self, 'postMessage').mockImplementation(((message: unknown, transfer?: unknown[]) => {
      posted.push(message);
      transfers.push(transfer ?? []);
    }) as never);
    await import('../../src/scene/textureMask.worker');
    const handler = self.onmessage as (event: MessageEvent<AnchorsRequest>) => void;
    const size = 2;
    const red = new Uint8ClampedArray(size * size * 4);
    for (let i = 0; i < size * size; i++) red.set([255, 0, 0, 255], i * 4);
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    handler({
      data: {
        kind: 'anchors',
        meshes: [
          {
            name: 'deska',
            positions,
            index: null,
            uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
          },
        ],
        sampling: { flipY: true, wrapU: false, wrapV: false },
        areas: [{ key: 'k', color: { r: 255, g: 0, b: 0 } }],
        maskData: red.buffer,
        width: size,
        height: size,
      },
    } as MessageEvent<AnchorsRequest>);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ anchors: [{ key: 'k', normal: [0, 0, 1] }] });
    expect(posted[0]).not.toHaveProperty('mainData');
    // The mesh buffers go back to the main thread by transfer, not by copy.
    expect(transfers[0]).toContain(positions.buffer);
    // #453: the texture's area-index image comes with it, transferred too.
    const { areaIndex } = posted[0] as { areaIndex: { data: Uint8Array; keys: string[] } };
    expect(areaIndex.keys).toEqual(['k']);
    expect(transfers[0]).toContain(areaIndex.data.buffer);
  });
});
