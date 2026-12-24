/// <reference lib="webworker" />
// Web Worker of the area highlight (#20: computations of masks and areas off the main thread). Ported from the old
// textureMaskWorker.js; the logic lives in ./textureMask.ts.
// The area focus of the camera (#268, ./areaFocus.ts) follows as a second message when the request asks for it.
// The anchors of the area callouts (#286) are a request of their own (`kind: 'anchors'`), answered by one message
// that also carries the texture's area-index image (#453). The premultiplied coverage of an areas texture over the
// main texture (#455, ./partsKey.ts) is one too (`kind: 'parts-cover'`).
import { handleAnchorsMessage, handleFocusMessage, isAnchorsRequest, type AnchorsRequest } from './areaMessages';
import { meshBuffers } from './meshBuffers';
import { handlePartsCoverMessage, isPartsCoverRequest, type PartsCoverRequest } from './partsKey';
import { handleMaskMessage, type MaskRequest } from './textureMask';

const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = (event: MessageEvent<MaskRequest | AnchorsRequest | PartsCoverRequest>) => {
  if (isPartsCoverRequest(event.data)) {
    const answer = handlePartsCoverMessage(event.data);
    scope.postMessage(answer, 'data' in answer ? [answer.data] : []);
    return;
  }
  if (isAnchorsRequest(event.data)) {
    const answer = handleAnchorsMessage(event.data);
    // The mesh buffers go back to the main thread without a copy (the request transferred them), the index image too.
    const transfer: Transferable[] = meshBuffers(answer.meshes);
    if ('areaIndex' in answer) transfer.push(answer.areaIndex.data.buffer as ArrayBuffer);
    scope.postMessage(answer, transfer);
    return;
  }
  const request = event.data;
  const { response, transfer } = handleMaskMessage(request);
  scope.postMessage(response, transfer);
  if (request.focus && !('error' in response)) scope.postMessage(handleFocusMessage(request));
};
