/// <reference lib="webworker" />
// Web Worker of the area highlight (#20: computations of masks and areas off the main thread). Ported from the old
// textureMaskWorker.js; the logic lives in ./textureMask.ts.
// The area focus of the camera (#268, ./areaFocus.ts) follows as a second message when the request asks for it.
import { handleFocusMessage } from './areaFocus';
import { handleMaskMessage, type MaskRequest } from './textureMask';

const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = (event: MessageEvent<MaskRequest>) => {
  const { response, transfer } = handleMaskMessage(event.data);
  scope.postMessage(response, transfer);
  if (event.data.focus && !('error' in response)) scope.postMessage(handleFocusMessage(event.data));
};
