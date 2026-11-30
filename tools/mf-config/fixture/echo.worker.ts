/// <reference lib="webworker" />
// Fixture worker: answers every message with the same data (stands in for the viewer's texture-mask worker).
const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = (event: MessageEvent<unknown>) => scope.postMessage(event.data);
