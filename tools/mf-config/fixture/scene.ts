// Fixture remote code: uses three like a scene does (the real one is @mish/3d-viewer, #20).
import { Matrix4, Quaternion, Vector3 } from 'three';

export function transform(): number[] {
  return new Matrix4().compose(new Vector3(1, 2, 3), new Quaternion(), new Vector3(1, 1, 1)).toArray();
}
