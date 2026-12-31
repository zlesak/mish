/// <reference lib="webworker" />
// Web Worker of the #43 colour check (decoding a 4096² texture and counting its colours must not block the form).
// Built by pluginIsolatedWorkers without the Module Federation runtime; the logic is in ./areaColors.core.ts.
import { handleAreaColorRequest, type AreaColorRequest } from './areaColors.core';

const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = (event: MessageEvent<AreaColorRequest>) => {
  // A rejection in a worker reaches neither the page's `onerror` nor RUM: it is answered as a failed check.
  handleAreaColorRequest(event.data)
    .then((response) => scope.postMessage(response))
    .catch((error: unknown) => {
      console.warn('[models] colour check failed', error);
      scope.postMessage({ error: error instanceof Error ? error.message : String(error) });
    });
};
