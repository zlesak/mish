import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { fixtureRgba } from '../areaIdFixture';
import { AreaIdPass, MAX_PASS_PIXELS, PASS_READ_TIMEOUT_MS, visibleAreas } from '../../src/scene/AreaIdPass';
import type { AreaIndexImage } from '../../src/scene/areaIndex';

// #453: the area-ID pass's plumbing around the GPU – which meshes it draws with which material, that everything is
// put back, that the image is read without a stall where three can, that nothing on the GPU is left behind – with a
// stand-in renderer that "draws" the fixture image (tests/areaIdFixture.ts). The drawing itself is checked in a real
// browser (the AreaCalloutsDotInside story and scripts/area-id-bench.mjs).

const index: AreaIndexImage = {
  data: new Uint8Array(4),
  width: 2,
  height: 2,
  channels: 1,
  keys: ['a', 'b', 'c', 'd', 'e'],
};
const sampling = { flipY: false, wrapU: true, wrapV: false };

function fakeRenderer(options: { async?: boolean } = {}) {
  const fixture = fixtureRgba();
  const previousTarget = new THREE.WebGLRenderTarget(1, 1);
  const state = { target: previousTarget as THREE.WebGLRenderTarget | null, clearAlpha: 1 };
  const seenMaterials: THREE.Material[] = [];
  const fill = (_t: unknown, _x: number, _y: number, w: number, h: number, into: Uint8Array) => {
    // The stand-in "draws" the fixture at whatever size: nearest pixel of it.
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const fx = Math.floor((x / w) * fixture.width);
        const fy = Math.floor((y / h) * fixture.height);
        into.set(
          fixture.rgba.subarray((fy * fixture.width + fx) * 4, (fy * fixture.width + fx) * 4 + 4),
          (y * w + x) * 4,
        );
      }
  };
  const renderer = {
    getRenderTarget: vi.fn(() => state.target),
    setRenderTarget: vi.fn((target: THREE.WebGLRenderTarget | null) => void (state.target = target)),
    getClearAlpha: vi.fn(() => state.clearAlpha),
    getClearColor: vi.fn((into: THREE.Color) => into.set(0x123456)),
    setClearColor: vi.fn((_c: THREE.ColorRepresentation, alpha: number) => void (state.clearAlpha = alpha)),
    clear: vi.fn(),
    render: vi.fn((root: THREE.Object3D) =>
      root.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) seenMaterials.push((o as THREE.Mesh).material as THREE.Material);
      }),
    ),
    readRenderTargetPixels: vi.fn(fill),
    ...(options.async
      ? {
          readRenderTargetPixelsAsync: vi.fn(
            async (t: unknown, x: number, y: number, w: number, h: number, into: Uint8Array) => {
              fill(t, x, y, w, h, into);
              return into;
            },
          ),
        }
      : {}),
  };
  return {
    renderer: renderer as unknown as THREE.WebGLRenderer & typeof renderer,
    state,
    previousTarget,
    seenMaterials,
  };
}

function model() {
  const own = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const withUv = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), own);
  const noUv = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  noUv.geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
  const root = new THREE.Group();
  root.add(withUv, noUv);
  return { root, withUv, noUv, own };
}

const camera = () => {
  const c = new THREE.PerspectiveCamera(50, 40 / 25, 1, 11);
  c.position.set(0, 0, 6);
  c.lookAt(0, 0, 0);
  return c;
};

describe('#453 AreaIdPass', () => {
  it('draws the model with its own materials swapped for the pass and put back, the renderer state restored', async () => {
    const { renderer, state, previousTarget, seenMaterials } = fakeRenderer();
    const { root, withUv, noUv, own } = model();
    const pass = new AreaIdPass(renderer);
    pass.setLayers([{ index, sampling }]);
    const result = await pass.run(camera(), root, { width: 40, height: 25 });
    expect(result).not.toBeNull();
    // Drawn with shader materials: the mesh's own side kept, the one without UVs as bare surface (NO_UV).
    const [first, second] = seenMaterials as THREE.ShaderMaterial[];
    expect(first).toBeInstanceOf(THREE.ShaderMaterial);
    expect(first!.side).toBe(THREE.DoubleSide);
    expect(first!.defines).not.toHaveProperty('NO_UV');
    expect(second!.defines).toHaveProperty('NO_UV');
    expect(first!.uniforms['flipY']!.value).toBe(false);
    // Everything put back.
    expect(withUv.material).toBe(own);
    expect(noUv.material).toBeInstanceOf(THREE.MeshBasicMaterial);
    expect(state.target).toBe(previousTarget);
    expect(state.clearAlpha).toBe(1);
    // The fixture came through: its areas, at the canvas's own size.
    expect([result!.width, result!.height]).toEqual([40, 25]);
    expect([...visibleAreas(result!, 0.5).keys()].sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('samples the area index as the material samples the texture: mirrored wrapping and the file’s transform', async () => {
    const { renderer, seenMaterials } = fakeRenderer();
    const pass = new AreaIdPass(renderer);
    const matrix = [0.5, 0, 0, 0, 0.5, 0, 0.25, 0.25, 1];
    pass.setLayers([{ index, sampling: { ...sampling, mirrorU: true, matrix } }]);
    await pass.run(camera(), model().root, { width: 40, height: 25 });
    const { uniforms } = seenMaterials[0] as THREE.ShaderMaterial;
    expect(uniforms['uvMatrix']!.value).toEqual(matrix);
    expect((uniforms['areaIndex']!.value as THREE.Texture).wrapS).toBe(THREE.MirroredRepeatWrapping);
  });

  it('reads the image back without a stall where three can (asynchronously)', async () => {
    const { renderer } = fakeRenderer({ async: true });
    const pass = new AreaIdPass(renderer);
    pass.setLayers([{ index, sampling }]);
    await pass.run(camera(), model().root, { width: 40, height: 25 });
    expect(renderer.readRenderTargetPixelsAsync).toHaveBeenCalledTimes(1);
    expect(renderer.readRenderTargetPixels).not.toHaveBeenCalled();
  });

  it('a large canvas is drawn scaled down; positions and radii come back in CSS pixels', async () => {
    const { renderer } = fakeRenderer();
    const pass = new AreaIdPass(renderer);
    pass.setLayers([{ index, sampling }]);
    const result = (await pass.run(camera(), model().root, { width: 1920, height: 1200 }))!;
    expect(result.width * result.height).toBeLessThanOrEqual(MAX_PASS_PIXELS);
    expect(result.cssWidth).toBe(1920);
    const c = visibleAreas(result).get('c')!;
    // C's middle row is row 18 of 25 in the fixture: the same place on the large canvas.
    expect(c.y / 1200).toBeCloseTo(18.5 / 25, 1);
    expect(c.radius).toBeGreaterThan(50);
  });

  it('one draw and one read per layer; an area in two layers keeps the first', async () => {
    const { renderer } = fakeRenderer();
    const pass = new AreaIdPass(renderer);
    pass.setLayers([
      { index, sampling },
      { index: { ...index, keys: ['x', 'y', 'c'] }, sampling },
    ]);
    const result = (await pass.run(camera(), model().root, { width: 40, height: 25 }))!;
    expect(renderer.render).toHaveBeenCalledTimes(2);
    expect(renderer.readRenderTargetPixels).toHaveBeenCalledTimes(2);
    const seen = visibleAreas(result, 1);
    expect(seen.has('x')).toBe(true);
    expect(seen.get('c')!.y).toBeCloseTo(18.5, 5);
  });

  it('leaves nothing on the GPU: textures replaced by new layers and everything on dispose are disposed', async () => {
    const { renderer } = fakeRenderer();
    const pass = new AreaIdPass(renderer);
    const textureDispose = vi.spyOn(THREE.DataTexture.prototype, 'dispose');
    const targetDispose = vi.spyOn(THREE.WebGLRenderTarget.prototype, 'dispose');
    const materialDispose = vi.spyOn(THREE.ShaderMaterial.prototype, 'dispose');
    pass.setLayers([{ index, sampling }]);
    pass.setLayers([{ index, sampling }]);
    expect(textureDispose).toHaveBeenCalledTimes(1);
    await pass.run(camera(), model().root, { width: 40, height: 25 });
    // A new size makes a new target and drops the old one.
    await pass.run(camera(), model().root, { width: 20, height: 25 });
    expect(targetDispose).toHaveBeenCalledTimes(1);
    pass.dispose();
    expect(textureDispose).toHaveBeenCalledTimes(2);
    expect(targetDispose).toHaveBeenCalledTimes(2);
    expect(materialDispose).toHaveBeenCalledTimes(2);
    // Disposed: no more passes.
    expect(await pass.run(camera(), model().root, { width: 40, height: 25 })).toBeNull();
    vi.restoreAllMocks();
  });

  it('without layers, a canvas of no size or a renderer that cannot read: no answer (the anchors decide)', async () => {
    const { renderer } = fakeRenderer();
    const pass = new AreaIdPass(renderer);
    expect(await pass.run(camera(), model().root, { width: 40, height: 25 })).toBeNull();
    pass.setLayers([{ index, sampling }]);
    expect(await pass.run(camera(), model().root, { width: 0, height: 25 })).toBeNull();
    const blind = new AreaIdPass({ ...renderer, readRenderTargetPixels: undefined } as unknown as THREE.WebGLRenderer);
    blind.setLayers([{ index, sampling }]);
    expect(await blind.run(camera(), model().root, { width: 40, height: 25 })).toBeNull();
  });

  it('a failing read is reported once and answers nothing', async () => {
    const { renderer } = fakeRenderer();
    renderer.readRenderTargetPixels.mockImplementation(() => {
      throw new Error('context lost');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const pass = new AreaIdPass(renderer);
    pass.setLayers([{ index, sampling }]);
    expect(await pass.run(camera(), model().root, { width: 40, height: 25 })).toBeNull();
    expect(await pass.run(camera(), model().root, { width: 40, height: 25 })).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  /** The area-index texture the pass drew with (the uniform of the material it put on the meshes). */
  const drawnTexture = (seen: THREE.Material[]) =>
    (seen[0] as THREE.ShaderMaterial).uniforms['areaIndex']!.value as THREE.DataTexture;

  it("a render that throws still puts the model's materials and the renderer state back", async () => {
    const { renderer, state, previousTarget } = fakeRenderer();
    renderer.render.mockImplementation(() => {
      throw new Error('shader compile failed');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { root, withUv, own } = model();
    const pass = new AreaIdPass(renderer);
    pass.setLayers([{ index, sampling }]);
    expect(await pass.run(camera(), root, { width: 40, height: 25 })).toBeNull();
    expect(withUv.material).toBe(own);
    expect(state.target).toBe(previousTarget);
    expect(state.clearAlpha).toBe(1);
    warn.mockRestore();
  });

  it('a read that never answers gives no result after PASS_READ_TIMEOUT_MS', async () => {
    vi.useFakeTimers();
    const { renderer } = fakeRenderer({ async: true });
    renderer.readRenderTargetPixelsAsync.mockImplementation(() => new Promise<Uint8Array>(() => undefined));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const pass = new AreaIdPass(renderer);
    pass.setLayers([{ index, sampling }]);
    let answer: unknown = 'pending';
    void pass.run(camera(), model().root, { width: 40, height: 25 }).then((r) => (answer = r));
    await vi.advanceTimersByTimeAsync(PASS_READ_TIMEOUT_MS - 1);
    expect(answer).toBe('pending');
    await vi.advanceTimersByTimeAsync(2);
    expect(answer).toBeNull();
    warn.mockRestore();
    vi.useRealTimers();
  });

  it('disposed while the read is on its way: no result', async () => {
    const { renderer } = fakeRenderer({ async: true });
    let finish: () => void = () => undefined;
    renderer.readRenderTargetPixelsAsync.mockImplementation(
      (_t: unknown, _x: number, _y: number, _w: number, _h: number, into: Uint8Array) =>
        new Promise<Uint8Array>((resolve) => (finish = () => resolve(into))),
    );
    const pass = new AreaIdPass(renderer);
    pass.setLayers([{ index, sampling }]);
    const answer = pass.run(camera(), model().root, { width: 40, height: 25 });
    await Promise.resolve();
    pass.dispose();
    finish();
    expect(await answer).toBeNull();
  });

  it('an index of 255+ areas (2 bytes a texel) is uploaded as RG, one of fewer as R', async () => {
    for (const [channels, format] of [
      [1, THREE.RedFormat],
      [2, THREE.RGFormat],
    ] as const) {
      const { renderer, seenMaterials } = fakeRenderer();
      const pass = new AreaIdPass(renderer);
      pass.setLayers([{ index: { ...index, channels, data: new Uint8Array(4 * channels) }, sampling }]);
      await pass.run(camera(), model().root, { width: 40, height: 25 });
      expect(drawnTexture(seenMaterials).format).toBe(format);
    }
  });

  it("an index larger than the GPU's largest texture is scaled down to it (else it would read as no area at all)", async () => {
    const { renderer, seenMaterials } = fakeRenderer();
    Object.assign(renderer, { capabilities: { maxTextureSize: 4 } });
    const big: AreaIndexImage = { data: new Uint8Array(16 * 8), width: 16, height: 8, channels: 1, keys: ['a', 'b'] };
    // Left half area 1, right half area 2.
    for (let y = 0; y < 8; y++) for (let x = 0; x < 16; x++) big.data[y * 16 + x] = x < 8 ? 1 : 2;
    const pass = new AreaIdPass(renderer);
    pass.setLayers([{ index: big, sampling }]);
    await pass.run(camera(), model().root, { width: 40, height: 25 });
    const texture = drawnTexture(seenMaterials);
    expect([texture.image.width, texture.image.height]).toEqual([4, 2]);
    expect([...(texture.image.data as Uint8Array)]).toEqual([1, 1, 2, 2, 1, 1, 2, 2]);
  });
});
