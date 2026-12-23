import { MeshoptDecoder } from 'meshoptimizer/decoder';
import type { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REFUSED_GLB_EXTENSIONS } from '@mish/model-files';
import { ModelManager } from '../../src/scene/ModelManager';

// #605: the upload check refuses what the viewer fails on, so both sides are proven with the viewer's own loader.

function viewerLoader(): GLTFLoader {
  const manager = ModelManager.prototype as unknown as { createGltfLoader(auth: Record<string, string>): GLTFLoader };
  const loader = manager.createGltfLoader({});
  loader.setMeshoptDecoder(MeshoptDecoder);
  return loader;
}

const load = (json: Record<string, unknown>) =>
  viewerLoader().parseAsync(JSON.stringify({ asset: { version: '2.0' }, ...json }), '');
const requiring = (name: string) => ({ extensionsUsed: [name], extensionsRequired: [name] });

/** One proof of failure for each refused extension. */
const FAILS: Record<keyof typeof REFUSED_GLB_EXTENSIONS, () => Promise<void>> = {
  KHR_draco_mesh_compression: async () => {
    const name = 'KHR_draco_mesh_compression';
    await expect(async () => load(requiring(name))).rejects.toThrow('DRACOLoader');
    await expect(async () => load({ extensionsUsed: [name] })).rejects.toThrow('DRACOLoader');
  },
  KHR_texture_basisu: async () => {
    const gltf = await load({
      ...requiring('KHR_texture_basisu'),
      images: [{ uri: 'a.ktx2' }],
      textures: [{ extensions: { KHR_texture_basisu: { source: 0 } } }],
    });
    await expect(async () => gltf.parser.getDependency('texture', 0)).rejects.toThrow('setKTX2Loader');
  },
};

describe('the viewer and the refused GLB extensions', () => {
  beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => undefined));
  afterEach(() => vi.restoreAllMocks());

  it.each(Object.keys(REFUSED_GLB_EXTENSIONS) as (keyof typeof FAILS)[])('the loader fails on %s', async (name) => {
    await FAILS[name]();
  });

  it('the loader fails on an optional KTX2 texture only when there is no other image for it', async () => {
    const texture = async (extra: Record<string, unknown>) => {
      const gltf = await load({
        extensionsUsed: ['KHR_texture_basisu'],
        images: [{ uri: 'a.ktx2' }],
        textures: [{ extensions: { KHR_texture_basisu: { source: 0 } }, ...extra }],
      });
      return gltf.parser.getDependency('texture', 0) as Promise<unknown>;
    };
    await expect(texture({})).rejects.toThrow('uri');
    await expect(texture({ source: 7 })).rejects.toThrow('uri');
  });

  it.each(['VENDOR_magic', 'KHR_materials_variants', 'KHR_xmp_json_ld'])(
    'the loader loads a file that requires %s, with a warning only',
    async (name) => {
      await expect(load(requiring(name))).resolves.toBeDefined();
      expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(name));
    },
  );
});
