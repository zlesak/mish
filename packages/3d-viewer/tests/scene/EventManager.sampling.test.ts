// @vitest-environment jsdom
// A click reads the texel the material shows under the pointer, however the model's file samples its textures.
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { maskPixel, textureSpot } from '../../src/scene/uvSampling';
import { EventManager } from '../../src/scene/EventManager';
import { Model } from '../../src/scene/Model';

afterEach(() => {
  vi.restoreAllMocks();
});

/** A click at `uv` on a model whose file map is `fileMap` (none: OBJ without materials); the areas image is 8 × 8. */
function click(uv: [number, number], fileMap: THREE.Texture | null, question: string | null = null) {
  const canvas = document.createElement('canvas');
  Object.defineProperty(canvas, 'getBoundingClientRect', {
    value: () => ({ left: 0, top: 0, width: 100, height: 100 }),
  });
  const onAreaPicked = vi.fn();
  const scene = new THREE.Scene();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ map: fileMap }));
  scene.add(mesh);
  const model = new Model('m', '/m.glb', false, question);
  model.modelLoader = scene;
  const areas = new THREE.Texture();
  areas.image = { width: 8, height: 8 } as never;
  model.addOtherTexture('parts', areas);
  vi.spyOn(THREE.Raycaster.prototype, 'setFromCamera').mockImplementation(() => undefined);
  vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockReturnValue([
    { uv: new THREE.Vector2(...uv), object: mesh } as never,
  ]);
  let texel: [number, number] | null = null;
  const create = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) =>
    tag === 'canvas'
      ? {
          getContext: () => ({
            drawImage: (_image: unknown, x: number, y: number) => (texel = [x, y]),
            getImageData: () => ({ data: [255, 0, 0, 255] }),
          }),
        }
      : create(tag)) as typeof document.createElement);
  new EventManager(
    new THREE.PerspectiveCamera(),
    scene,
    { domElement: canvas } as unknown as THREE.WebGLRenderer,
    canvas,
    onAreaPicked,
  ).createClickHandler(
    () => model,
    () => 'parts',
  )({ clientX: 50, clientY: 50 } as MouseEvent);
  return { texel: texel as [number, number] | null, uv: onAreaPicked.mock.calls[0]?.[0].uv as [number, number] };
}

const map = (settings: Partial<THREE.Texture> = {}) => Object.assign(new THREE.Texture(), { flipY: false }, settings);

describe('the texel a click reads', () => {
  it.each([null, 'q-1'])('is in the row the picture shows for a GLB with its own texture (question %s)', (question) => {
    // Texture inside the file: not flipped, so v = 0.2 is near the top.
    expect(click([0.3, 0.2], map(), question).texel).toEqual([2, 1]);
  });

  it('is counted from the bottom for a model without a map of its own (OBJ)', () => {
    expect(click([0.3, 0.2], null).texel).toEqual([2, 6]);
  });

  it('follows repeat wrapping and clamping outside 0–1', () => {
    const repeat = { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping };
    expect(click([1.3, -0.8], map(repeat)).texel).toEqual([2, 1]);
    expect(click([1.3, -0.8], map()).texel).toEqual([7, 0]);
  });

  it('follows mirrored wrapping', () => {
    const mirrored = { wrapS: THREE.MirroredRepeatWrapping, wrapT: THREE.MirroredRepeatWrapping };
    expect(click([1.3, -0.2], map(mirrored)).texel).toEqual([5, 1]);
  });

  it('follows the texture transform of the file’s map', () => {
    const texture = map();
    texture.offset.set(0.5, 0.25);
    texture.repeat.set(0.5, 0.5);
    expect(click([0.3, 0.2], texture).texel).toEqual([5, 2]);
  });

  // What the heatmap of picks draws (AN-7): the place in the picture, v counted from its bottom edge.
  it('is reported as the place in the picture, v from the bottom', () => {
    expect(click([0.3, 0.2], map()).uv).toEqual([0.3, 0.8]);
    expect(click([0.3, 0.2], null).uv).toEqual([0.3, 0.2]);
  });
});

describe('textureSpot', () => {
  const wrappings = [THREE.ClampToEdgeWrapping, THREE.RepeatWrapping, THREE.MirroredRepeatWrapping];
  const places = [-1.7, -0.4, 0.15, 0.85, 1.3, 2.6];

  it('agrees with three’s own sampling for every wrapping, flip and transform', () => {
    for (const flipY of [true, false])
      for (const wrap of wrappings) {
        const texture = map({ flipY, wrapS: wrap, wrapT: wrap });
        texture.offset.set(0.1, -0.2);
        texture.repeat.set(2, 0.5);
        texture.rotation = 0.3;
        const model = new Model('m', '/m.glb');
        model.modelLoader = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map: texture }));
        const sampling = model.uvSampling();
        for (const u of places)
          for (const v of places) {
            const expected = texture.transformUv(new THREE.Vector2(u, v));
            const [su, sv] = textureSpot(sampling, u, v)!;
            expect(su).toBeCloseTo(expected.x, 9);
            expect(flipY ? 1 - sv : sv).toBeCloseTo(expected.y, 9);
            expect(maskPixel(8, 8, sampling, u, v)).toBe(
              Math.min(7, Math.floor(expected.y * 8)) * 8 + Math.min(7, Math.floor(expected.x * 8)),
            );
          }
      }
  });
});
