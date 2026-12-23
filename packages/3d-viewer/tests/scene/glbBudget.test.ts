import { describe, expect, it, vi } from 'vitest';
import { fixture } from '../glb';
import {
  assertGlbWithinBudget,
  glbAllocationBytes,
  MAX_GLB_ALLOCATION_BYTES,
  ModelTooLargeError,
} from '../../src/scene/glbBudget';
import { Model } from '../../src/scene/Model';
import { ModelManager } from '../../src/scene/ModelManager';

// DEVCR-M3-3 NIT-1, DEVCR-M3-12 MAJOR-1: a GLB the server served unconverted (hostile declared sizes) must not reach
// GLTFLoader or the Meshopt decoder when what it would make the browser allocate does not fit in a tab.

/** A GLB of a JSON chunk only (no BIN): enough for the bound, which reads nothing but the JSON. */
function glb(json: unknown): ArrayBuffer {
  const text = JSON.stringify(json);
  const padded = new TextEncoder().encode(text + ' '.repeat((4 - (text.length % 4)) % 4));
  const out = new Uint8Array(20 + padded.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, out.length, true);
  view.setUint32(12, padded.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(padded, 20);
  return out.buffer;
}

/** A plain accessor over a buffer view: a view into the file, it allocates nothing. */
const positions = (count: number) => ({ componentType: 5126, type: 'VEC3', count, bufferView: 0 });
/** The same accessor without a buffer view: GLTFLoader allocates `count` zero-filled elements. */
const zeros = (count: number) => ({ componentType: 5126, type: 'VEC3', count });
const meshoptView = (count: number, byteStride: number, name = 'EXT_meshopt_compression') => ({
  buffer: 0,
  byteLength: 16,
  extensions: { [name]: { buffer: 0, byteLength: 16, byteStride, count, mode: 'ATTRIBUTES' } },
});
/** DEVCR's probes: 92 B declaring 600 MB of zeros, 144 B declaring 2 × 528 MB, ~500 B with a 1.6 GB Meshopt output. */
const PROBE_ZEROS = { asset: { version: '2.0' }, accessors: [zeros(50_000_000)] };
const PROBE_TWO = { asset: { version: '2.0' }, accessors: [zeros(44_000_000), zeros(44_000_000)] };
const PROBE_MESHOPT = {
  asset: { version: '2.0' },
  extensionsUsed: ['EXT_meshopt_compression'],
  buffers: [{ byteLength: 16 }],
  bufferViews: [meshoptView(400_000_000, 4)],
  accessors: [{ ...positions(1), componentType: 5126, type: 'SCALAR' }],
};

describe('bytes a GLB makes the browser allocate', () => {
  it('a dense accessor over a buffer view counts nothing (a view of the file); zero-filled ones count fully', () => {
    expect(glbAllocationBytes(glb({ accessors: [positions(50_000_000)] }))).toBe(0);
    expect(glbAllocationBytes(glb({ accessors: [zeros(10), { componentType: 5123, type: 'SCALAR', count: 6 }] }))).toBe(
      10 * 12 + 6 * 2,
    );
  });

  it('a sparse accessor counts its full output array plus its indices and values', () => {
    const sparse = { ...positions(100), sparse: { count: 5, indices: {}, values: {} } };
    expect(glbAllocationBytes(glb({ accessors: [sparse] }))).toBe(100 * 12 + 5 * (12 + 4));
  });

  it("a Meshopt buffer view counts count × byteStride twice (decoded output + the decoder's wasm copy), both names", () => {
    expect(glbAllocationBytes(glb({ bufferViews: [meshoptView(1000, 12)] }))).toBe(2 * 1000 * 12);
    expect(glbAllocationBytes(glb({ bufferViews: [meshoptView(1000, 12, 'KHR_meshopt_compression')] }))).toBe(
      2 * 1000 * 12,
    );
    expect(glbAllocationBytes(glb({ bufferViews: [{ buffer: 0, byteLength: 16 }] }))).toBe(0);
  });

  it('DEVCR probe: a 92 B GLB declaring 600 MB of zeros is refused', () => {
    const data = glb(PROBE_ZEROS);
    expect(data.byteLength).toBeLessThan(120);
    expect(glbAllocationBytes(data)).toBe(600_000_000);
    expect(() => assertGlbWithinBudget(data)).toThrow(ModelTooLargeError);
    expect(() => assertGlbWithinBudget(glb(PROBE_TWO))).toThrow(ModelTooLargeError);
  });

  it('DEVCR probe: a ~500 B Meshopt GLB declaring a 1.6 GB decoded view is refused', () => {
    const data = glb(PROBE_MESHOPT);
    expect(data.byteLength).toBeLessThan(600);
    expect(glbAllocationBytes(data)).toBe(2 * 1_600_000_000);
    expect(() => assertGlbWithinBudget(data)).toThrow(ModelTooLargeError);
  });

  it('the generated fixtures (a converted model and its Meshopt twin) stay far below the bound', () => {
    expect(glbAllocationBytes(fixture('sample_model.glb'))).toBeLessThan(MAX_GLB_ALLOCATION_BYTES / 1000);
    const meshopt = glbAllocationBytes(fixture('sample_model_meshopt.glb'));
    expect(meshopt).toBeGreaterThan(0); // its Meshopt views are counted
    expect(meshopt).toBeLessThan(MAX_GLB_ALLOCATION_BYTES / 1000);
  });

  it("the bound is well below 1 GiB (a phone tab, plus the GPU copy) and not below the server's conversion heap", () => {
    expect(MAX_GLB_ALLOCATION_BYTES).toBe(256 * 1024 * 1024);
  });

  it('a count or stride that is not a non-negative safe integer is refused; an unknown type counts as the largest', () => {
    for (const count of [-1, 1.5, '10', Number.MAX_SAFE_INTEGER + 2, null])
      expect(glbAllocationBytes(glb({ accessors: [{ ...zeros(0), count }] }))).toBe(Number.POSITIVE_INFINITY);
    expect(glbAllocationBytes(glb({ accessors: [{ type: 'VEC9', componentType: 1, count: 2 }] }))).toBe(2 * 64);
    expect(glbAllocationBytes(glb({ accessors: [{ ...positions(1), sparse: { count: -3 } }] }))).toBe(Infinity);
    expect(glbAllocationBytes(glb({ bufferViews: [meshoptView(10, -4)] }))).toBe(Infinity);
  });

  it('just at the bound passes, one byte over fails', () => {
    const data = glb({ accessors: [{ componentType: 5121, type: 'SCALAR', count: 1000 }] });
    expect(() => assertGlbWithinBudget(data, 1000)).not.toThrow();
    expect(() => assertGlbWithinBudget(data, 999)).toThrow(ModelTooLargeError);
  });

  it('bytes that are not a GLB (OBJ text, broken header or JSON) give 0: the loader reports the real error', () => {
    expect(glbAllocationBytes(new TextEncoder().encode('v 0 0 0\n'.repeat(10)).buffer)).toBe(0);
    const broken = new Uint8Array(glb({ accessors: [zeros(1)] }));
    broken[25] = 0x7b; // '{' inside the JSON text
    expect(glbAllocationBytes(broken.buffer)).toBe(0);
    expect(glbAllocationBytes(glb([zeros(1)]))).toBe(0);
  });
});

describe('an accessor type named like a property of every object', () => {
  it.each(['constructor', 'toString', '__proto__'])('"%s" is unknown: it counts as the largest', (type) => {
    const bytes = glbAllocationBytes(glb({ accessors: [{ componentType: 5126, type, count: 10 }] }));
    expect(bytes).toBe(glbAllocationBytes(glb({ accessors: [{ componentType: 5126, type: 'NO_SUCH', count: 10 }] })));
  });
});

describe('ModelManager refuses an over-budget GLB before GLTFLoader and the Meshopt decoder', () => {
  it('error state, no parse, no decoder loaded', async () => {
    const manager = new ModelManager(null);
    const internals = manager as unknown as {
      createGltfLoader: () => unknown;
      loadGltfModel: (m: Model, a: object, s: { src: string; data: ArrayBuffer }, p: unknown) => Promise<unknown>;
    };
    const parse = vi.fn();
    const setMeshoptDecoder = vi.fn();
    vi.spyOn(internals, 'createGltfLoader').mockReturnValue({ parse, setMeshoptDecoder });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const progress = vi.fn();
    const hostile = glb(PROBE_MESHOPT);
    await expect(
      internals.loadGltfModel(new Model('m', '/m.glb'), {}, { src: '/m.glb', data: hostile }, progress),
    ).rejects.toBeInstanceOf(ModelTooLargeError);
    expect(parse).not.toHaveBeenCalled();
    expect(setMeshoptDecoder).not.toHaveBeenCalled();
    expect(progress).toHaveBeenCalledWith(0, 'error');
    error.mockRestore();
  });
});
