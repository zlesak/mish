// Mutant 3 (W9 question): a remote importing a three addon directly bundles it outside the viewer chunk.
import { Matrix4 } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export function transform(): number[] {
  return [typeof OrbitControls === 'function' ? 1 : 0, ...new Matrix4().toArray()];
}
