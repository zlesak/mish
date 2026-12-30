import * as THREE from 'three';
import type { UvSampling } from './uvSampling';
import type { TextureEntry } from './types';
import { shadePainted, shadeUntextured } from './shapeShading';

type MappedMaterial = THREE.Material & {
  map?: THREE.Texture | null;
  color?: THREE.Color;
  vertexColors?: boolean;
  metalness?: number;
  roughness?: number;
};

const isMesh = (object: THREE.Object3D): object is THREE.Mesh => (object as THREE.Mesh).isMesh === true;

/**
 * One 3D model of the scene with its textures and quiz-question links (ported from the old `models/Model.ts`).
 *
 * Lifecycle: registered (only the URL is known) → loaded on demand by `ModelManager.showModelById` → textures added
 * and switched → disposed. Only one model is in the scene at a time; a single model can serve several questions.
 */
export class Model {
  readonly id: string;
  /** URL of the model file (GLB, glTF or OBJ). */
  model: string;
  mainTexture: string | null = null;
  otherTextures: TextureEntry[] = [];
  /** Other textures that could not be loaded. */
  readonly failedTextures = new Set<string>();
  questions: string[];
  question: string | null;
  /** The loaded object (glTF scene or OBJ group); `null` until shown. */
  modelLoader: THREE.Object3D | null = null;
  textureLoader: THREE.Texture | null = null;
  loadedMainTexture: THREE.Texture | null = null;
  /** A new main texture has taken another's place and nothing has been drawn since: the old picture is on screen. */
  mainTextureOwed = false;
  readonly main: boolean;
  private readonly baseMaterialsByMeshId = new Map<string, THREE.Material | THREE.Material[]>();

  constructor(id: string, modelUrl: string, isMain = false, questionId: string | null = null) {
    this.id = id;
    this.model = modelUrl;
    this.main = isMain;
    this.questions = questionId ? [questionId] : [];
    this.question = questionId;
  }

  /** Links a quiz question; duplicates are ignored. */
  addQuestion(questionId: string): void {
    if (!this.questions.includes(questionId)) this.questions.push(questionId);
    this.question = questionId;
  }

  setMainTexture(textureUrl: string, texture: THREE.Texture): void {
    this.mainTexture = textureUrl;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;
    // The one it replaces may be on no material (another texture shown): freed here.
    if (this.loadedMainTexture !== texture && this.loadedMainTexture) {
      this.loadedMainTexture.dispose();
      this.mainTextureOwed = true;
    }
    this.loadedMainTexture = texture;
  }

  /** Disposes the main texture (frees GPU memory). */
  clearMainTexture(): void {
    this.loadedMainTexture?.dispose();
    this.mainTexture = null;
    this.loadedMainTexture = null;
    this.mainTextureOwed = false;
  }

  addOtherTexture(textureId: string, texture: THREE.Texture): void {
    if (this.hasOtherTexture(textureId)) return;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;
    this.otherTextures.push({ textureId, texture });
  }

  removeOtherTexture(textureId: string): void {
    const index = this.otherTextures.findIndex((t) => t.textureId === textureId);
    if (index === -1) return;
    const [removed] = this.otherTextures.splice(index, 1);
    removed?.texture.dispose();
  }

  /**
   * A new file's texture in the place of the one under `textureId` (#805), drawn at once where the old one is (itself,
   * or what `sourceOf` says was made of it); the old one is freed. No frame in between.
   */
  replaceOtherTexture(
    textureId: string,
    texture: THREE.Texture,
    sourceOf: (map: THREE.Texture) => THREE.Texture | undefined = () => undefined,
  ): void {
    const entry = this.getOtherTexture(textureId)!;
    const old = entry.texture;
    let drawn = false;
    this.modelLoader?.traverse((child) => {
      if (!isMesh(child)) return;
      for (const material of Array.isArray(child.material) ? child.material : [child.material]) {
        const map = (material as MappedMaterial).map;
        if (map && (map === old || sourceOf(map) === old)) drawn = true;
      }
    });
    entry.texture = texture;
    if (drawn) this.applyTexture(texture);
    old.dispose();
  }

  getOtherTexture(textureId: string): TextureEntry | undefined {
    return this.otherTextures.find((t) => t.textureId === textureId);
  }

  hasOtherTexture(textureId: string): boolean {
    return this.otherTextures.some((t) => t.textureId === textureId);
  }

  clearOtherTextures(): void {
    this.otherTextures.forEach((t) => t.texture.dispose());
    this.otherTextures = [];
  }

  /**
   * Shows `texture` on every mesh. The materials from the file are remembered first, so
   * {@link restoreBaseMaterials} can bring them back when the override is removed.
   */
  applyTexture(texture: THREE.Texture): void {
    if (!this.modelLoader) return;

    this.captureBaseMaterialsIfMissing();
    this.alignTextureToModelMaterial(texture);
    this.mainTextureOwed = false;

    this.modelLoader.traverse((child) => {
      if (!isMesh(child)) return;
      const oldMaterial = child.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(oldMaterial)) {
        const newMaterials = oldMaterial.map((material) => this.applyTextureToMaterial(material, texture));
        newMaterials.forEach((m, i) => {
          const old = oldMaterial[i];
          if (old && m !== old) old.dispose();
        });
        child.material = newMaterials;
        newMaterials.forEach((m) => (m.needsUpdate = true));
        this.shadeAsBase(child, texture);
        return;
      }
      if (oldMaterial) {
        const newMaterial = this.applyTextureToMaterial(oldMaterial, texture);
        if (newMaterial !== oldMaterial) oldMaterial.dispose();
        child.material = newMaterial;
      } else {
        child.material = new THREE.MeshStandardMaterial({ map: texture });
      }
      (child.material as THREE.Material).needsUpdate = true;
      this.shadeAsBase(child, texture);
    });
  }

  /** A highlight drawn without a main texture keeps the shape of a mesh whose file gives it no colour map. */
  private shadeAsBase(mesh: THREE.Mesh, texture: THREE.Texture): void {
    const base = [this.baseMaterialsByMeshId.get(mesh.uuid)].flat() as (MappedMaterial | undefined)[];
    [mesh.material].flat().forEach((material, i) => {
      shadePainted(material, !!texture.userData['painted'] && !base[i]?.map);
    });
  }

  /** Puts back the materials from the file (GLB/OBJ), i.e. removes any main/other texture override. */
  restoreBaseMaterials(): void {
    if (!this.modelLoader) return;

    this.modelLoader.traverse((child) => {
      if (!isMesh(child)) return;
      const baseMaterial = this.baseMaterialsByMeshId.get(child.uuid);
      if (!baseMaterial) return;

      // A highlight drawn over the file's material has no other owner: freed with it.
      for (const material of Array.isArray(child.material) ? child.material : [child.material]) {
        const map = (material as MappedMaterial).map;
        if (map && this.isDisposableMap(map)) map.dispose();
      }
      disposeMaterial(child.material);
      child.material = cloneMaterial(baseMaterial);
      shadeUntextured(child.material);
      const restored = Array.isArray(child.material) ? child.material : [child.material];
      restored.forEach((m) => (m.needsUpdate = true));
    });
  }

  /**
   * What a mesh looks like with the main texture, or with the file's own material without one, whatever is on screen
   * now: for the model's picture (#674). Prepared once for all meshes; each call gives new materials, the caller's to
   * dispose.
   */
  surfacePainter(): (mesh: THREE.Mesh) => THREE.Material | THREE.Material[] {
    this.captureBaseMaterialsIfMissing();
    const texture = this.loadedMainTexture;
    if (texture) this.alignTextureToModelMaterial(texture);
    const paint = (material: THREE.Material) => {
      // The file's own map stays the base material's: taken off the copy, nothing has to ask whose it is.
      (material as MappedMaterial).map &&= null;
      const painted = this.applyTextureToMaterial(material, texture!);
      if (painted !== material) material.dispose();
      return painted;
    };
    return (mesh) => {
      const base = cloneMaterial(this.baseMaterialsByMeshId.get(mesh.uuid) ?? mesh.material);
      if (!texture) {
        shadeUntextured(base);
        return base;
      }
      return Array.isArray(base) ? base.map(paint) : paint(base);
    };
  }

  /** Forgets every file material and frees its textures (those another texture hides are on no mesh). */
  clearBaseMaterials(): void {
    this.baseMaterialsByMeshId.forEach((base) => this.disposeFileTextures(base));
    this.baseMaterialsByMeshId.clear();
  }

  private disposeFileTextures(base: THREE.Material | THREE.Material[]): void {
    for (const material of Array.isArray(base) ? base : [base]) {
      for (const value of Object.values(material)) {
        const texture = value as THREE.Texture | null;
        if (!texture?.isTexture || texture === this.loadedMainTexture) continue;
        if (!this.otherTextures.some((t) => t.texture === texture)) texture.dispose();
      }
    }
  }

  /** A texture loaded from a file must sample the mesh like the file's own map did (flipY, wrapping, transform). */
  alignTextureToModelMaterial(texture: THREE.Texture): void {
    // What the upload to the GPU depends on; the transform is a uniform.
    const uploadedAs = () => [texture.colorSpace, texture.flipY, texture.wrapS, texture.wrapT].join();
    const before = uploadedAs();
    texture.colorSpace = THREE.SRGBColorSpace;
    const reference = this.referenceMap();
    if (reference) {
      texture.flipY = reference.flipY;
      texture.wrapS = reference.wrapS;
      texture.wrapT = reference.wrapT;
      texture.repeat.copy(reference.repeat);
      texture.offset.copy(reference.offset);
      texture.rotation = reference.rotation;
      texture.center.copy(reference.center);
      // What is drawn is the matrix: a rotation with an unequal scale is written into it alone (GLTFLoader).
      texture.matrix.copy(reference.matrix);
      texture.matrixAutoUpdate = reference.matrixAutoUpdate;
    } else {
      texture.flipY = this.formatFlipY();
      texture.wrapS = THREE.ClampToEdgeWrapping;
      texture.wrapT = THREE.ClampToEdgeWrapping;
      texture.repeat.set(1, 1);
      texture.offset.set(0, 0);
      texture.rotation = 0;
      texture.center.set(0, 0);
      texture.matrixAutoUpdate = true;
    }
    // Only then: a 4096² picture takes a long first frame.
    if (uploadedAs() !== before) texture.needsUpdate = true;
  }

  /** Without a map in the file: a glTF's rule (ModelManager says so), otherwise the rule of OBJ (#677). */
  private formatFlipY(): boolean {
    return this.modelLoader?.userData['flipY'] !== false;
  }

  /** The map of the file's own material (the first mesh with one), which loaded textures are aligned to. */
  private referenceMap(): THREE.Texture | null {
    let referenceMap: THREE.Texture | null = null;
    this.modelLoader?.traverse((child) => {
      if (referenceMap || !isMesh(child)) return;
      const first = (Array.isArray(child.material) ? child.material[0] : child.material) as MappedMaterial | undefined;
      if (first?.map) referenceMap = first.map;
    });
    return referenceMap;
  }

  /**
   * How the model samples a loaded texture: flipY, wrapping and the transform of the file's map, as
   * {@link alignTextureToModelMaterial} sets them. A click, the area focus (#268) and the callouts read by it.
   */
  uvSampling(): UvSampling {
    const reference = this.referenceMap();
    if (!reference) return { flipY: this.formatFlipY(), wrapU: false, wrapV: false };
    const { wrapS, wrapT } = reference;
    if (reference.matrixAutoUpdate) reference.updateMatrix();
    const matrix = [...reference.matrix.elements];
    return {
      flipY: reference.flipY,
      wrapU: wrapS !== THREE.ClampToEdgeWrapping,
      wrapV: wrapT !== THREE.ClampToEdgeWrapping,
      ...(wrapS === THREE.MirroredRepeatWrapping ? { mirrorU: true } : {}),
      ...(wrapT === THREE.MirroredRepeatWrapping ? { mirrorV: true } : {}),
      // Identity: ones on the diagonal (every fourth element), zeros elsewhere.
      ...(matrix.some((value, i) => value !== (i % 4 === 0 ? 1 : 0)) ? { matrix } : {}),
    };
  }

  private applyTextureToMaterial(material: THREE.Material, texture: THREE.Texture): THREE.Material {
    if (material instanceof THREE.MeshStandardMaterial) {
      const previous = material.map;
      material.map = texture;
      if (previous && previous !== texture && this.isDisposableMap(previous)) previous.dispose();
      material.color.set(0xffffff);
      if (material.vertexColors) material.vertexColors = false;
      material.metalness = 0;
      material.roughness = Math.max(0.8, material.roughness);
      material.needsUpdate = true;
      return material;
    }
    return new THREE.MeshStandardMaterial({ map: texture, color: 0xffffff, metalness: 0, roughness: 1 });
  }

  /**
   * A replaced map is freed only when nothing else needs it: not the model's main or other texture (shown again by a
   * switch) and not the file's own map kept in the base materials (put back by restoreBaseMaterials). What remains is
   * the highlight result, a full-size CanvasTexture per area click (DEVCR-V3 H3).
   */
  private isDisposableMap(map: THREE.Texture): boolean {
    if (map === this.loadedMainTexture || this.otherTextures.some((t) => t.texture === map)) return false;
    for (const base of this.baseMaterialsByMeshId.values()) {
      for (const m of Array.isArray(base) ? base : [base]) {
        if ((m as MappedMaterial).map === map) return false;
      }
    }
    return true;
  }

  /** Drops the remembered file materials of an object that was replaced (its meshes are gone). */
  forgetBaseMaterialsOf(object: THREE.Object3D): void {
    object.traverse((child) => {
      const base = this.baseMaterialsByMeshId.get(child.uuid);
      if (base) this.disposeFileTextures(base);
      this.baseMaterialsByMeshId.delete(child.uuid);
    });
  }

  private captureBaseMaterialsIfMissing(): void {
    this.modelLoader?.traverse((child) => {
      if (!isMesh(child) || this.baseMaterialsByMeshId.has(child.uuid)) return;
      this.baseMaterialsByMeshId.set(child.uuid, cloneMaterial(child.material));
    });
  }

  /** Frees the textures and forgets the loaded object. */
  dispose(): void {
    this.clearMainTexture();
    this.clearOtherTextures();
    this.clearBaseMaterials();
    this.modelLoader = null;
    this.textureLoader?.dispose();
    this.textureLoader = null;
  }
}

function cloneMaterial(material: THREE.Material | THREE.Material[]): THREE.Material | THREE.Material[] {
  return Array.isArray(material) ? material.map((m) => m.clone()) : material.clone();
}

function disposeMaterial(material: THREE.Material | THREE.Material[] | null | undefined): void {
  if (!material) return;
  (Array.isArray(material) ? material : [material]).forEach((m) => m.dispose());
}
