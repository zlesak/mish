import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fixture, withoutTexture } from '../glb';
import { gltfExtensionsUsed, MESHOPT_EXTENSION } from '../../src/scene/meshopt';
import { ModelManager } from '../../src/scene/ModelManager';
import { ViewerController } from '../../src/scene/ViewerController';

// M2-6 (R28): GLB with Meshopt-compressed geometry through the real scene, model manager, GLTFLoader and the real
// decoder from three/addons/libs (only the WebGL renderer is replaced). The texture of the fixture is dropped here
// (jsdom decodes no images); the Storybook story renders the same file with its texture.

vi.mock('../../src/scene/SceneSetup', async (importOriginal) => {
  const { SceneSetup } = await importOriginal<typeof import('../../src/scene/SceneSetup')>();
  return {
    SceneSetup: {
      ...SceneSetup,
      createRenderer: (canvas: HTMLCanvasElement) => ({
        domElement: canvas,
        render: vi.fn(),
        setSize: vi.fn(),
        setPixelRatio: vi.fn(),
        setAnimationLoop: vi.fn(),
        getSize: vi.fn(),
        dispose: vi.fn(),
        forceContextLoss: vi.fn(),
      }),
    },
  };
});

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
});

type Internals = { scene: { modelManager: ModelManager } | null };

function serve(body: ArrayBuffer) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(body.slice(0), { status: 200 })),
  );
}

/** Shows `glb` as model `m` and returns the geometry of its mesh. */
async function show(glb: ArrayBuffer, manager?: (scene: { modelManager: ModelManager }) => void) {
  serve(glb);
  const onError = vi.fn();
  const controller = new ViewerController({ onError });
  await controller.init(document.createElement('canvas'));
  const scene = (controller as unknown as Internals).scene!;
  manager?.(scene);
  controller.sync([{ id: 'm', url: '/api/models/m/files/f1' }], { activeModelId: 'm' });
  await controller.idle();
  let geometry: THREE.BufferGeometry | null = null;
  scene.modelManager.getCurrentModel()?.modelLoader?.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) geometry = (o as THREE.Mesh).geometry;
  });
  return { controller, onError, geometry: geometry as THREE.BufferGeometry | null };
}

/** The same GLB with the extension renamed (EXT_ and KHR_ names have the same length, so the bytes stay aligned). */
function withMeshoptExtension(glb: ArrayBuffer, name: 'KHR_meshopt_compression'): ArrayBuffer {
  const bytes = new Uint8Array(glb.slice(0));
  const from = new TextEncoder().encode(MESHOPT_EXTENSION);
  const to = new TextEncoder().encode(name);
  for (let i = 0; i + from.length <= bytes.length; i++) {
    if (from.every((b, k) => bytes[i + k] === b)) bytes.set(to, i);
  }
  return bytes.buffer;
}

/** Triangles with each one rotated to start at its smallest corner (same winding), sorted. */
function triangles(index: ArrayLike<number>): string[] {
  const out: string[] = [];
  for (let i = 0; i < index.length; i += 3) {
    const t = [index[i]!, index[i + 1]!, index[i + 2]!];
    const k = t.indexOf(Math.min(...t));
    out.push([t[k], t[(k + 1) % 3], t[(k + 2) % 3]].join(','));
  }
  return out.sort();
}

describe('Meshopt GLB (EXT_meshopt_compression, R28)', () => {
  it('reads extensionsUsed from the JSON chunk only', () => {
    expect(gltfExtensionsUsed(fixture('sample_model_meshopt.glb'))).toEqual([MESHOPT_EXTENSION]);
    expect(gltfExtensionsUsed(fixture('sample_model.glb'))).toEqual([]);
    expect(
      gltfExtensionsUsed(new TextEncoder().encode('{"asset":{"version":"2.0"},"extensionsUsed":["X"]}').buffer),
    ).toEqual(['X']);
    expect(gltfExtensionsUsed(new TextEncoder().encode('v 0 0 0\nf 1 2 3').buffer)).toEqual([]);
    expect(gltfExtensionsUsed(new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0]).buffer)).toEqual([]);
  });

  it('decodes the compressed geometry to exactly the vertices of the uncompressed model', async () => {
    const plain = await show(withoutTexture(fixture('sample_model.glb')));
    const packed = await show(withoutTexture(fixture('sample_model_meshopt.glb')));

    expect(packed.onError).not.toHaveBeenCalled();
    expect(packed.controller.getDebugState().sceneContainsCurrentModelLoader).toBe(true);
    const a = plain.geometry!;
    const b = packed.geometry!;
    expect(b.getAttribute('position').count).toBe(561);
    expect(b.index?.count).toBe(3072);
    // Lossless vertex codec (no filters): same positions, normals and UVs as the plain GLB (both centred alike).
    expect(Array.from(b.getAttribute('position').array)).toEqual(Array.from(a.getAttribute('position').array));
    expect(Array.from(b.getAttribute('normal').array)).toEqual(Array.from(a.getAttribute('normal').array));
    expect(Array.from(b.getAttribute('uv').array)).toEqual(Array.from(a.getAttribute('uv').array));
    // The triangle codec may rotate the corners of a triangle (winding kept): compare the triangles, not the order.
    expect(triangles(b.index!.array)).toEqual(triangles(a.index!.array));
  });

  it('DEVCR F3: also for the ratified KHR_meshopt_compression (GLTFLoader decodes both with the same decoder)', async () => {
    const khr = withMeshoptExtension(withoutTexture(fixture('sample_model_meshopt.glb')), 'KHR_meshopt_compression');
    expect(gltfExtensionsUsed(khr)).toEqual(['KHR_meshopt_compression']);

    const packed = await show(khr);

    expect(packed.onError).not.toHaveBeenCalled();
    expect(packed.geometry?.getAttribute('position').count).toBe(561);
  });

  it('loads the decoder only for a model that needs it', async () => {
    const load = vi.fn(async () => (await import('meshoptimizer/decoder')).MeshoptDecoder);
    const swap = (s: { modelManager: ModelManager }) => {
      s.modelManager = new ModelManager((s as unknown as { scene: THREE.Scene }).scene, load);
    };

    await show(withoutTexture(fixture('sample_model.glb')), swap);
    expect(load).not.toHaveBeenCalled();
    const packed = await show(withoutTexture(fixture('sample_model_meshopt.glb')), swap);
    expect(load).toHaveBeenCalledTimes(1);
    expect(packed.geometry?.getAttribute('position').count).toBe(561);
  });

  it('a decoder that cannot load (e.g. CSP blocks wasm) ends in an error, not a crash', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const blocked = vi.fn(() => Promise.reject(new Error('WebAssembly.instantiate(): Refused to compile (CSP)')));
    const { onError, controller, geometry } = await show(withoutTexture(fixture('sample_model_meshopt.glb')), (s) => {
      s.modelManager = new ModelManager((s as unknown as { scene: THREE.Scene }).scene, blocked);
    });

    expect(blocked).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('CSP') }), {
      modelId: 'm',
    });
    expect(geometry).toBeNull();
    expect(controller.getDebugState().hasInstance).toBe(true);
    expect(error).toHaveBeenCalled();
  });
});
