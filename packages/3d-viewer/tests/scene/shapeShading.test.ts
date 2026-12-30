import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { Model } from '../../src/scene/Model';
import { ModelManager } from '../../src/scene/ModelManager';

// Which materials get their shape drawn (#838); how it looks is checked on pixels in ModelPicture.stories.

/** Whether the material's shader shades by the surface's direction where it has no colour map. */
function shaded(material: THREE.Material): boolean {
  const source = THREE.ShaderLib.standard.fragmentShader;
  const shader = { uniforms: {}, fragmentShader: source };
  material.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
  return shader.fragmentShader.includes('! defined( USE_MAP ) && ! defined( USE_LIGHTMAP ) )\n\tvec3 mishBase');
}

const materialsOf = (root: THREE.Object3D) => root.children.flatMap((child) => [(child as THREE.Mesh).material].flat());

const OBJ = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nf 1/1 2/2 3/3';

async function load() {
  const manager = new ModelManager(new THREE.Scene());
  vi.stubGlobal('fetch', async () => new Response(OBJ));
  await manager.loadModel('/model.obj', 'one', true, null);
  const model = manager.findModel('one')!;
  await manager.showModelById('one', () => undefined, {});
  return model;
}

const textured = (...materials: THREE.Material[]) => {
  const model = new Model('one', '/model.glb', true, null);
  const group = new THREE.Group();
  for (const material of materials) group.add(new THREE.Mesh(new THREE.BoxGeometry(), material));
  model.modelLoader = group;
  return model;
};

describe('a surface without a texture is shaded by its shape (#838)', () => {
  it('a loaded file without one', async () => {
    const model = await load();
    expect(materialsOf(model.modelLoader!).map(shaded)).toEqual([true]);
  });

  it('a texture leaves no shading to do, and taking it off brings the shading back', async () => {
    const model = await load();
    const texture = new THREE.Texture();
    model.applyTexture(texture);
    // The shading is compiled out where there is a map.
    expect(materialsOf(model.modelLoader!).every((m) => (m as THREE.MeshPhongMaterial).map === texture)).toBe(true);
    model.restoreBaseMaterials();
    expect(materialsOf(model.modelLoader!).map(shaded)).toEqual([true]);
  });

  it('a material with a map of the file is left exactly as it is, its neighbour without one is shaded', () => {
    const mapped = new THREE.MeshStandardMaterial({ map: new THREE.Texture() });
    const coloured = new THREE.MeshStandardMaterial({ color: 'red' });
    const model = textured(mapped, coloured);
    model.restoreBaseMaterials(); // nothing captured yet
    model.applyTexture(new THREE.Texture());
    model.restoreBaseMaterials();
    const [first, second] = materialsOf(model.modelLoader!);
    expect(first!.onBeforeCompile).toBe(THREE.Material.prototype.onBeforeCompile);
    expect(shaded(second!)).toBe(true);
    expect((second as THREE.MeshStandardMaterial).color.getHexString()).toBe('ff0000');
  });

  it('the picture of the model is shaded as the scene is', async () => {
    const model = await load();
    const paint = model.surfacePainter();
    expect([paint(model.modelLoader!.children[0] as THREE.Mesh)].flat().map(shaded)).toEqual([true]);
  });

  it('an unlit material keeps its own shader, which knows no direction of the surface', () => {
    const model = textured(new THREE.MeshBasicMaterial());
    model.applyTexture(new THREE.Texture());
    model.restoreBaseMaterials();
    expect(materialsOf(model.modelLoader!)[0]!.onBeforeCompile).toBe(THREE.Material.prototype.onBeforeCompile);
  });
});

/** A highlight drawn over an areas texture, with no main texture under it (#879). */
const painted = () => Object.assign(new THREE.Texture(), { userData: { painted: true } });
const drawnShaded = (material: THREE.Material) => shaded(material) && 'MISH_PAINTED' in (material.defines ?? {});

describe('an area highlighted on a surface without a texture of its own keeps its shape (#879)', () => {
  it('a loaded file without one, until another texture takes its place', async () => {
    const model = await load();
    model.applyTexture(painted());
    expect(materialsOf(model.modelLoader!).map(drawnShaded)).toEqual([true]);
    model.applyTexture(new THREE.Texture());
    expect(materialsOf(model.modelLoader!).map(drawnShaded)).toEqual([false]);
  });

  it("a surface with the file's own texture stays as it was", () => {
    const model = textured(new THREE.MeshStandardMaterial({ map: new THREE.Texture() }));
    model.applyTexture(painted());
    expect(materialsOf(model.modelLoader!).map(drawnShaded)).toEqual([false]);
  });
});
