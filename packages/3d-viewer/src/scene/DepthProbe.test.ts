import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { DepthProbe, READ_TIMEOUT_MS, hiddenInDepthImage, linearDistance, unpackDepth } from './DepthProbe';

// #286: the CPU half of the depth test of the callouts – reading the packed depth of the GPU image and judging points.
// (The draw itself needs WebGL: it is checked in the real browser, see the Storybook stories and the e2e specs.)

const NEAR = 0.1;
const FAR = 100;

/** `packDepthToRGBA` of three.js (packing.glsl.js), in JS: the bytes of a window depth 0…1. */
function pack(depth: number): [number, number, number, number] {
  const upscale = 256 / 255;
  let rest = Math.floor(depth * 16777216);
  const af = depth * 16777216 - rest;
  const bf = (rest / 256) % 1;
  rest = Math.floor(rest / 256);
  const gf = (rest / 256) % 1;
  rest = Math.floor(rest / 256);
  return [rest / 255, gf * upscale, bf * upscale, af].map((x) => Math.round(x * 255)) as [
    number,
    number,
    number,
    number,
  ];
}
const windowDepth = (distance: number) => (FAR - (NEAR * FAR) / distance) / (FAR - NEAR);

function image(width: number, height: number, distanceAt: (x: number, y: number) => number) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const d = distanceAt(x, y);
      data.set(Number.isFinite(d) ? pack(windowDepth(d)) : [255, 255, 255, 255], (y * width + x) * 4);
    }
  return data;
}

describe('#286 depth test of the callouts', () => {
  it('matches the packing of the installed three.js (a changed shader chunk must fail here, not hide every callout)', () => {
    const chunk = THREE.ShaderChunk['packing'];
    expect(chunk).toContain('const vec4 PackFactors = vec4( 1.0, 256.0, 256.0 * 256.0, 256.0 * 256.0 * 256.0 );');
    expect(chunk).toContain(
      'const vec4 UnpackFactors4 = vec4( UnpackDownscale / PackFactors.rgb, 1.0 / PackFactors.a );',
    );
    expect(chunk).toContain('return vec4( vuf * Inv255, gf * PackUpscale, bf * PackUpscale, af );');
  });

  it('unpacks what three.js packs: the distance comes back within a thousandth', () => {
    for (const distance of [0.5, 2, 5, 40]) {
      const bytes = pack(windowDepth(distance));
      const back = linearDistance(unpackDepth(...bytes), NEAR, FAR);
      expect(Math.abs(back - distance) / distance).toBeLessThan(1e-3);
    }
  });

  it('a point behind a nearer surface is hidden, one on its own surface or in the open is not', () => {
    const size = 16;
    // The model's front is 4 away everywhere on the left half; a nearer part (2 away) covers the right half.
    const picture = image(size, size, (x) => (x < 8 ? 4 : 2));
    const camera = { near: NEAR, far: FAR };
    const [onSurface, behind, inFront, outside] = hiddenInDepthImage(
      picture,
      size,
      size,
      [
        { x: -0.5, y: 0, distance: 4.01 }, // left half: its own surface
        { x: 0.5, y: 0, distance: 4 }, // right half: a surface 2 away hides it
        { x: 0.5, y: 0, distance: 2.0 },
        { x: -0.5, y: 0, distance: 3 },
      ],
      camera,
      0.1,
    );
    expect([onSurface, behind, inFront, outside]).toEqual([false, true, false, false]);
  });

  it('background around a point (a silhouette edge) never hides it, however near the rest of the neighbourhood is', () => {
    const size = 16;
    const picture = image(size, size, (x) => (x < 8 ? 2 : Infinity));
    const [edge] = hiddenInDepthImage(
      picture,
      size,
      size,
      [{ x: 0, y: 0, distance: 5 }],
      { near: NEAR, far: FAR },
      0.1,
    );
    expect(edge).toBe(false);
  });

  describe('a failing read', () => {
    /** A renderer stand-in whose asynchronous read fails the way it does after the context was lost. */
    function failing(read = vi.fn(() => Promise.reject(new Error('context lost')))) {
      const renderer = {
        domElement: { clientWidth: 400, clientHeight: 300 },
        getRenderTarget: () => null,
        getClearAlpha: () => 1,
        getClearColor: (target: THREE.Color) => target,
        setRenderTarget: vi.fn(),
        setClearColor: vi.fn(),
        clear: vi.fn(),
        render: vi.fn(),
        readRenderTargetPixels: vi.fn(),
        readRenderTargetPixelsAsync: read,
      } as unknown as THREE.WebGLRenderer;
      const probe = new DepthProbe(renderer, new THREE.Scene());
      const camera = new THREE.PerspectiveCamera(45, 4 / 3, 0.1, 100);
      camera.position.set(0, 0, 5);
      camera.lookAt(0, 0, 0);
      return { probe, camera, points: [new THREE.Vector3(0, 0, 0)] };
    }

    it('is a warning once, and nothing is hidden (a genuine failure stays visible)', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { probe, camera, points } = failing();
      expect(await probe.hiddenAsync(camera, points, 1)).toEqual([false]);
      expect(await probe.hiddenAsync(camera, points, 1)).toEqual([false]);
      expect(warn).toHaveBeenCalledTimes(1);
      warn.mockRestore();
    });

    it('a read that never answers (a fence that never signals) times out: nothing is hidden, one warning', async () => {
      vi.useFakeTimers();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        const { probe, camera, points } = failing(vi.fn(() => new Promise<never>(() => undefined)));
        const answer = probe.hiddenAsync(camera, points, 1);
        await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS + 1);
        expect(await answer).toEqual([false]);
        expect(warn).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
        warn.mockRestore();
      }
    });

    it('is silent once the probe was disposed (the scene forces the context loss when it is torn down)', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { probe, camera, points } = failing();
      const pending = probe.hiddenAsync(camera, points, 1);
      probe.dispose();
      expect(await pending).toEqual([false]);
      expect(await probe.hiddenAsync(camera, points, 1)).toEqual([false]);
      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
    });
  });
});
