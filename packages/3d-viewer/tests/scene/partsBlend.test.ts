import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { Model } from '../../src/scene/Model';
import { createPartsBlend, PARTS_BLEND_MAP, PARTS_TIMEOUT_MS, partsBlendState } from '../../src/scene/partsBlend';
import { MASK_TIMEOUT_MS } from '../../src/scene/TextureManager';
import { fakePartsWorker, partsTexture, settle } from '../partsWorker';

// #455: the areas texture over the main texture. jsdom has no WebGL: this checks the materials (which map, which
// uniforms, when a texture is freed), the coverage texture the worker builds and the shader text; the picture on a real
// GPU, magnified and minified, is the stories `PartsTextureOverMain*` (test-runner, tag `parts-over-main`).

const RED = [210, 45, 64] as const;
const WHITE = [255, 255, 255] as const;

/** The areas of the CSVs: both areas textures are red areas on white. */
const CSV: Record<string, string[]> = { parts: ['#d22d40'], 'parts-2': ['#d22d40'] };
const areasOf = (csv: Record<string, string[]>) =>
  Object.entries(csv).flatMap(([textureId, colors]) => colors.map((color) => ({ textureId, color })));

function setup(
  options: {
    fail?: boolean | 'silent' | string;
    renderer?: THREE.WebGLRenderer;
    palette?: Record<string, string[]>;
  } = {},
) {
  const model = new Model('m1', '/m1.glb');
  const root = new THREE.Group();
  const materials = [new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial()];
  for (const material of materials) root.add(new THREE.Mesh(new THREE.BufferGeometry(), material));
  model.modelLoader = root;
  const main = new THREE.Texture();
  model.setMainTexture('/main.png', main);
  model.addOtherTexture('parts', partsTexture([RED, WHITE, RED, WHITE]));
  const parts = model.getOtherTexture('parts')!.texture;
  const worker = fakePartsWorker(options.fail);
  const state = {
    model: model as Model | null,
    over: true,
    partsId: 'parts' as string | null,
    renderer: options.renderer ?? null,
  };
  const fallback = vi.fn();
  const unavailable = vi.fn();
  const render = vi.fn();
  const blend = createPartsBlend({
    state: () => ({ model: state.model, over: state.over, partsId: state.partsId }),
    startWorker: worker.start,
    areas: () => areasOf(options.palette ?? CSV),
    renderer: () => state.renderer,
    render,
    fallback,
    unavailable,
  });
  const maps = () => materials.map((m) => m.map);
  const states = () => materials.map((m) => partsBlendState(m));
  return { model, materials, main, parts, worker, state, fallback, unavailable, render, blend, maps, states };
}

describe('createPartsBlend', () => {
  it('over the main texture: the areas texture shows as it is until its coverage is keyed once, then the coverage blends over the main texture', async () => {
    const t = setup();
    t.model.applyTexture(t.parts);
    t.blend.sync();
    expect(t.maps()).toEqual([t.parts, t.parts]);
    expect(t.states()).toEqual([null, null]);
    await settle();

    const cover = t.materials[0]!.map as THREE.DataTexture;
    expect(cover).toBeInstanceOf(THREE.DataTexture);
    expect(t.maps()).toEqual([cover, cover]);
    // rgb × coverage, alpha = coverage: red stays red, white is nothing
    // Each 8-texel block, first row: red stays red (also on its edge), white is nothing.
    const row = [...(cover.image.data as Uint8Array).slice(0, 4 * 32)];
    const block = (colour: readonly number[]) => Array.from({ length: 8 }, () => colour).flat();
    expect(row).toEqual([
      ...block([...RED, 255]),
      ...block([0, 0, 0, 0]),
      ...block([...RED, 255]),
      ...block([0, 0, 0, 0]),
    ]);
    expect(cover.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(cover.generateMipmaps).toBe(true);
    expect(cover.minFilter).toBe(THREE.LinearMipmapLinearFilter);
    expect(t.states()).toEqual([
      { blend: true, main: t.main },
      { blend: true, main: t.main },
    ]);
    expect(t.render).toHaveBeenCalled();
    expect(t.worker.requests).toHaveLength(1);
  });

  it('the areas texture is not uploaded while its coverage is drawn; its image stays (picking, highlights)', async () => {
    const t = setup();
    const dispose = vi.spyOn(t.parts, 'dispose');
    t.model.applyTexture(t.parts);
    t.blend.sync();
    await settle();
    expect(dispose).toHaveBeenCalled();
    expect((t.parts.image as { data: Uint8ClampedArray }).data[0]).toBe(RED[0]);
  });

  it('a highlight or the main texture shown meanwhile (through Model, which frees the replaced map) is never blended; back to the areas texture the same coverage is drawn again from its bytes, keyed once', async () => {
    const t = setup();
    t.model.applyTexture(t.parts);
    t.blend.sync();
    await settle();
    const cover = t.materials[0]!.map as THREE.DataTexture;
    const freed = vi.fn();
    cover.addEventListener('dispose', freed);
    // A highlight (the scene keeps the areas texture chosen).
    t.model.applyTexture(new THREE.CanvasTexture(document.createElement('canvas')));
    t.blend.sync();
    expect(t.states().every((s) => s && !s.blend)).toBe(true);
    expect(freed).toHaveBeenCalled(); // Model freed its GPU copy (once per material)
    t.model.applyTexture(t.parts);
    t.blend.sync();
    expect(t.maps()).toEqual([cover, cover]);
    expect(t.states().every((s) => s?.blend)).toBe(true);
    // The main texture (no areas texture chosen).
    t.state.partsId = null;
    t.model.applyTexture(t.main);
    t.blend.sync();
    expect(t.maps()).toEqual([t.main, t.main]);
    expect(t.states().every((s) => s && !s.blend && s.main === null)).toBe(true);
    t.state.partsId = 'parts';
    t.model.applyTexture(t.parts);
    t.blend.sync();
    expect(t.maps()).toEqual([cover, cover]);
    // Uploaded again from its bytes on the next frame; never keyed again.
    expect(cover.image.data).toHaveLength(32 * 8 * 4);
    expect(cover.version).toBeGreaterThan(0);
    await settle();
    expect(t.worker.requests).toHaveLength(1);
  });

  it('R1 (review): a highlight in over-main frees the coverage; cleared, the coverage drawn has its bytes', async () => {
    const t = setup();
    t.model.applyTexture(t.parts);
    t.blend.sync();
    await settle();
    const cover = t.materials[0]!.map as THREE.DataTexture;
    const disposed = vi.fn();
    cover.addEventListener('dispose', disposed);
    cover.onUpdate?.(cover); // three: uploaded
    t.model.applyTexture(new THREE.CanvasTexture(document.createElement('canvas'))); // highlight
    t.blend.sync();
    t.model.applyTexture(t.parts); // highlight cleared
    t.blend.sync();
    await settle();
    expect(disposed).toHaveBeenCalled();
    const now = t.materials[0]!.map as THREE.DataTexture;
    expect(now === cover && now.image.data === null).toBe(false);
    expect(now.image.data).toHaveLength(32 * 8 * 4);
  });

  it('R2 (review): over → as it is → over while keying: only the current keying counts, the stale one is ignored', async () => {
    const t = setup();
    t.model.applyTexture(t.parts);
    t.blend.sync();
    t.state.over = false;
    t.blend.sync(true);
    t.state.over = true;
    t.blend.sync();
    await settle();
    await settle();
    expect(t.states().every((s) => s?.blend)).toBe(true);
    expect(t.worker.requests).toHaveLength(2);
    // The stale answer made no texture: the map is the one coverage the blend holds.
    const cover = t.materials[0]!.map!;
    expect(t.materials[1]!.map).toBe(cover);
    t.state.over = false;
    const freed = vi.spyOn(cover, 'dispose');
    t.blend.sync(true);
    expect(freed).toHaveBeenCalled();
  });

  it('a lost WebGL context: three uploads every texture again from its image – the coverage keeps its bytes for that', async () => {
    const t = setup();
    t.model.applyTexture(t.parts);
    t.blend.sync();
    await settle();
    const cover = t.materials[0]!.map as THREE.DataTexture;
    cover.onUpdate?.(cover);
    // What a restored context does: every texture's GPU state is new and is filled from `image`.
    cover.dispose();
    cover.needsUpdate = true;
    expect(cover.image.data).toHaveLength(32 * 8 * 4);
    expect([...(cover.image.data as Uint8Array).slice(0, 4)]).toEqual([...RED, 255]);
    t.blend.sync();
    expect(t.maps()).toEqual([cover, cover]);
    expect(t.worker.requests).toHaveLength(1);
  });

  it('a keying that does not answer times out (as long as a highlight may take) and goes back to as it is', async () => {
    expect(PARTS_TIMEOUT_MS).toBe(MASK_TIMEOUT_MS);
    vi.useFakeTimers();
    const t = setup({ fail: 'silent' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    t.model.applyTexture(t.parts);
    t.blend.sync();
    await vi.advanceTimersByTimeAsync(PARTS_TIMEOUT_MS - 1);
    expect(t.fallback).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(t.fallback).toHaveBeenCalledTimes(1);
    expect(t.worker.terminated).toHaveLength(1);
    expect(t.maps()).toEqual([t.parts, t.parts]);
    warn.mockRestore();
  });

  it('a removed model: its coverage is dropped at once (the scene syncs after a removal)', async () => {
    const t = setup();
    t.model.applyTexture(t.parts);
    t.blend.sync();
    await settle();
    const freed = vi.spyOn(t.materials[0]!.map!, 'dispose');
    t.state.model = null;
    t.blend.sync();
    expect(freed).toHaveBeenCalled();
    // Another model on screen: the same.
    const t2 = setup();
    t2.model.applyTexture(t2.parts);
    t2.blend.sync();
    await settle();
    const freed2 = vi.spyOn(t2.materials[0]!.map!, 'dispose');
    t2.state.model = new Model('m2', '/m2.glb');
    t2.blend.sync();
    expect(freed2).toHaveBeenCalled();
  });

  it('another model on screen with its main texture (no areas texture chosen): the old model’s coverage is dropped, bytes too', async () => {
    const t = setup();
    t.model.applyTexture(t.parts);
    t.blend.sync();
    await settle();
    const cover = t.materials[0]!.map as THREE.DataTexture;
    const freed = vi.spyOn(cover, 'dispose');
    t.state.model = new Model('m2', '/m2.glb');
    t.state.partsId = null;
    t.blend.sync();
    expect(freed).toHaveBeenCalled();
    // The hidden model's material still holds the object, but not its 4 B a texel.
    expect(t.materials[0]!.map).toBe(cover);
    expect(cover.image.data).toBeNull();
  });

  it('dispose (the scene ends): every coverage is dropped, bytes too, and a late keying makes none', async () => {
    const t = setup();
    t.model.applyTexture(t.parts);
    t.blend.sync();
    await settle();
    const cover = t.materials[0]!.map as THREE.DataTexture;
    const freed = vi.spyOn(cover, 'dispose');
    t.blend.dispose();
    expect(freed).toHaveBeenCalled();
    expect(cover.image.data).toBeNull();
  });

  it('only the chosen areas texture keeps its coverage: another one chosen, the first is dropped (and keyed again on return)', async () => {
    const t = setup();
    t.model.addOtherTexture('parts-2', partsTexture([WHITE, RED]));
    t.model.applyTexture(t.parts);
    t.blend.sync();
    await settle();
    const cover = t.materials[0]!.map!;
    const freeCover = vi.spyOn(cover, 'dispose');
    t.state.partsId = 'parts-2';
    t.model.applyTexture(t.model.getOtherTexture('parts-2')!.texture);
    t.blend.sync();
    expect(freeCover).toHaveBeenCalled();
    await settle();
    expect(t.materials[0]!.map).not.toBe(cover);
    expect(t.states()[0]?.blend).toBe(true);
    t.state.partsId = 'parts';
    t.model.applyTexture(t.parts);
    t.blend.sync();
    await settle();
    expect(t.worker.requests).toHaveLength(3);
  });

  it('back to as it is: the areas texture is the map again, the coverage freed and the main texture freed unless shown; no recompile', async () => {
    const t = setup();
    t.model.applyTexture(t.parts);
    t.blend.sync();
    await settle();
    const cover = t.materials[0]!.map!;
    const freeCover = vi.spyOn(cover, 'dispose');
    const freeMain = vi.spyOn(t.main, 'dispose');
    const versions = t.materials.map((m) => m.version);
    t.state.over = false;
    t.blend.sync(true);
    expect(t.maps()).toEqual([t.parts, t.parts]);
    expect(t.states()).toEqual([
      { blend: false, main: null },
      { blend: false, main: null },
    ]);
    expect(freeCover).toHaveBeenCalled();
    expect(freeMain).toHaveBeenCalledTimes(1);
    // A changed map or uniform needs no new program.
    expect(t.materials.map((m) => m.version)).toEqual(versions);

    t.model.applyTexture(t.main);
    t.blend.sync(true);
    expect(freeMain).toHaveBeenCalledTimes(1);
  });

  it('without a main texture nothing is keyed or patched', async () => {
    const t = setup();
    t.model.clearMainTexture();
    t.model.applyTexture(t.parts);
    t.blend.sync();
    await settle();
    expect(t.worker.requests).toHaveLength(0);
    expect(t.states()).toEqual([null, null]);
  });

  it('a failed keying goes back to as it is (fallback) and shows the areas texture as it is', async () => {
    const t = setup({ fail: true });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    t.model.applyTexture(t.parts);
    t.blend.sync();
    await settle();
    expect(t.fallback).toHaveBeenCalledTimes(1);
    expect(t.maps()).toEqual([t.parts, t.parts]);
    warn.mockRestore();
  });

  it('the worker gets the area colours of the chosen areas texture’s CSV (not another texture’s)', async () => {
    const t = setup({ palette: { parts: ['#d22d40', '#2d6fd2'], other: ['#0000fe'] } });
    t.model.applyTexture(t.parts);
    t.blend.sync();
    await settle();
    expect(t.worker.requests[0]?.palette).toEqual(['#d22d40', '#2d6fd2']);
  });

  it('an areas texture without area colours (no CSV) is not keyed: it alone stays as it is, another one is still blended', async () => {
    const t = setup({ palette: { 'parts-2': ['#d22d40'] } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    t.model.applyTexture(t.parts);
    t.blend.sync();
    await settle();
    expect(t.worker.requests).toHaveLength(0);
    expect(t.unavailable).toHaveBeenCalledExactlyOnceWith('m1', 'parts', []);
    expect(t.fallback).not.toHaveBeenCalled();
    expect(t.maps()).toEqual([t.parts, t.parts]);
    // Not tried again while it is shown.
    t.blend.sync();
    await settle();
    expect(t.unavailable).toHaveBeenCalledTimes(1);
    // The mode stays: an areas texture with a CSV is blended.
    t.model.addOtherTexture('parts-2', partsTexture([RED, WHITE, RED, WHITE]));
    const other = t.model.getOtherTexture('parts-2')!.texture;
    t.state.partsId = 'parts-2';
    t.model.applyTexture(other);
    t.blend.sync();
    await settle();
    expect(t.worker.requests).toHaveLength(1);
    expect(t.states()[0]?.blend).toBe(true);
    warn.mockRestore();
  });

  it('a CSV that does not describe the texture (the worker says so for the bitmap): it stays as it is, the bytes are not sent again', async () => {
    const t = setup({ fail: 'palette-mismatch' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    // A decoded image (no bytes of its own): it goes to the worker as a bitmap.
    t.parts.image = { width: 8, height: 8 };
    vi.stubGlobal('createImageBitmap', async () => ({ close() {} }));
    // (Bytes could be read here too.)
    const context = { drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(8 * 8 * 4) }) };
    const canvas = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(context as unknown as CanvasRenderingContext2D);
    try {
      t.model.applyTexture(t.parts);
      t.blend.sync();
      await settle();
      await settle();
      expect(t.worker.requests).toHaveLength(1);
      expect(t.worker.requests[0]?.bitmap).toBeDefined();
      expect(t.unavailable).toHaveBeenCalledExactlyOnceWith('m1', 'parts', ['#d22d40']);
      expect(t.fallback).not.toHaveBeenCalled();
      expect(t.maps()).toEqual([t.parts, t.parts]);
      // Not keyed again while it is shown.
      t.blend.sync();
      await settle();
      expect(t.worker.requests).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
      canvas.mockRestore();
      warn.mockRestore();
    }
  });

  it('a mismatch answer that arrives after another areas texture was chosen is not reported', async () => {
    const t = setup({ fail: 'palette-mismatch', palette: { parts: ['#d22d40'], 'parts-2': ['#2d6fd2'] } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    t.model.applyTexture(t.parts);
    t.blend.sync();
    t.model.addOtherTexture('parts-2', partsTexture([RED, WHITE, RED, WHITE]));
    t.state.partsId = 'parts-2';
    t.model.applyTexture(t.model.getOtherTexture('parts-2')!.texture);
    t.blend.sync();
    await settle();
    await settle();
    expect(t.unavailable).toHaveBeenCalledExactlyOnceWith('m1', 'parts-2', ['#2d6fd2']);
    warn.mockRestore();
  });

  it('another CSV for the same areas texture (a form preview): keyed again with its colours, and blended', async () => {
    const palette: Record<string, string[]> = { parts: ['#0000fe'] };
    const t = setup({ palette });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    t.model.applyTexture(t.parts);
    t.blend.sync();
    await settle();
    expect(t.unavailable).toHaveBeenCalledExactlyOnceWith('m1', 'parts', ['#0000fe']);
    // The same CSV: not keyed again.
    t.blend.sync();
    await settle();
    expect(t.worker.requests).toHaveLength(1);
    palette['parts'] = ['#d22d40'];
    t.blend.sync();
    await settle();
    expect(t.worker.requests).toHaveLength(2);
    expect(t.worker.requests[1]?.palette).toEqual(['#d22d40']);
    expect(t.states()[0]?.blend).toBe(true);
    warn.mockRestore();
  });

  const shaderGl = (source: string) =>
    ({ getShaderSource: () => source, getShaderInfoLog: () => 'ERROR: 0:1' }) as unknown as WebGL2RenderingContext;
  const fakeRenderer = (onShaderError: unknown = null) =>
    ({ debug: { checkShaderErrors: true, onShaderError } }) as unknown as THREE.WebGLRenderer;
  const shaderError = (renderer: THREE.WebGLRenderer, source: string) =>
    renderer.debug.onShaderError!(shaderGl(source), {} as never, {} as never, {} as never);

  it('after a shader error, over the main texture chosen again: still as it is, and the scene is told so again', async () => {
    const renderer = fakeRenderer();
    const t = setup({ renderer });
    t.fallback.mockImplementation(() => (t.state.over = false));
    t.model.applyTexture(t.parts);
    t.blend.sync();
    await settle();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    shaderError(renderer, 'uniform sampler2D mishMainMap;');
    await settle();
    expect(t.fallback).toHaveBeenCalledTimes(1);
    t.state.over = true;
    t.blend.sync();
    await settle();
    expect(t.fallback).toHaveBeenCalledTimes(2);
    expect(t.states().every((state) => !state?.blend)).toBe(true);
    error.mockRestore();
  });

  it('a shader that does not compile: back to the plain shader and as it is, the error still logged', async () => {
    const renderer = fakeRenderer();
    const t = setup({ renderer });
    t.model.applyTexture(t.parts);
    t.blend.sync();
    await settle();
    expect(t.states()[0]?.blend).toBe(true);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    t.render.mockClear();
    shaderError(renderer, 'uniform sampler2D mishMainMap;');
    await settle();
    // Drawn again with the plain shader.
    expect(t.render).toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
    expect(t.states()).toEqual([null, null]);
    expect(t.materials[0]!.onBeforeCompile).toBe(THREE.Material.prototype.onBeforeCompile);
    expect(t.maps()).toEqual([t.parts, t.parts]);
    expect(t.fallback).toHaveBeenCalled();
    t.blend.dispose();
    expect(renderer.debug.onShaderError).toBeNull();
    error.mockRestore();
  });

  it('another program’s shader error is only logged: the blend stays', async () => {
    const renderer = fakeRenderer();
    const t = setup({ renderer });
    t.model.applyTexture(t.parts);
    t.blend.sync();
    await settle();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    shaderError(renderer, 'void main() {}');
    await settle();
    expect(error).toHaveBeenCalled();
    expect(t.fallback).not.toHaveBeenCalled();
    expect(t.states().every((s) => s?.blend)).toBe(true);
    error.mockRestore();
  });

  it('a handler set before (the app’s own) is called instead of the log, and is put back on dispose', async () => {
    const previous = vi.fn();
    const renderer = fakeRenderer(previous);
    const t = setup({ renderer });
    t.model.applyTexture(t.parts);
    t.blend.sync();
    await settle();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    shaderError(renderer, 'uniform sampler2D mishMainMap;');
    await settle();
    expect(previous).toHaveBeenCalledTimes(1);
    expect(error).not.toHaveBeenCalled();
    expect(t.fallback).toHaveBeenCalled();
    t.blend.dispose();
    expect(renderer.debug.onShaderError).toBe(previous);
    error.mockRestore();
  });

  it('a renderer that comes later (the code arrived before the scene’s init) is watched from the next sync', async () => {
    const t = setup();
    t.model.applyTexture(t.parts);
    t.blend.sync();
    await settle();
    const renderer = fakeRenderer();
    t.state.renderer = renderer;
    t.blend.sync();
    expect(renderer.debug.onShaderError).toBeTypeOf('function');
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    shaderError(renderer, 'uniform sampler2D mishMainMap;');
    await settle();
    expect(t.fallback).toHaveBeenCalled();
    error.mockRestore();
  });

  it('the compiled shader: `rgb + (1 − a) · main` when blending, the map as it is otherwise; uniforms are the material’s own objects', async () => {
    const t = setup();
    t.model.applyTexture(t.parts);
    t.blend.sync();
    await settle();
    const material = t.materials[0]!;
    expect(material.customProgramCacheKey()).toBe('mish-parts-blend');
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: THREE.ShaderLib.physical.vertexShader,
      fragmentShader: THREE.ShaderLib.physical.fragmentShader,
    };
    material.onBeforeCompile(shader as never, {} as THREE.WebGLRenderer);
    expect(shader.fragmentShader).not.toContain('#include <map_fragment>');
    expect(shader.fragmentShader).toContain(PARTS_BLEND_MAP.trim());
    expect(PARTS_BLEND_MAP).toContain(
      'sampledDiffuseColor.rgb + ( 1.0 - sampledDiffuseColor.a ) * texture2D( mishMainMap, vMapUv ).rgb',
    );
    expect(shader.uniforms['mishMainMap']!.value).toBe(t.main);
    t.state.over = false;
    t.blend.sync(true);
    expect(shader.uniforms['mishPartsBlend']!.value).toBe(false);
    expect(shader.uniforms['mishMainMap']!.value).toBeNull();
  });

  it('the coverage samples like the areas texture (flip, wrapping, transform) and the main texture like both', async () => {
    const t = setup();
    t.parts.flipY = false;
    t.parts.wrapS = t.parts.wrapT = THREE.RepeatWrapping;
    t.model.applyTexture(t.parts);
    // (Model aligns a loaded texture to the file's own map; this model has none, so align after.)
    t.parts.flipY = false;
    t.parts.wrapS = t.parts.wrapT = THREE.RepeatWrapping;
    t.blend.sync();
    await settle();
    const cover = t.materials[0]!.map!;
    expect(cover.flipY).toBe(false);
    expect(cover.wrapS).toBe(THREE.RepeatWrapping);
    expect(t.main.flipY).toBe(false);
    expect(t.main.wrapT).toBe(THREE.RepeatWrapping);
  });
});
