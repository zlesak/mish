// @vitest-environment jsdom
// #677: which way up an areas picture lies on a model. The picture is red at its top and blue at its bottom; each
// author painted it for the model so that red belongs on the model's top. OBJ counts v from the bottom of the picture,
// glTF from its top, and a model the app converts from OBJ is written by the rule of glTF (apps/api, convert/glb.ts).
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventManager } from '../../src/scene/EventManager';
import { ModelManager } from '../../src/scene/ModelManager';
import { TextureManager } from '../../src/scene/TextureManager';

afterEach(() => {
  vi.restoreAllMocks();
});

const RED = '#ff0000';
const BLUE = '#0000ff';
/** The painted picture, 8 × 8, rows from the top. */
const picture = (row: number) => (row < 4 ? RED : BLUE);

/** A square facing the camera: corners bottom left, bottom right, top right, top left. */
const POSITIONS = [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0];
const INDICES = [0, 1, 2, 0, 2, 3];
/** Texture coordinates with v = 1 at the top (OBJ) and v = 0 at the top (glTF). */
const OBJ_UVS = [0, 0, 1, 0, 1, 1, 0, 1];
const GLTF_UVS = [0, 1, 1, 1, 1, 0, 0, 0];

/** An ArrayBuffer of this realm (GLTFLoader checks `instanceof`). */
const bytes = (text: string) => {
  const encoded = new TextEncoder().encode(text);
  const buffer = new ArrayBuffer(encoded.length);
  new Uint8Array(buffer).set(encoded);
  return buffer;
};

const obj = () =>
  bytes(
    [
      ...[0, 1, 2, 3].map((i) => `v ${POSITIONS.slice(i * 3, i * 3 + 3).join(' ')}`),
      ...[0, 1, 2, 3].map((i) => `vt ${OBJ_UVS.slice(i * 2, i * 2 + 2).join(' ')}`),
      'f 1/1 2/2 3/3 4/4',
    ].join('\n'),
  );

/** A glTF of the square; `map`: its own texture, `transform`: that texture's KHR_texture_transform. */
function gltf(uvs: number[], { map = false, transform }: { map?: boolean; transform?: object } = {}): ArrayBuffer {
  const data = Buffer.concat(
    [new Float32Array(POSITIONS), new Float32Array(uvs), new Uint16Array(INDICES)].map((a) => Buffer.from(a.buffer)),
  );
  const info = { index: 0, ...(transform ? { extensions: { KHR_texture_transform: transform } } : {}) };
  return bytes(
    JSON.stringify({
      asset: { version: '2.0' },
      ...(transform ? { extensionsUsed: ['KHR_texture_transform'] } : {}),
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
      materials: [{ pbrMetallicRoughness: map ? { baseColorTexture: info } : {} }],
      ...(map ? { textures: [{ source: 0 }], images: [{ uri: 'data:image/png;base64,AA==' }] } : {}),
      accessors: [
        { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [-1, -1, 0], max: [1, 1, 0] },
        { bufferView: 1, componentType: 5126, count: 4, type: 'VEC2' },
        { bufferView: 2, componentType: 5123, count: 6, type: 'SCALAR' },
      ],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 48 },
        { buffer: 0, byteOffset: 48, byteLength: 32 },
        { buffer: 0, byteOffset: 80, byteLength: 12 },
      ],
      buffers: [{ byteLength: 92, uri: `data:application/octet-stream;base64,${data.toString('base64')}` }],
    }),
  );
}

/** Loads the file as the viewer does and shows the areas picture on it. */
async function show(data: ArrayBuffer, isGltf: boolean, mainTexture: boolean) {
  // jsdom decodes no images.
  vi.spyOn(THREE.TextureLoader.prototype, 'load').mockImplementation((_url, onLoad) => {
    const texture = new THREE.Texture();
    queueMicrotask(() => onLoad?.(texture as never));
    return texture as never;
  });
  const scene = new THREE.Scene();
  const manager = new ModelManager(scene);
  await manager.loadModel('/m', 'm', true, null);
  const model = manager.findModel('m')!;
  const areas = new THREE.Texture();
  areas.image = { width: 8, height: 8 } as never;
  if (mainTexture) model.setMainTexture('/main.png', new THREE.Texture());
  vi.spyOn(
    manager as unknown as { getOrCreateModelSource(): Promise<object> },
    'getOrCreateModelSource',
  ).mockResolvedValue({
    src: '/m',
    data,
    isGltf,
  });
  await manager.showModelById('m', () => undefined, {});
  model.addOtherTexture('areas', areas);
  await new TextureManager().switchOtherTexture('areas', model);
  scene.updateMatrixWorld();
  const mesh = scene.getObjectByProperty('isMesh', true) as THREE.Mesh<
    THREE.BufferGeometry,
    THREE.MeshStandardMaterial
  >;
  return { scene, model, mesh };
}

const camera = () => {
  const view = new THREE.PerspectiveCamera(50, 1);
  view.position.z = 3;
  view.updateMatrixWorld();
  return view;
};

/** The colour drawn `y` px from the top of a 100 px canvas: the map as WebGL samples it (matrix, then flipY). */
function drawn({ scene, mesh }: Awaited<ReturnType<typeof show>>, y: number): string {
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(0, 1 - y / 50), camera());
  const uv = ray.intersectObjects(scene.children, true)[0]!.uv!.clone();
  const map = mesh.material.map!;
  if (map.matrixAutoUpdate) map.updateMatrix();
  uv.applyMatrix3(map.matrix);
  return picture(Math.floor((map.flipY ? 1 - uv.y : uv.y) * 8));
}

/** The colour a click at the same place picks. */
function clicked({ scene, model }: Awaited<ReturnType<typeof show>>, y: number): string {
  const canvas = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) } as HTMLCanvasElement;
  let row = 0;
  const create = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) =>
    tag === 'canvas'
      ? {
          getContext: () => ({
            drawImage: (_image: unknown, _x: number, top: number) => (row = top),
            getImageData: () => ({ data: picture(row) === RED ? [255, 0, 0, 255] : [0, 0, 255, 255] }),
          }),
        }
      : create(tag)) as typeof document.createElement);
  const picked = vi.fn();
  new EventManager(camera(), scene, { domElement: canvas } as never, canvas, picked).createClickHandler(
    () => model,
    () => 'areas',
  )({ clientX: 50, clientY: y } as MouseEvent);
  return picked.mock.calls[0]![0].color as string;
}

/** Turns coordinates written by the rule of OBJ: v' = 1 − v. */
const TURN = { offset: [0, 1], scale: [1, -1] };

describe.each([false, true])('areas picture on the model (with a main texture: %s)', (main) => {
  it.each([
    ['an OBJ', () => obj(), false],
    ['a GLB with its own texture', () => gltf(GLTF_UVS, { map: true }), true],
    ['a GLB whose own texture has a transform', () => gltf(OBJ_UVS, { map: true, transform: TURN }), true],
    ['a GLB without a texture', () => gltf(GLTF_UVS), true],
  ])('%s: red is drawn and picked at the top, blue at the bottom', async (_, data, isGltf) => {
    const shown = await show(data(), isGltf, main);
    expect([drawn(shown, 25), drawn(shown, 75)]).toEqual([RED, BLUE]);
    expect([clicked(shown, 25), clicked(shown, 75)]).toEqual([RED, BLUE]);
  });
});
