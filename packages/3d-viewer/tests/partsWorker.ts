import * as THREE from 'three';
import { handlePartsCoverMessage, type PartsCoverRequest } from '../src/scene/partsKey';

/** Answers on their way. */
let pending = 0;

/**
 * The mask worker's `parts-cover` answer without a worker (jsdom): the real handler, answered on the next task;
 * `fail` answers an error (`true`: `broken`, a string: that one), `silent` never answers.
 */
export function fakePartsWorker(fail: boolean | 'silent' | string = false) {
  const requests: PartsCoverRequest[] = [];
  const terminated: unknown[] = [];
  const start = () => {
    const worker = {
      onmessage: null as null | ((event: MessageEvent) => void),
      onerror: null as null | ((event: ErrorEvent) => void),
      terminate() {
        terminated.push(worker);
      },
      postMessage(request: PartsCoverRequest) {
        requests.push(request);
        if (fail === 'silent') return;
        const answer = fail
          ? { kind: 'parts-cover', error: fail === true ? 'broken' : fail }
          : handlePartsCoverMessage(request);
        pending++;
        setTimeout(() => {
          pending--;
          worker.onmessage?.({ data: answer } as MessageEvent);
        });
      },
    };
    return worker as unknown as Worker;
  };
  return { start, requests, terminated };
}

/** Texels of an areas texture made by {@link partsTexture}: one 8 × 8 block per colour, side by side. */
export const PARTS_BLOCK = 8;

/**
 * An areas texture of 8 × 8 blocks of sRGB colours side by side (its image has `data`, read without a canvas): real
 * areas are wider than the few texels the keying looks around an edge.
 */
export function partsTexture(colours: readonly (readonly [number, number, number])[]): THREE.Texture {
  const width = colours.length * PARTS_BLOCK;
  const data = new Uint8ClampedArray(width * PARTS_BLOCK * 4);
  for (let y = 0; y < PARTS_BLOCK; y++)
    for (let x = 0; x < width; x++) data.set([...colours[Math.floor(x / PARTS_BLOCK)]!, 255], (y * width + x) * 4);
  const texture = new THREE.Texture();
  texture.image = { data, width, height: PARTS_BLOCK };
  return texture;
}

/** Lets the worker answer and the coverage texture arrive, however long the keying takes. */
export const settle = async () => {
  do await new Promise((resolve) => setTimeout(resolve, 5));
  while (pending > 0);
};
