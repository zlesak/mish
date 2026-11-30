/// <reference lib="webworker" />
// Web Worker of the #43 colour check (decoding a 4096² texture and counting its colours must not block the form).
// Built by pluginIsolatedWorkers without the Module Federation runtime; the logic is in ./areaColors.core.ts.
import { handleAreaColorRequest, type AreaColorRequest } from './areaColors.core';

const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = (event: MessageEvent<AreaColorRequest>) => {
  void handleAreaColorRequest(event.data).then((response) => scope.postMessage(response));
};
