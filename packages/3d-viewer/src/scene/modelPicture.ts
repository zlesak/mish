/**
 * The picture of a model (#674): the shown model drawn off the screen with the scene's renderer, so nothing visible
 * changes. Loaded on demand: only who saves a model needs it.
 */
import * as THREE from 'three';
import { DEFAULT_VIEW_DIRECTION } from './CameraActions';
import { unlessAborted } from './download';
import type { Model } from './Model';
import { SceneSetup } from './SceneSetup';
import type { PictureError, PictureOptions, PictureResult, PictureView } from './types';

export const PICTURE_WIDTH = 780;
export const PICTURE_HEIGHT = 540;
export const PICTURE_MAX_BYTES = 1_000_000;
/** Share of the picture left free on each side of an automatic one. */
export const PICTURE_MARGIN = 0.05;
const WEBP_QUALITIES = [0.92, 0.8, 0.6];
/** A PNG has no quality: over the limit, its colours are rounded to these steps. The server asks for the size. */
const PNG_STEPS = [8, 32];

/** What the viewer holds now, as far as a picture is concerned. */
export interface PictureState {
  /** The scene; another one, or none, after a close or a lost context. */
  scene: object | null;
  /** Settles when the operations queued so far (files of the model among them) are done. */
  queue: Promise<unknown>;
  /** The files the host asks of the model on screen; absent for a model loaded without `sync`. */
  wanted?: { url: string; version?: string | number | null; mainTextureUrl?: string | null } | undefined;
  /** `null` while no model is on screen. */
  drawn: {
    renderer: THREE.WebGLRenderer;
    model: Model;
    pose: { position: THREE.Vector3; target: THREE.Vector3 } | null;
  } | null;
}

const changed = (before: PictureState, now: PictureState) =>
  now.scene !== before.scene ||
  now.wanted?.url !== before.wanted?.url ||
  now.wanted?.version !== before.wanted?.version ||
  now.wanted?.mainTextureUrl !== before.wanted?.mainTextureUrl;

/**
 * A picture of the model on screen; `before` is the state when it was asked for. Waits for what is loading. Never
 * rejects: a failure is in the result.
 */
export async function takeModelPicture(
  state: () => PictureState,
  before: PictureState,
  { view = null, signal }: PictureOptions = {},
): Promise<PictureResult> {
  const failed = (error: PictureError): PictureResult => ({ error });
  try {
    let now = before;
    // Also what is queued while this waits.
    for (let queue: Promise<unknown> | null = null; queue !== now.queue; now = state()) {
      queue = now.queue;
      if ((await unlessAborted(queue, signal)) === 'aborted') return failed('aborted');
    }
    if (changed(before, now)) return failed('stale');
    if (!now.drawn) return failed('no-model');
    const { renderer, model } = now.drawn;
    const { wanted } = now;
    if (wanted?.mainTextureUrl && model.mainTexture !== wanted.mainTextureUrl) return failed('texture');
    if (renderer.getContext().isContextLost()) return failed('context-lost');
    const asked = view === 'shown' ? before.drawn?.pose : view;
    if (view === 'shown' && (!asked || before.drawn?.model !== model)) return failed('stale');

    const files = { model: model.model, mainTexture: model.mainTexture, version: wanted?.version ?? null };
    const object = model.modelLoader;
    const drawn = draw(renderer, model, asked ?? null);
    if (renderer.getContext().isContextLost()) return failed('context-lost');
    if (!drawn) return failed('failed');

    const picture = await unlessAborted(encode(drawn.pixels), signal);
    if (picture === 'aborted') return failed('aborted');
    const after = state();
    if (changed(before, after) || after.drawn?.model !== model || model.modelLoader !== object) return failed('stale');
    return typeof picture === 'string' ? failed(picture) : { picture, view: asked ? drawn.view : null, files };
  } catch (error) {
    console.warn('The picture of the model failed:', error);
    return failed('failed');
  }
}

/** A vector of the scene, or `[x, y, z]`. */
type Point = THREE.Vector3 | PictureView['position'];
const vector = (point: Point) =>
  Array.isArray(point) ? new THREE.Vector3(...point) : (point as THREE.Vector3).clone();

/** Every vertex of `meshes` where it is in the scene; instances one by one. */
function eachVertex(meshes: readonly THREE.Mesh[], visit: (vertex: THREE.Vector3) => void): void {
  const vertex = new THREE.Vector3();
  const matrix = new THREE.Matrix4();
  for (const mesh of meshes) {
    const instances = mesh as Partial<THREE.InstancedMesh> & THREE.Mesh;
    const count = mesh.geometry.attributes['position']!.count;
    for (let instance = 0; instance < (instances.isInstancedMesh ? instances.count! : 1); instance++) {
      if (instances.isInstancedMesh) instances.getMatrixAt!(instance, matrix);
      else matrix.identity();
      matrix.premultiply(mesh.matrixWorld);
      for (let i = 0; i < count; i++) visit(mesh.getVertexPosition(i, vertex).applyMatrix4(matrix));
    }
  }
}

/**
 * The camera of the default view's direction, as near as the whole model (every vertex, {@link PICTURE_MARGIN} free on
 * each side) fits and in the middle of what it covers. Counted from `centre`, the model's own middle: it may be
 * anywhere, and the camera looks at its depth.
 */
function frame(camera: THREE.PerspectiveCamera, meshes: readonly THREE.Mesh[], centre: THREE.Vector3) {
  const back = new THREE.Vector3(...DEFAULT_VIEW_DIRECTION);
  const right = camera.up.clone().cross(back).normalize();
  const up = back.clone().cross(right);
  const tanY = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * (1 - 2 * PICTURE_MARGIN);
  const tanX = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * camera.aspect * (1 - 2 * PICTURE_MARGIN);
  let [maxX, minX, maxY, minY] = [-Infinity, Infinity, -Infinity, Infinity];
  eachVertex(meshes, (vertex) => {
    vertex.sub(centre);
    const [x, y, z] = [vertex.dot(right), vertex.dot(up), vertex.dot(back)];
    maxX = Math.max(maxX, x + tanX * z);
    minX = Math.min(minX, x - tanX * z);
    maxY = Math.max(maxY, y + tanY * z);
    minY = Math.min(minY, y - tanY * z);
  });
  const distance = Math.max((maxX - minX) / (2 * tanX), (maxY - minY) / (2 * tanY));
  const target = right
    .multiplyScalar((maxX + minX) / 2)
    .add(up.multiplyScalar((maxY + minY) / 2))
    .add(centre);
  return { target, position: target.clone().add(back.multiplyScalar(distance)) };
}

/** The visible meshes of the model and the box of their vertices where they are in the scene. */
function measure(model: Model) {
  const object = model.modelLoader!;
  object.updateMatrixWorld(true);
  const meshes: THREE.Mesh[] = [];
  object.traverseVisible((child) => {
    if ((child as THREE.Mesh).isMesh && (child as THREE.Mesh).geometry.attributes['position'])
      meshes.push(child as THREE.Mesh);
  });
  const box = new THREE.Box3();
  eachVertex(meshes, (vertex) => box.expandByPoint(vertex));
  return { meshes, box };
}

/** Where the camera of the scene stands for a view a picture came with; `null` for a model with nothing to see. */
export function scenePose(model: Model, view: PictureView) {
  const { box } = measure(model);
  if (box.isEmpty()) return null;
  const centre = box.getCenter(new THREE.Vector3());
  return { position: vector(view.position).add(centre), target: vector(view.target).add(centre) };
}

/**
 * Draws the model into a buffer of its own and reads it back, in one task: no frame of the visible scene comes between.
 * `asked` is a view from the centre of the model's box (or the pose of the camera, in the scene's space), `null` the
 * automatic one. `null`: nothing of the model is in the picture.
 */
function draw(
  renderer: THREE.WebGLRenderer,
  model: Model,
  asked: PictureView | { position: THREE.Vector3; target: THREE.Vector3 } | null,
): { pixels: Uint8ClampedArray<ArrayBuffer>; view: PictureView } | null {
  const { meshes, box } = measure(model);
  if (box.isEmpty()) return null;
  // A view is kept from the centre of the box: the same one over a file that is centred and one that is not.
  const centre = box.getCenter(new THREE.Vector3());
  const radius = box.getSize(new THREE.Vector3()).length() / 2;

  const camera = new THREE.PerspectiveCamera(45, PICTURE_WIDTH / PICTURE_HEIGHT);
  let pose: { position: THREE.Vector3; target: THREE.Vector3 };
  if (!asked) pose = frame(camera, meshes, centre);
  else if (Array.isArray(asked.position))
    pose = { position: vector(asked.position).add(centre), target: vector(asked.target).add(centre) };
  else pose = { position: vector(asked.position), target: vector(asked.target) };
  camera.position.copy(pose.position);
  camera.lookAt(pose.target);
  const away = pose.position.distanceTo(centre);
  camera.near = Math.max(away - radius * 1.05, radius / 1000);
  camera.far = away + radius * 1.05;
  camera.updateProjectionMatrix();

  const scene = new THREE.Scene();
  scene.add(SceneSetup.createAmbientLight());
  const materials: THREE.Material[] = [];
  const surfaceOf = model.surfacePainter();
  const copies = meshes.map((mesh) => {
    // Shares the geometry; the model on screen keeps its materials.
    const copy = mesh.clone(false);
    copy.material = surfaceOf(mesh);
    materials.push(...[copy.material].flat());
    copy.matrixAutoUpdate = false;
    copy.matrix.copy(mesh.matrixWorld);
    scene.add(copy);
    return copy;
  });
  const target = new THREE.WebGLRenderTarget(PICTURE_WIDTH, PICTURE_HEIGHT, {
    samples: 4,
    colorSpace: THREE.SRGBColorSpace,
  });
  const previous = renderer.getRenderTarget();
  const clearColor = renderer.getClearColor(new THREE.Color());
  const clearAlpha = renderer.getClearAlpha();
  const pixels = new Uint8Array(PICTURE_WIDTH * PICTURE_HEIGHT * 4);
  try {
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.render(scene, camera);
    renderer.readRenderTargetPixels(target, 0, 0, PICTURE_WIDTH, PICTURE_HEIGHT, pixels);
  } finally {
    renderer.setRenderTarget(previous);
    renderer.setClearColor(clearColor, clearAlpha);
    target.dispose();
    materials.forEach((material) => material.dispose());
    copies.forEach((copy) => (copy as Partial<THREE.InstancedMesh>).dispose?.());
  }

  const straight = straightRows(pixels, PICTURE_WIDTH, PICTURE_HEIGHT);
  const relative = (point: THREE.Vector3) => point.clone().sub(centre).toArray();
  return straight && { pixels: straight, view: { position: relative(pose.position), target: relative(pose.target) } };
}

const toLinear = (value: number) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const toSrgb = (value: number) => (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);

/**
 * The pixels of a render target as `ImageData` wants them: top row first and colour not multiplied by alpha (the edge
 * pixels of the model, mixed with nothing in linear light). `null` when all are transparent.
 */
export function straightRows(pixels: Uint8Array, width: number, height: number): Uint8ClampedArray<ArrayBuffer> | null {
  const out = new Uint8ClampedArray(pixels.length);
  const row = width * 4;
  for (let y = 0; y < height; y++) out.set(pixels.subarray((height - 1 - y) * row, (height - y) * row), y * row);
  let drawn = false;
  for (let i = 0; i < out.length; i += 4) {
    const alpha = out[i + 3]!;
    if (alpha === 0) continue;
    drawn = true;
    if (alpha === 255) continue;
    for (let c = i; c < i + 3; c++) out[c] = toSrgb(Math.min(1, (toLinear(out[c]! / 255) * 255) / alpha)) * 255;
  }
  return drawn ? out : null;
}

/** Every colour (not the transparency) to the nearest multiple of `step`. */
function roundColours(pixels: Uint8ClampedArray, step: number): void {
  for (let i = 0; i < pixels.length; i += 4)
    for (let c = i; c < i + 3; c++) pixels[c] = Math.round(pixels[c]! / step) * step;
}

/** WebP, or PNG where the browser cannot make WebP (it then says so only in the type), within the limit. */
async function encode(pixels: Uint8ClampedArray<ArrayBuffer>): Promise<Blob | 'too-large' | 'failed'> {
  const canvas = document.createElement('canvas');
  canvas.width = PICTURE_WIDTH;
  canvas.height = PICTURE_HEIGHT;
  const context = canvas.getContext('2d');
  if (!context) return 'failed';
  const paint = () => context.putImageData(new ImageData(pixels, PICTURE_WIDTH, PICTURE_HEIGHT), 0, 0);
  const made = (quality: number) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
  const usable = (blob: Blob | null): blob is Blob =>
    !!blob && (blob.type === 'image/webp' || blob.type === 'image/png');
  try {
    paint();
    for (const quality of WEBP_QUALITIES) {
      let blob = await made(quality);
      if (!usable(blob)) return 'failed';
      if (blob.size <= PICTURE_MAX_BYTES) return blob;
      if (blob.type !== 'image/png') continue;
      for (const step of PNG_STEPS) {
        roundColours(pixels, step);
        paint();
        blob = await made(quality);
        if (!usable(blob)) return 'failed';
        if (blob.size <= PICTURE_MAX_BYTES) return blob;
      }
      break;
    }
    return 'too-large';
  } finally {
    canvas.width = canvas.height = 0;
  }
}
