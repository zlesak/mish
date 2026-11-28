import type * as THREE from 'three';

type Disposable = { dispose: () => void };
type MaybeMesh = THREE.Object3D & {
  geometry?: (THREE.BufferGeometry & Partial<Disposable>) | null;
  material?: THREE.Material | THREE.Material[] | null;
  dispose?: () => void;
};

const isTexture = (value: unknown): value is THREE.Texture =>
  typeof value === 'object' && value !== null && (value as { isTexture?: boolean }).isTexture === true;

/**
 * Frees WebGL resources (ported from the old `core/DisposalManager.ts`). Three.js does not garbage-collect GPU memory;
 * geometries, materials and textures must be disposed explicitly. Errors are logged and never stop the chain, so one
 * broken object does not leak the rest.
 */
export class DisposalManager {
  /** Disposes an object, its geometry, materials (with their textures) and all descendants. */
  disposeObject(object: THREE.Object3D | null): void {
    if (!object) return;
    const mesh = object as MaybeMesh;

    if (mesh.geometry) {
      try {
        mesh.geometry.dispose();
      } catch (e) {
        console.error('Error disposing geometry:', e);
      }
    }

    if (mesh.material) {
      (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).forEach((m) => this.disposeMaterial(m));
    }

    if (typeof mesh.dispose === 'function') {
      try {
        mesh.dispose();
      } catch (e) {
        console.error('Error disposing object:', e);
      }
    }

    object.children?.forEach((child) => this.disposeObject(child));
  }

  /** Disposes a material and every texture it references (map, normalMap, …). */
  disposeMaterial(material: THREE.Material): void {
    if (!material) return;
    try {
      material.dispose();
    } catch (e) {
      console.error('Error disposing material:', e);
    }

    for (const value of Object.values(material)) {
      if (!isTexture(value)) continue;
      try {
        value.dispose();
      } catch (e) {
        console.error('Error disposing texture:', e);
      }
    }
  }

  /** Removes and disposes everything except the ambient light; returns `null` (the cleared current model). */
  clearScene(
    scene: THREE.Scene,
    ambientLight: THREE.AmbientLight,
    currentModel: { modelLoader: THREE.Object3D | null } | null,
  ): null {
    if (!scene) return null;

    scene.traverse((obj) => {
      if (obj === ambientLight || obj.type === 'Scene' || obj.type === 'CubeTexture') return;
      const mesh = obj as MaybeMesh;
      if (mesh.material) {
        (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).forEach((m) => this.disposeMaterial(m));
      }
      if (mesh.geometry) {
        try {
          mesh.geometry.dispose();
        } catch (e) {
          console.error('Error disposing geometry during clear:', e);
        }
      }
      scene.remove(obj);
    });

    if (currentModel?.modelLoader) {
      this.disposeObject(currentModel.modelLoader);
      scene.remove(currentModel.modelLoader);
    }
    return null;
  }

  /**
   * Disposes the renderer and forces the WebGL context to be lost, so the browser releases the GPU memory at once
   * (browsers cap the number of live contexts; a leaked one per visit ends in a blank scene).
   */
  disposeRenderer(renderer: THREE.WebGLRenderer | null): void {
    if (!renderer) return;

    try {
      renderer.setAnimationLoop(null);
      renderer.forceContextLoss?.();
      renderer.dispose();
    } catch (e) {
      console.warn('Renderer dispose issue:', e);
    }

    const canvas = renderer.domElement;
    if (!canvas) return;
    for (const kind of ['webgl', 'experimental-webgl', 'webgl2']) {
      try {
        const gl = canvas.getContext(kind) as WebGLRenderingContext | null;
        gl?.getExtension('WEBGL_lose_context')?.loseContext();
      } catch (e) {
        console.warn('Renderer dispose issue:', e);
      }
    }
    canvas.width = 1;
    canvas.height = 1;
  }

  /** Disposes all materials and geometries of a scene in place (renderer stays alive). */
  disposeSceneMaterials(scene: THREE.Scene | null): void {
    if (!scene) return;

    scene.traverse((obj) => {
      const mesh = obj as MaybeMesh;
      if (mesh.material) {
        for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
          try {
            m.dispose();
            m.needsUpdate = true;
          } catch (e) {
            console.warn('Mesh material dispose issue:', e);
          }
        }
      }
      if (mesh.geometry) {
        try {
          mesh.geometry.dispose();
        } catch (e) {
          console.warn('Mesh geometry dispose issue:', e);
        }
        mesh.geometry = null;
      }
    });
  }
}
