// Fixture remote code: starts a worker the way @mish/3d-viewer does (the worker file as an asset, pluginIsolatedWorkers).
export function startWorker(): Worker {
  const url = new URL('./echo.worker.ts', import.meta.url);
  return new Worker(url);
}
