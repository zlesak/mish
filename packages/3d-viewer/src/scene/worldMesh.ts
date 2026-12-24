import { length, type Vec3 } from './vec3';

/** The model's meshes as the mask worker gets them, and the same meshes in world space. */

/** One mesh of the model as the worker gets it: local positions, its world matrix, optional index and UVs. */
export interface FocusMesh {
  /** Shown to the user when this mesh hides the area (the mesh name from the file, or a generated one). */
  name: string;
  positions: Float32Array;
  index: Uint32Array | null;
  /** `null`: the mesh carries no texture coordinates, it can only hide an area. */
  uvs: Float32Array | null;
  /** Local → world, 16 numbers column-major (three's `Matrix4.elements`); `null` = identity. */
  matrix?: ArrayLike<number> | null;
}

/** The model in world space: per mesh its positions, index and triangle count, plus a bounding sphere. */
export interface WorldMesh {
  name: string;
  positions: Float32Array;
  index: Uint32Array | null;
  triangles: number;
  centre: Vec3;
  radius: number;
  /**
   * The world matrix mirrors (negative determinant): three then draws the mesh with the winding reversed, so corners
   * 1 and 2 are swapped here to keep the normal of the visible front (DEVCR-268 M1).
   */
  mirrored: boolean;
}

export function toWorld(mesh: FocusMesh, ordinal: number): WorldMesh {
  const m = mesh.matrix;
  const src = mesh.positions;
  const positions = new Float32Array(src.length);
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i + 2 < src.length; i += 3) {
    const x = src[i]!;
    const y = src[i + 1]!;
    const z = src[i + 2]!;
    const wx = m ? m[0]! * x + m[4]! * y + m[8]! * z + m[12]! : x;
    const wy = m ? m[1]! * x + m[5]! * y + m[9]! * z + m[13]! : y;
    const wz = m ? m[2]! * x + m[6]! * y + m[10]! * z + m[14]! : z;
    positions[i] = wx;
    positions[i + 1] = wy;
    positions[i + 2] = wz;
    if (wx < minX) minX = wx;
    if (wy < minY) minY = wy;
    if (wz < minZ) minZ = wz;
    if (wx > maxX) maxX = wx;
    if (wy > maxY) maxY = wy;
    if (wz > maxZ) maxZ = wz;
  }
  const vertices = Math.floor(src.length / 3);
  const triangles = Math.floor((mesh.index ? mesh.index.length : vertices) / 3);
  const centre: Vec3 = vertices ? [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2] : [0, 0, 0];
  const radius = vertices ? length([maxX - minX, maxY - minY, maxZ - minZ]) / 2 : 0;
  const mirrored = m
    ? m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) -
        m[4]! * (m[1]! * m[10]! - m[2]! * m[9]!) +
        m[8]! * (m[1]! * m[6]! - m[2]! * m[5]!) <
      0
    : false;
  return {
    name: mesh.name || `mesh ${ordinal + 1}`,
    positions,
    index: mesh.index,
    triangles,
    centre,
    radius,
    mirrored,
  };
}

export const corner = (mesh: WorldMesh, t: number, k: number) => {
  const slot = mesh.mirrored && k > 0 ? 3 - k : k;
  return mesh.index ? mesh.index[t * 3 + slot]! : t * 3 + slot;
};
