import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { Model } from '../../src/scene/Model';

describe('Model', () => {
  it('manages linked questions without duplicates', () => {
    const model = new Model('model-1', '/models/femur.glb', true, 'q-1');

    model.addQuestion('q-1');
    model.addQuestion('q-2');

    expect(model.questions).toEqual(['q-1', 'q-2']);
    expect(model.question).toBe('q-2');
  });

  it('manages main and additional textures including disposal', () => {
    const model = new Model('model-1', '/models/femur.glb');
    const mainTexture = new THREE.Texture();
    const firstOther = new THREE.Texture();
    const secondOther = new THREE.Texture();
    const mainDispose = vi.spyOn(mainTexture, 'dispose');
    const firstOtherDispose = vi.spyOn(firstOther, 'dispose');
    const secondOtherDispose = vi.spyOn(secondOther, 'dispose');

    model.setMainTexture('/textures/main.png', mainTexture);
    model.addOtherTexture('other-1', firstOther);
    model.addOtherTexture('other-1', firstOther);
    model.addOtherTexture('other-2', secondOther);
    model.removeOtherTexture('other-1');
    model.clearMainTexture();
    model.clearOtherTextures();

    expect(mainDispose).toHaveBeenCalledTimes(1);
    expect(firstOtherDispose).toHaveBeenCalledTimes(1);
    expect(secondOtherDispose).toHaveBeenCalledTimes(1);
    expect(model.mainTexture).toBeNull();
    expect(model.loadedMainTexture).toBeNull();
    expect(model.otherTextures).toEqual([]);
  });

  it('applies texture to mesh materials and disposes old resources on dispose', () => {
    const model = new Model('model-1', '/models/femur.glb');
    const group = new THREE.Group();
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const oldMaterial = new THREE.MeshBasicMaterial();
    const oldMaterialDispose = vi.spyOn(oldMaterial, 'dispose');
    const mesh = new THREE.Mesh(geometry, oldMaterial);
    const appliedTexture = new THREE.Texture();
    const loaderTexture = new THREE.Texture();
    const loaderDispose = vi.spyOn(loaderTexture, 'dispose');

    group.add(mesh);
    model.modelLoader = group;
    model.textureLoader = loaderTexture;

    model.applyTexture(appliedTexture);

    expect(oldMaterialDispose).toHaveBeenCalledTimes(1);
    expect(mesh.material).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect((mesh.material as unknown as THREE.MeshStandardMaterial).map).toBe(appliedTexture);

    model.dispose();

    expect(loaderDispose).toHaveBeenCalledTimes(1);
    expect(model.modelLoader).toBeNull();
    expect(model.textureLoader).toBeNull();
  });

  it('frees the highlight drawn on a model without a main texture when its own look comes back', () => {
    const model = new Model('model-1', '/models/femur.glb');
    const fileMap = new THREE.Texture();
    const areas = new THREE.Texture();
    const fileDispose = vi.spyOn(fileMap, 'dispose');
    const areasDispose = vi.spyOn(areas, 'dispose');
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map: fileMap }));
    model.modelLoader = mesh;
    model.addOtherTexture('parts', areas);

    for (let cycle = 0; cycle < 3; cycle++) {
      const highlight = new THREE.Texture();
      const dispose = vi.spyOn(highlight, 'dispose');
      model.applyTexture(highlight);
      model.restoreBaseMaterials();
      expect(dispose).toHaveBeenCalled();
    }
    model.applyTexture(areas);
    model.restoreBaseMaterials();

    expect(fileDispose).not.toHaveBeenCalled();
    expect(areasDispose).not.toHaveBeenCalled();
    expect((mesh.material as THREE.MeshStandardMaterial).map).toBe(fileMap);
  });

  it('frees the file’s own textures with a replaced or disposed object, also while another texture hides them', () => {
    for (const leave of ['replaced', 'disposed'] as const) {
      const model = new Model('model-1', '/models/femur.glb');
      const fileMap = new THREE.Texture();
      const areas = new THREE.Texture();
      const fileDispose = vi.spyOn(fileMap, 'dispose');
      const areasDispose = vi.spyOn(areas, 'dispose');
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map: fileMap }));
      model.modelLoader = mesh;
      model.addOtherTexture('parts', areas);
      model.applyTexture(new THREE.Texture());

      if (leave === 'replaced') model.forgetBaseMaterialsOf(mesh);
      else model.dispose();

      expect(fileDispose).toHaveBeenCalled();
      // The model's own textures outlive a replaced object.
      expect(areasDispose).toHaveBeenCalledTimes(leave === 'replaced' ? 0 : 1);
    }
  });

  // GLTFLoader writes a rotation with an unequal scale into `matrix` alone; repeat/offset/rotation cannot say it.
  it('draws a loaded texture by the very matrix of the file’s map, and reads it by the same one', () => {
    const model = new Model('model-1', '/models/femur.glb');
    const fileMap = new THREE.Texture();
    fileMap.matrixAutoUpdate = false;
    fileMap.matrix.set(1.2, -0.45, 0.2, 0.85, 0.66, 0.3, 0, 0, 1);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map: fileMap }));
    model.modelLoader = mesh;
    const loaded = new THREE.Texture();
    const fileSampling = model.uvSampling();

    model.applyTexture(loaded);

    expect(loaded.matrixAutoUpdate).toBe(false);
    expect(loaded.matrix.elements).toEqual(fileMap.matrix.elements);
    expect(model.uvSampling()).toEqual(fileSampling);

    // On a model without a map of its own the texture builds its matrix again.
    model.modelLoader = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    model.applyTexture(loaded);
    loaded.updateMatrix();
    expect(loaded.matrixAutoUpdate).toBe(true);
    expect(loaded.matrix.equals(new THREE.Matrix3())).toBe(true);
  });

  it('resets texture transform defaults when new model has no reference UV map', () => {
    const model = new Model('model-1', '/models/model-a.glb');
    const texture = new THREE.Texture();
    texture.flipY = false;
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(2, 3);
    texture.offset.set(0.25, 0.5);
    texture.rotation = 0.33;
    texture.center.set(0.5, 0.5);

    const referenceMap = new THREE.Texture();
    referenceMap.flipY = false;
    const mappedMaterial = new THREE.MeshStandardMaterial({ map: referenceMap });
    const firstMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mappedMaterial);
    const firstGroup = new THREE.Group();
    firstGroup.add(firstMesh);

    model.modelLoader = firstGroup;
    model.applyTexture(texture);
    expect(texture.flipY).toBe(false);

    const plainMaterial = new THREE.MeshStandardMaterial();
    const secondMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), plainMaterial);
    const secondGroup = new THREE.Group();
    secondGroup.add(secondMesh);

    model.modelLoader = secondGroup;
    model.applyTexture(texture);

    expect(texture.flipY).toBe(true);
    expect(texture.wrapS).toBe(THREE.ClampToEdgeWrapping);
    expect(texture.wrapT).toBe(THREE.ClampToEdgeWrapping);
    expect(texture.repeat.x).toBe(1);
    expect(texture.repeat.y).toBe(1);
    expect(texture.offset.x).toBe(0);
    expect(texture.offset.y).toBe(0);
    expect(texture.rotation).toBe(0);
    expect(texture.center.x).toBe(0);
    expect(texture.center.y).toBe(0);
  });

  it('restores original model materials after texture override is removed', () => {
    const model = new Model('model-1', '/models/femur.glb');
    const originalColor = new THREE.Color(0x123456);
    const originalMaterial = new THREE.MeshStandardMaterial({ color: originalColor });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), originalMaterial);
    const group = new THREE.Group();
    group.add(mesh);
    model.modelLoader = group;

    const overlayTexture = new THREE.Texture();
    model.applyTexture(overlayTexture);

    const overriddenMaterial = mesh.material as THREE.MeshStandardMaterial;
    expect(overriddenMaterial.map).toBe(overlayTexture);

    model.restoreBaseMaterials();

    const restoredMaterial = mesh.material as THREE.MeshStandardMaterial;
    expect(restoredMaterial.map ?? null).toBeNull();
    expect(restoredMaterial.color.getHex()).toBe(0x123456);
  });

  it('reads a glTF without a map from the top of a picture, an OBJ from its bottom (#677)', () => {
    const model = new Model('m', '/m.glb');
    const object = new THREE.Group();
    object.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
    model.modelLoader = object;
    expect(model.uvSampling().flipY).toBe(true);
    object.userData['flipY'] = false;
    expect(model.uvSampling().flipY).toBe(false);
  });
});

it('#805 a main texture taken away leaves no old picture owed a redraw', () => {
  const model = new Model('m1', '/m1.glb');
  model.setMainTexture('/a.png', new THREE.Texture());
  model.setMainTexture('/b.png', new THREE.Texture());
  expect(model.mainTextureOwed).toBe(true);
  model.clearMainTexture();
  expect(model.mainTextureOwed).toBe(false);
});

describe('uploading a texture', () => {
  const object = (map: THREE.Texture | null) => {
    const group = new THREE.Group();
    group.add(new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ map })));
    return group;
  };

  it('is not asked for again when it is applied again', () => {
    const model = new Model('m', '/m.glb');
    model.modelLoader = object(null);
    const texture = new THREE.Texture();
    model.setMainTexture('/t', texture);
    model.applyTexture(texture);
    const uploaded = texture.version;

    model.applyTexture(texture);

    expect(texture.version).toBe(uploaded);
  });

  it('is asked for again when the file samples it another way', () => {
    const model = new Model('m', '/m.glb');
    model.modelLoader = object(null);
    const texture = new THREE.Texture();
    model.setMainTexture('/t', texture);
    model.applyTexture(texture);
    const uploaded = texture.version;
    const own = new THREE.Texture();
    own.wrapS = THREE.RepeatWrapping;
    model.modelLoader = object(own);

    model.applyTexture(texture);

    expect(texture.version).toBeGreaterThan(uploaded);
  });
});
