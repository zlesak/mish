import { readFileSync } from 'node:fs';
import path from 'node:path';

/** A generated fixture (scripts/make-fixture.mjs) as bytes. */
export function fixture(name: 'sample_model.glb' | 'sample_model_meshopt.glb'): ArrayBuffer {
  const bytes = readFileSync(path.resolve(import.meta.dirname, '../../fixtures', name));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

/**
 * The same GLB without its embedded texture: jsdom cannot decode images, so GLTFLoader would wait for the PNG forever.
 * The geometry (and its Meshopt compression) stays byte for byte; the texture is checked in Storybook.
 */
export function withoutTexture(glb: ArrayBuffer): ArrayBuffer {
  const view = new DataView(glb);
  const jsonLength = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, jsonLength))) as Record<string, unknown> & {
    materials: Array<{ pbrMetallicRoughness: Record<string, unknown> }>;
  };
  delete json.textures;
  delete json.images;
  delete json.samplers;
  for (const m of json.materials) delete m.pbrMetallicRoughness.baseColorTexture;
  const text = JSON.stringify(json);
  const padded = text + ' '.repeat((4 - (text.length % 4)) % 4);
  const jsonBytes = new TextEncoder().encode(padded);
  const bin = new Uint8Array(glb, 20 + jsonLength);
  const out = new Uint8Array(20 + jsonBytes.length + bin.length);
  const outView = new DataView(out.buffer);
  out.set(new Uint8Array(glb, 0, 12), 0);
  outView.setUint32(8, out.length, true);
  outView.setUint32(12, jsonBytes.length, true);
  outView.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  out.set(bin, 20 + jsonBytes.length);
  return out.buffer;
}
