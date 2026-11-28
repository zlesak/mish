// Mutant 2 of the prototype: a deep import bypasses the shared `three` and bundles part of three into the expose.
import { Matrix4 } from 'three/src/math/Matrix4.js';

export function transform(): number[] {
  return new Matrix4().toArray();
}
