import { describe, expect, it, vi } from 'vitest';
import { createMeshoptDecoderLoader, type MeshoptDecoderModule } from '../../src/scene/meshopt';

// The on-demand decoder load (DEVCR-M2-6 N1): a chunk that failed to download is imported again on retry; a decoder
// whose wasm the CSP blocked stays rejected (the browser keeps the evaluated module); a success is loaded once.

const decoderModule = (ready: Promise<void>) => ({
  MeshoptDecoder: { supported: true, ready } as unknown as MeshoptDecoderModule,
});

describe('createMeshoptDecoderLoader', () => {
  it('imports again after a failed download, then keeps the decoder', async () => {
    const ok = decoderModule(Promise.resolve());
    const importDecoder = vi
      .fn<() => Promise<{ MeshoptDecoder: MeshoptDecoderModule }>>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'))
      .mockResolvedValue(ok);
    const load = createMeshoptDecoderLoader(importDecoder);

    await expect(load()).rejects.toThrow('Failed to fetch');
    const decoder = await load();

    expect(decoder).toBe(ok.MeshoptDecoder);
    expect(load()).toBe(load());
    expect(await load()).toBe(decoder);
    expect(importDecoder).toHaveBeenCalledTimes(2);
  });

  it('a decoder blocked by the CSP stays rejected on retry (same evaluated module) – no crash, no false success', async () => {
    const blocked = Promise.reject(new Error('WebAssembly.instantiate(): Refused to compile (CSP)'));
    blocked.catch(() => undefined);
    const module = decoderModule(blocked);
    const importDecoder = vi.fn(async () => module);
    const load = createMeshoptDecoderLoader(importDecoder);

    await expect(load()).rejects.toThrow('CSP');
    await expect(load()).rejects.toThrow('CSP');
    expect(importDecoder).toHaveBeenCalledTimes(2);
  });
});
