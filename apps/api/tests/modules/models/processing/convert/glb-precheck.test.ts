import { describe, expect, it } from 'vitest';
import { planGlb } from '../../../../../src/modules/models/processing/convert/glb-precheck';
import { InvalidModelError } from '../../../../../src/modules/models/processing/convert/obj-geometry';

/** A GLB of a JSON chunk only (no BIN): the accessor checks read nothing but the JSON. */
function glb(json: unknown): Uint8Array {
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
  return out;
}

const accessor = (over: object) => glb({ accessors: [{ componentType: 5126, type: 'VEC3', count: 3, ...over }] });

describe('planGlb: an accessor that cannot be sized is refused', () => {
  it('sizes a known type', () => {
    expect(planGlb(accessor({})).kind).toBe('recode');
  });

  // A name every JavaScript object has is not an entry of the size tables: the charge must stay a number.
  it.each([
    ['type', 'constructor'],
    ['type', 'toString'],
    ['type', '__proto__'],
    ['componentType', 'constructor'],
  ])('%s "%s"', (key, value) => {
    expect(() => planGlb(accessor({ [key]: value }))).toThrow(InvalidModelError);
  });
});
