import type { FocusMesh } from './areaFocus';

/** The distinct buffers of the meshes' arrays, for a transfer list (a geometry shared by instances is listed once). */
export function meshBuffers(meshes: readonly FocusMesh[]): ArrayBuffer[] {
  const buffers = new Set<ArrayBuffer>();
  for (const mesh of meshes)
    for (const array of [mesh.positions, mesh.index, mesh.uvs]) if (array) buffers.add(array.buffer as ArrayBuffer);
  return [...buffers];
}
