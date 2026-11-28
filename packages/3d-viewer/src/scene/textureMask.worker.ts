/// <reference lib="webworker" />
// Web Worker of the area highlight (#20: computations of masks and areas off the main thread). Ported from the old
// textureMaskWorker.js; the logic lives in ./textureMask.ts.
import { handleMaskMessage, type MaskRequest } from './textureMask';

const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = (event: MessageEvent<MaskRequest>) => {
  const { response, transfer } = handleMaskMessage(event.data);
  scope.postMessage(response, transfer);
};
