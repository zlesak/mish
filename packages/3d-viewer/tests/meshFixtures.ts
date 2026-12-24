import type { FocusView } from '../src/scene/areaFocus';
import type { UvSampling } from '../src/scene/uvSampling';
import type { Vec3 } from '../src/scene/vec3';
import type { FocusMesh } from '../src/scene/worldMesh';

// Synthetic geometry for the tests of the camera focus and the callout anchors (no three here: the worker must not
// bundle it).

export const VIEW: FocusView = { fovY: (45 * Math.PI) / 180, aspect: 1, minDistance: 0.01, maxDistance: 100 };
export const SAMPLING: UvSampling = { flipY: true, wrapU: false, wrapV: false };

export const len = (v: readonly number[]) => Math.hypot(v[0]!, v[1]!, v[2]!);
export const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
export const sub = (a: readonly number[], b: readonly number[]): Vec3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
export const unit = (v: readonly number[]): Vec3 => {
  const l = len(v);
  return [v[0]! / l, v[1]! / l, v[2]! / l];
};

/** A parametric grid surface as an indexed mesh with UVs (u, v) per vertex, `segments` × `rings` quads. */
export function grid(
  name: string,
  surface: (u: number, v: number) => Vec3,
  segments: number,
  rings: number,
  matrix: number[] | null = null,
): FocusMesh {
  const positions = new Float32Array((segments + 1) * (rings + 1) * 3);
  const uvs = new Float32Array((segments + 1) * (rings + 1) * 2);
  for (let r = 0; r <= rings; r++)
    for (let s = 0; s <= segments; s++) {
      const i = r * (segments + 1) + s;
      const u = s / segments;
      const v = r / rings;
      positions.set(surface(u, v), i * 3);
      uvs.set([u, v], i * 2);
    }
  const index = new Uint32Array(segments * rings * 6);
  let k = 0;
  for (let r = 0; r < rings; r++)
    for (let s = 0; s < segments; s++) {
      const a = r * (segments + 1) + s;
      const b = a + segments + 1;
      index.set([a, a + 1, b, b, a + 1, b + 1], k);
      k += 6;
    }
  return { name, positions, uvs, index, matrix };
}

/** Unit sphere, v = 0 at the south pole (y = −1), v = 1 at the north pole; triangles face outwards. */
export const sphere =
  (radius = 1, centre: Vec3 = [0, 0, 0]) =>
  (u: number, v: number): Vec3 => {
    const theta = 2 * Math.PI * u;
    const phi = Math.PI * (1 - v);
    return [
      centre[0] + radius * Math.sin(phi) * Math.sin(theta),
      centre[1] + radius * Math.cos(phi),
      centre[2] + radius * Math.sin(phi) * Math.cos(theta),
    ];
  };

/** A flat square in the z = `z` plane, facing +z (or −z with `back`), `size` wide, centred at (cx, cy). */
export const square =
  (size: number, z: number, cx = 0, cy = 0, back = false) =>
  (u: number, v: number): Vec3 => [cx + (back ? 1 - u - 0.5 : u - 0.5) * size, cy + (v - 0.5) * size, z];
